// 無駄チェックと採点。構成（部品と接続）を受け取り、指摘と減点を返す。
// ソルバーの候補の順位付けにも、利用者が持ち込んだ構成の検査にも使う。

import { canConnect } from "./catalog/compat.js";
import type { Catalog, CatalogPart } from "./catalog/schema.js";
import { FAUCET_PART } from "./constants.js";
import type { LintFinding, Part, PressureCheck, Proposal, SolveInput, Thread } from "./schema.js";
import { isConfirmed } from "./catalog/confirmed.js";

/**
 * 減点の重み。点数は 100 − 減点の合計。
 * 大きい順に「水漏れ・機能の問題につながる無駄」→「弱点」→「点数の多さ」。
 */
export const PENALTY = {
  /** 規格の往復 1回ごと */
  standardRoundTrip: 30,
  /** 分岐より上流で径を絞っている */
  restrictionBeforeBranch: 40,
  /** 同時に使わないのにチーズで分岐し、使わない側にも常に水圧がかかる */
  idleBranchPressurized: 25,
  /** 既製品1点で置き換えられる部品の並び */
  replaceableSequence: 15,
  /** 外しても前後がそのままつながる部品 */
  removablePart: 15,
  /** 常に水圧がかかる区間のワンタッチ・差し込みのつなぎ目（この区間はねじでつなぐ。ソルバーは作らない） */
  pushFitUnderPressure: 50,
  /** 常に水圧がかかる区間の差し込み＋バンド */
  barbBandUnderPressure: 15,
  /** それ以外の区間の差し込み＋バンド（ノズルを閉じている間は水圧がかかる） */
  barbBand: 5,
  /** 常に水圧がかかる区間の回転部 */
  rotatingUnderPressure: 5,
  /** 部品 1点ごと */
  part: 4,
  /** 接続点 1か所ごと */
  connection: 2,
} as const;

export interface LintResult {
  findings: LintFinding[];
  /** 部品ごとの耐圧の確かめ方（採点には使わない） */
  pressureChecks: PressureCheck[];
  penalty: number;
  score: number;
}

interface Step {
  part: Part;
  inPort: string;
  outPort: string;
}

/** 蛇口から各ライン末端までの経路（ラインの番号 → 経路） */
export function tracePaths(p: Pick<Proposal, "parts" | "connections">): Map<number, Step[]> {
  const byId = new Map(p.parts.map((x) => [x.id, x]));
  const out = new Map<number, Step[]>();
  const walk = (node: string, inPort: string, path: Step[]) => {
    if (node.startsWith("line:")) {
      out.set(Number(node.slice(5)), path);
      return;
    }
    const part = node === FAUCET_PART ? undefined : byId.get(node);
    if (node !== FAUCET_PART && !part) return;
    if (path.some((s) => s.part.id === node)) throw new Error(`接続が循環しています: ${node}`);
    for (const c of p.connections.filter((c) => c.from.part === node)) {
      const next = part ? [...path, { part, inPort, outPort: c.from.port }] : path;
      walk(c.to.part, c.to.port, next);
    }
  };
  walk(FAUCET_PART, "", []);
  return out;
}

const portThread = (part: Part, portId: string): Thread | undefined =>
  part.ports.find((x) => x.id === portId)?.thread;

/** ねじでないつなぎ目（ワンタッチ・差し込み・ねじの無い蛇口にかぶせるニップル） */
const isPushFit = (t: Thread | undefined) => t?.standard === "hose_quick" || t?.standard === "hose_barb" || t?.standard === "faucet_plain";

/**
 * 常に水圧がかかる部品と、ラインの末端（器具の受け口）。
 * 水を出し止めする器具（自動弁など）を使う間は蛇口を開けたままにするので、
 * - その器具への経路の部品には、常に水圧がかかる
 * - その経路からチーズで分けた先も、手で開け閉めする弁（止水栓・切替弁）までは、常に水圧がかかる
 *   （切替弁は器具の側に切り替えておくので、反対側にはかからない）
 * 数え方は src/solve-core.ts の TreeBuilder と同じ
 */
