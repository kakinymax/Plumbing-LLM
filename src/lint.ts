// 無駄チェックと採点。構成（部品と接続）を受け取り、指摘と減点を返す。
// ソルバーの候補の順位付けにも、利用者が持ち込んだ構成の検査にも使う。

import { canConnect } from "./catalog/compat.js";
import type { Catalog, CatalogPart } from "./catalog/schema.js";
import {
  FAUCET_PART,
  type LintFinding,
  type Part,
  type Proposal,
  type SolveInput,
  type Thread,
} from "./schema.js";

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
  /** 常に水圧がかかる区間の差し込み＋バンド */
  barbBandUnderPressure: 15,
  /** それ以外の区間の差し込み＋バンド（ノズルを閉じている間は水圧がかかる） */
  barbBand: 5,
  /** 常に水圧がかかる区間の回転部 */
  rotatingUnderPressure: 5,
  /** 耐圧未確認の部品 1点ごと */
  pressureUnverified: 3,
  /** 部品 1点ごと */
  part: 4,
  /** 接続点 1か所ごと */
  connection: 2,
} as const;

export interface LintResult {
  findings: LintFinding[];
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

const isBranch = (part: Part) => part.category === "tee" || part.category === "diverter_valve";

const SIZE_ORDER = ["3/8", "1/2", "3/4", "1"];
/** 入口より出口の呼び径が小さい（G / R / Rc の呼び径どうしで比べられるときだけ） */
function narrows(step: Step): boolean {
  const i = portThread(step.part, step.inPort)?.nominalSize;
  const o = portThread(step.part, step.outPort)?.nominalSize;
  if (i === undefined || o === undefined) return false;
  const a = SIZE_ORDER.indexOf(i);
  const b = SIZE_ORDER.indexOf(o);
  return a >= 0 && b >= 0 && b < a;
}

/** R と Rc は同じテーパ系 */
const family = (t: Thread) => (t.standard === "R" || t.standard === "Rc" ? "taper" : t.standard);

/** 経路の中で、同じ呼び径で一度離れた規格に戻った回数 */
function roundTrips(path: Step[]): number {
  const seen = new Map<string, string[]>();
  let trips = 0;
  for (const s of path) {
    for (const portId of [s.inPort, s.outPort]) {
      const t = portThread(s.part, portId);
      if (!t) continue;
      const fams = seen.get(t.nominalSize) ?? [];
      const f = family(t);
      if (fams.at(-1) !== f) {
        if (fams.includes(f)) trips++;
        fams.push(f);
      }
      seen.set(t.nominalSize, fams);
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
        const ci = c.ports.filter((x) => x.direction === "inlet");
        const co = c.ports.filter((x) => x.direction === "outlet");
        return co.length === 1 && sameThread(ci[0]?.thread, inT) && sameThread(co[0]?.thread, outT);
      });
      if (single) found.push({ steps: seg, with: single });
    }
  }
  return found;
}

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
      const kind = input.lines[Number(part.slice(5))]?.kind;
      return catalog.lines.find((l) => l.kind === kind)?.inlets ?? [];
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

export function lint(
  p: Pick<Proposal, "parts" | "connections">,
  input: Pick<SolveInput, "faucet" | "lines" | "simultaneous">,
  catalog: Catalog,
): LintResult {
  const findings: (LintFinding & { penalty: number })[] = [];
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
    for (const s of path) {
      if (isBranch(s.part) && restrictions.length > 0 && !flagged.has(s.part.id)) {
        flagged.add(s.part.id);
        add("restriction_before_branch", PENALTY.restrictionBeforeBranch, "分岐より上流で径を絞っています。分岐した先がどちらも細くなります", [...restrictions, s.part.id]);
      }
      if (narrows(s)) restrictions.push(s.part.id);
    }
  }

  // 同時に使わないのにチーズで分岐
  if (!input.simultaneous && input.lines.length > 1) {
    for (const part of p.parts.filter((x) => x.category === "tee")) {
      add("idle_branch_pressurized", PENALTY.idleBranchPressurized, "同時に使わないなら切替弁で足ります。チーズだと使わない側にも常に水圧がかかります", [part.id]);
    }
  }

  // 既製品1点で置き換えられる並び
  const seenSeg = new Set<string>();
  for (const path of paths.values()) {
    for (const r of findReplaceable(path, catalog)) {
      const key = r.steps.map((s) => s.part.id).join(">");
      if (seenSeg.has(key)) continue;
      seenSeg.add(key);
      add("replaceable_sequence", PENALTY.replaceableSequence, `${r.steps.length}点の並びは「${r.with.name}」1点で置き換えられます`, r.steps.map((s) => s.part.id));
    }
  }

  // 常に水圧がかかる区間の弱点：自動弁ラインへの経路上
  const pressurized = new Set<string>();
  input.lines.forEach((l, i) => {
    if (l.kind === "auto_valve") for (const s of paths.get(i) ?? []) pressurized.add(s.part.id);
  });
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
    if (!c.pressure) {
      add("pressure_unverified", PENALTY.pressureUnverified, `「${c.name}」は耐圧未確認です（出典のある耐圧値がない）`, [part.id]);
    }
  }

  const penalty =
    findings.reduce((a, f) => a + f.penalty, 0) +
    p.parts.length * PENALTY.part +
    p.connections.length * PENALTY.connection;

  return {
    findings: findings.map(({ penalty: _, ...f }) => f),
    penalty,
    score: 100 - penalty,
  };
}