export function pressurizedParts(
  paths: Map<number, Step[]>,
  input: SolveInput,
  catalog: Catalog,
): { parts: Set<string>; lines: boolean[] } {
  const ref = new Map(catalog.parts.map((c) => [c.id, c]));
  const manual = (part: Part) => ref.get(part.partRef)?.traits.includes("manual_valve") ?? false;
  const stops = input.lines.map((l) => stopsFlow(l, catalog));
  const parts = new Set<string>();
  stops.forEach((s, i) => {
    if (s) for (const step of paths.get(i) ?? []) parts.add(step.part.id);
  });
  const onStops = new Set(parts);
  const lines = input.lines.map((_, i) => stops[i]!);
  for (const [i, path] of paths) {
    if (stops[i]) continue;
    let pr = false;
    let prev: Part | undefined;
    for (const step of path) {
      pr = onStops.has(step.part.id) || (pr && !!prev && !manual(prev));
      if (pr) parts.add(step.part.id);
      prev = step.part;
    }
    lines[i] = pr && !!prev && !manual(prev);
  }
  return { parts, lines };
}

const isBranch = (part: Part) => part.category === "tee" || part.category === "diverter_valve";

export const SIZE_ORDER = ["1/8", "1/4", "3/8", "1/2", "3/4", "1"];

/**
 * 経路の中で、径を絞っている部品の ID。G / R / Rc の呼び径を経路に沿って追い、
 * 直前の呼び径より小さくなった部品を数える。間に挟まる呼び径のない規格（ワンタッチなど）は飛ばして比べる
 * （G3/4 → ワンタッチ → G1/2 も絞りと数える）。
 */
function narrowingSteps(path: Step[]): Set<string> {
  const out = new Set<string>();
  let last: number | undefined;
  for (const s of path) {
    for (const portId of [s.inPort, s.outPort]) {
      const size = portThread(s.part, portId)?.nominalSize;
      const idx = size === undefined ? -1 : SIZE_ORDER.indexOf(size);
      if (idx < 0) continue;
      if (last !== undefined && idx < last) out.add(s.part.id);
      last = idx;
    }
  }
  return out;
}

/** R と Rc は同じテーパ系 */
const family = (t: Thread) => (t.standard === "R" || t.standard === "Rc" ? "taper" : t.standard);

/**
 * 経路の中で、同じ呼び径で一度離れた規格に戻った回数。
 * 間に挟まる規格は呼び径を問わない（G1/2 → ワンタッチ → G1/2 も1回と数える）。
 */
function roundTrips(path: Step[]): number {
  const seen = new Map<string, Set<string>>();
  let last: string | undefined;
  let trips = 0;
  for (const s of path) {
    for (const portId of [s.inPort, s.outPort]) {
      const t = portThread(s.part, portId);
      if (!t) continue;
      const f = family(t);
      const fams = seen.get(t.nominalSize) ?? new Set<string>();
      if (last !== undefined && last !== f && fams.has(f)) trips++;
      fams.add(f);
      seen.set(t.nominalSize, fams);
      last = f;
    }
  }
  return trips;
}

const sameThread = (a: Thread | undefined, b: Thread | undefined) =>
  !!a && !!b && a.standard === b.standard && a.gender === b.gender && a.nominalSize === b.nominalSize;

/** 経路上の連続した2点以上を、既製品1点で置き換えられるか */
function findReplaceable(path: Step[], catalog: Catalog): { steps: Step[]; with: CatalogPart }[] {
  const found: { steps: Step[]; with: CatalogPart }[] = [];
  for (let i = 0; i < path.length; i++) {
    for (let j = i + 1; j < path.length; j++) {
      const seg = path.slice(i, j + 1);
      // 分岐や弁には役割があるので、置き換えの対象にしない
      if (seg.some((s) => isBranch(s.part) || s.part.category.endsWith("_valve"))) break;
      const first = seg[0]!;
      const last = seg.at(-1)!;
      const inT = portThread(first.part, first.inPort);
      const outT = portThread(last.part, last.outPort);
      const single = catalog.parts.find((c) => {
        // 弁（電磁弁を含む）や、弱点のある部品、市販品が未確認の型は置き換え先として勧めない
        if (!isConfirmed(c)) return false;
        if (c.category.endsWith("_valve") || c.traits.includes("rotating") || c.traits.includes("barb_band")) return false;
        const ci = c.ports.filter((x) => x.direction === "inlet");
        const co = c.ports.filter((x) => x.direction === "outlet");
        return co.length === 1 && sameThread(ci[0]?.thread, inT) && sameThread(co[0]?.thread, outT);
      });
      if (single) found.push({ steps: seg, with: single });
    }
  }
  return found;
}

/**
 * ライン i の末端の受け口。入力で入口のねじが指定されていればそれだけ、なければ devices.yaml の候補。
 * ラインがなければ undefined。
 */
export function lineInlets(input: Pick<SolveInput, "lines">, i: number, catalog: Catalog): Thread[] | undefined {
  const line = input.lines[i];
  if (!line) return undefined;
  if (line.inlet) return [line.inlet];
  return catalog.devices.find((d) => d.id === line.kind)?.inlets;
}

/** 器具が水を出し止めするか（使う間は蛇口を開けたままにする）。入力の stopsFlow があればそれ、なければ一覧の器具の値 */
export const stopsFlow = (line: SolveInput["lines"][number], catalog: Catalog) =>
  line.stopsFlow ?? catalog.devices.find((d) => d.id === line.kind)?.traits.includes("stops_flow") ?? false;

/** 直列の部品のうち、外しても前後がそのままつながるもの */
function findRemovable(
  p: Pick<Proposal, "parts" | "connections">,
  input: Pick<SolveInput, "faucet" | "lines">,
  catalog: Catalog,
): Part[] {
  const byId = new Map(p.parts.map((x) => [x.id, x]));
  const threadAt = (part: string, port: string): Thread[] => {
    if (part === FAUCET_PART) return [input.faucet];
    if (part.startsWith("line:")) {
      return lineInlets(input, Number(part.slice(5)), catalog) ?? [];
    }
    const t = byId.get(part)?.ports.find((x) => x.id === port)?.thread;
    return t ? [t] : [];
  };
  const removable: Part[] = [];
  for (const part of p.parts) {
    if (isBranch(part) || part.category.endsWith("_valve")) continue;
    const into = p.connections.filter((c) => c.to.part === part.id);
    const outOf = p.connections.filter((c) => c.from.part === part.id);
    if (into.length !== 1 || outOf.length !== 1) continue;
    const ups = threadAt(into[0]!.from.part, into[0]!.from.port);
    const downs = threadAt(outOf[0]!.to.part, outOf[0]!.to.port);
    if (ups.some((u) => downs.some((d) => canConnect(u, d, catalog.threads.rules)))) removable.push(part);
  }
  return removable;
}

/** 構成がそもそも成り立っていない（つながらない・届かない）とき */
export class InvalidConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`この構成はつながりません:\n- ${problems.join("\n- ")}`);
  }
}

/**
 * 構成が物理的に成り立つかを確かめ、問題の一覧を返す。
 * - 部品 ID が重複せず、蛇口・ラインの名前と衝突しない
 * - 接続口が実在し、どの入口・出口もちょうど1回ずつ使われている
 * - 接続ごとにねじが合う
 * - 蛇口から全ラインに届き、蛇口につながっていない部品がない
 */
export function checkStructure(
  p: Pick<Proposal, "parts" | "connections">,
  input: Pick<SolveInput, "faucet" | "lines">,
  catalog: Catalog,
): string[] {
  const problems: string[] = [];
  const byId = new Map<string, Part>();
  for (const part of p.parts) {
    if (part.id === FAUCET_PART || part.id.startsWith("line:")) problems.push(`部品 ID「${part.id}」は使えません`);
    else if (byId.has(part.id)) problems.push(`部品 ID「${part.id}」が重複しています`);
    else byId.set(part.id, part);
  }
  const inletsAt = (part: string): Thread[] | undefined => {
    const m = /^line:(\d+)$/.exec(part);
    if (!m) return undefined;
    return lineInlets(input, Number(m[1]), catalog);
  };
  const outThread = (e: { part: string; port: string }): Thread | undefined => {
    if (e.part === FAUCET_PART) return e.port === "outlet" ? input.faucet : undefined;
    const port = byId.get(e.part)?.ports.find((x) => x.id === e.port);
    return port?.direction === "outlet" ? port.thread : undefined;
  };
  const inThreads = (e: { part: string; port: string }): Thread[] | undefined => {
    const li = inletsAt(e.part);
    if (li) return e.port === "inlet" ? li : undefined;
    const port = byId.get(e.part)?.ports.find((x) => x.id === e.port);
    return port?.direction === "inlet" ? [port.thread] : undefined;
  };

  const used = new Map<string, number>();
  const use = (key: string) => used.set(key, (used.get(key) ?? 0) + 1);
  for (const c of p.connections) {
    const from = `${c.from.part}.${c.from.port}`;
    const to = `${c.to.part}.${c.to.port}`;
    const o = outThread(c.from);
    const i = inThreads(c.to);
    if (!o) problems.push(`${from} は出口ではありません`);
    if (!i) problems.push(`${to} は入口ではありません`);
    if (o && i && !i.some((t) => canConnect(o, t, catalog.threads.rules))) problems.push(`${from} と ${to} はねじが合いません`);
    use(`out:${from}`);
    use(`in:${to}`);
  }
  for (const [key, n] of used) if (n > 1) problems.push(`${key.slice(key.indexOf(":") + 1)} に${n}本つながっています（1本まで）`);

  const expected = [`out:${FAUCET_PART}.outlet`, ...input.lines.map((_, i) => `in:line:${i}.inlet`)];
  for (const part of byId.values()) for (const port of part.ports) expected.push(`${port.direction === "inlet" ? "in" : "out"}:${part.id}.${port.id}`);
  for (const key of expected) if (!used.has(key)) problems.push(`${key.slice(key.indexOf(":") + 1)} が何にもつながっていません`);

  // 蛇口から届くか（上の検査で入口は1本ずつなので、たどれば木になる）
  if (problems.length === 0) {
    const reached = new Set<string>();
    const stack = [FAUCET_PART];
    while (stack.length) {
      const n = stack.pop()!;
      if (reached.has(n)) continue;
      reached.add(n);
      for (const c of p.connections) if (c.from.part === n) stack.push(c.to.part);
    }
    for (const id of byId.keys()) if (!reached.has(id)) problems.push(`部品「${id}」に蛇口から水が届きません`);
    input.lines.forEach((_, i) => {
      if (!reached.has(`line:${i}`)) problems.push(`ライン${i + 1}に蛇口から水が届きません`);
    });
  }
  return problems;
}

export function lint(
  p: Pick<Proposal, "parts" | "connections">,
  input: Pick<SolveInput, "faucet" | "lines" | "simultaneous">,
  catalog: Catalog,
  /** trusted: ソルバーが組み立てた構成なので、つながるかの検査を省く（外から来た構成には使わない） */
  options: { trusted?: boolean } = {},
): LintResult {
  if (!options.trusted) {
    const problems = checkStructure(p, input, catalog);
    if (problems.length > 0) throw new InvalidConfigError(problems);
  }
  const findings: LintFinding[] = [];
  const add = (code: string, penalty: number, message: string, partIds: string[]) =>
    findings.push({ code, penalty, message, partIds });
  const ref = new Map(catalog.parts.map((c) => [c.id, c]));
  const paths = tracePaths(p);

  // 外してもつながる部品
  for (const part of findRemovable(p, input, catalog)) {
    const name = ref.get(part.partRef)?.name ?? part.partRef;
    add("removable_part", PENALTY.removablePart, `「${name}」は外しても前後がそのままつながります`, [part.id]);
  }

  // 規格の往復（経路ごと）
  for (const [line, path] of paths) {
    const n = roundTrips(path);
    if (n > 0) {
      add("standard_roundtrip", PENALTY.standardRoundTrip * n, `ライン${line + 1}の経路で、ねじの規格を${n}回行って戻っています`, path.map((s) => s.part.id));
    }
  }

  // 分岐より上流での絞り
  const flagged = new Set<string>();
  for (const path of paths.values()) {
    const restrictions: string[] = [];
    const narrowed = narrowingSteps(path);
    for (const s of path) {
      if (isBranch(s.part) && restrictions.length > 0 && !flagged.has(s.part.id)) {
        flagged.add(s.part.id);
        add("restriction_before_branch", PENALTY.restrictionBeforeBranch, "分岐より上流で径を絞っています。分岐した先がどちらも細くなります", [...restrictions, s.part.id]);
      }
      if (narrowed.has(s.part.id)) restrictions.push(s.part.id);
    }
  }

  // 同時に使わないのにチーズで分岐
  if (!input.simultaneous && input.lines.length > 1) {
    for (const part of p.parts.filter((x) => x.category === "tee")) {
      add("idle_branch_pressurized", PENALTY.idleBranchPressurized, "同時に使わないなら切替弁で足ります。チーズだと使わない側にも常に水圧がかかります", [part.id]);
    }
  }

  // 既製品1点で置き換えられる並び。重なる区間は、いちばん長いものだけを1件として数える
  const segments = [...paths.values()].flatMap((path) => findReplaceable(path, catalog));
  segments.sort((a, b) => b.steps.length - a.steps.length);
  const covered = new Set<string>();
  for (const r of segments) {
    const ids = r.steps.map((s) => s.part.id);
    if (ids.some((id) => covered.has(id))) continue;
    ids.forEach((id) => covered.add(id));
    add("replaceable_sequence", PENALTY.replaceableSequence, `${r.steps.length}点の並びは「${r.with.name}」1点で置き換えられます`, ids);
  }

  // 常に水圧がかかる区間の弱点（数え方は pressurizedParts）
  const { parts: pressurized, lines: linePressurized } = pressurizedParts(paths, input, catalog);
  // その区間は、ねじでつなぐ（2026-12-10 利用者の決定）。ワンタッチ・差し込みのつなぎ目を指摘する
  const pushFits = new Set<string>();
  for (const [i, path] of paths) {
    path.forEach((step, k) => {
      const prev = path[k - 1];
      const from = prev ? portThread(prev.part, prev.outPort) : input.faucet;
      if (pressurized.has(step.part.id) && (isPushFit(from) || isPushFit(portThread(step.part, step.inPort)))) pushFits.add(step.part.id);
    });
    const last = path[path.length - 1];
    if (linePressurized[i] && isPushFit(last ? portThread(last.part, last.outPort) : input.faucet)) pushFits.add(`line:${i}`);
  }
  for (const id of pushFits) {
    const part = p.parts.find((x) => x.id === id);
    const where = part ? `「${ref.get(part.partRef)?.name ?? part.partRef}」の入口` : `つなぐ先${Number(id.slice(5)) + 1}の受け口`;
    add(
      "push_fit_under_pressure",
      PENALTY.pushFitUnderPressure,
      `${where}は、ワンタッチか差し込みでつないでいて、常に水圧がかかる区間にあります。この区間はねじでつないでください`,
      part ? [part.id] : [],
    );
  }
  for (const part of p.parts) {
    const c = ref.get(part.partRef);
    if (!c) continue;
    if (c.traits.includes("barb_band")) {
      if (pressurized.has(part.id)) {
        add("barb_band_under_pressure", PENALTY.barbBandUnderPressure, `「${c.name}」は差し込み＋バンドで、常に水圧がかかる区間では抜けやすい`, [part.id]);
      } else {
        add("barb_band", PENALTY.barbBand, `「${c.name}」は差し込み＋バンドで、ワンタッチやねじより抜けやすい`, [part.id]);
      }
    }
    if (pressurized.has(part.id) && c.traits.includes("rotating")) {
      add("rotating_under_pressure", PENALTY.rotatingUnderPressure, `「${c.name}」は回転部があり、常に水圧がかかる区間では漏れやすい`, [part.id]);
    }
  }

  // 耐圧の確かめ方。規格で決まる部品はその規格の品を選べばよく、決まらない部品は商品ごとにメーカーの仕様で確かめる。
  // 常に水圧がかかる区間の部品は特に確かめる。どちらでも採点は変えない
  const pressureChecks: PressureCheck[] = p.parts.map((part) => ({
    partId: part.id,
    pressurized: pressurized.has(part.id),
    standard: ref.get(part.partRef)?.pressure ?? null,
  }));

  const penalty =
    findings.reduce((a, f) => a + f.penalty, 0) +
    p.parts.length * PENALTY.part +
    p.connections.length * PENALTY.connection;

  return {
    findings,
    pressureChecks,
    penalty,
    // つなぐ先が多いと減点の合計が 100 を超えることがある。並べる順番は penalty で決め、点数は 0 で止める
    score: Math.max(0, 100 - penalty),
  };
}
