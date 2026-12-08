// 前提から部品構成を計算する本体（決定的なコード。LLM は使わない）。
// zod を使わないので、ブラウザにも軽く載る。入力の検査は src/solver.ts の solve() で行う。
// 蛇口 →（直列の部品）→［分岐 →（直列の部品）］→ 各ラインの末端、という形を全部試し、
// 無駄チェックの点数で並べる。

import { canConnect } from "./catalog/compat.js";
import type { Catalog, CatalogPart } from "./catalog/schema.js";
import { lineInlets, lint } from "./lint.js";
import { FAUCET_PART, FAUCET_PORT, lineEndpoint } from "./constants.js";
import type { Connection, Part, Proposal, SolveInput, SolveResult, Thread } from "./schema.js";

/**
 * 直列につなぐ部品の最大数（ライン1本のとき、分岐の前、分岐の後）。まず短い並びだけで探し、
 * 何も見つからないときだけ長い並びまで探す（工業用の Rc1/4 の弁など。計算時間を無料枠に収めるため）
 */
const LIMITS = [
  { single: 3, pre: 3, post: 2 },
  { single: 4, pre: 3, post: 3 },
] as const;
const SHORT_POST = LIMITS[0].post;
/** 返す候補の数 */
const MAX_PROPOSALS = 5;

const inletOf = (p: CatalogPart) => p.ports.find((x) => x.direction === "inlet")!;
const outletsOf = (p: CatalogPart) => p.ports.filter((x) => x.direction === "outlet");
const isBranch = (p: CatalogPart) => p.category === "tee" || p.category === "diverter_valve";

export class UnsupportedInputError extends Error {}

/** 部品データにない規格・呼び径を指定されたら、計算の前に断る */
function checkKnownThread(t: Thread, catalog: Catalog) {
  const std = catalog.threads.standards.find((s) => s.id === t.standard);
  if (!std || !std.sizes.includes(t.nominalSize)) {
    throw new UnsupportedInputError(`ねじ ${t.standard} ${t.nominalSize} は部品データにありません`);
  }
}

const threadKey = (t: Thread) => `${t.standard}/${t.gender}/${t.nominalSize}`;
const isValve = (p: CatalogPart) => p.category.endsWith("_valve");

/**
 * 並びに明らかな無駄がないか。無駄がある並びには、それより良い並びが必ず別にあるので探索で捨てる。
 * - 外しても前後がそのままつながる部品（弁は除く）
 * - 連続した2点以上を、既製品1点で置き換えられる（弁を含む並びは除く）
 */
function isMinimal(
  from: Thread,
  chain: CatalogPart[],
  accept: (t: Thread) => boolean,
  singles: Set<string>,
  rules: Catalog["threads"]["rules"],
): boolean {
  const before = [from, ...chain.map((p) => outletsOf(p)[0]!.thread)];
  for (let i = 0; i < chain.length; i++) {
    if (isValve(chain[i]!)) continue;
    const up = before[i]!;
    const next = chain[i + 1];
    const ok = next ? canConnect(up, inletOf(next).thread, rules) : accept(up);
    if (ok) return false;
  }
  for (let i = 0; i < chain.length; i++) {
    for (let j = i + 1; j < chain.length; j++) {
      if (chain.slice(i, j + 1).some(isValve)) break;
      const key = `${threadKey(inletOf(chain[i]!).thread)}>${threadKey(outletsOf(chain[j]!)[0]!.thread)}`;
      if (singles.has(key)) return false;
    }
  }
  return true;
}

/**
 * from の出口から、accept を満たす入口に届くまでの直列の部品の並びを返す。
 * 部品なし（直結）も含む。同じ部品は1つの並びで1回まで。明らかな無駄がある並びは除く。
 */
function chains(from: Thread, accept: (t: Thread) => boolean, parts: CatalogPart[], rules: Catalog["threads"]["rules"], max: number): CatalogPart[][] {
  const singles = new Set(parts.map((p) => `${threadKey(inletOf(p).thread)}>${threadKey(outletsOf(p)[0]!.thread)}`));
  const result: CatalogPart[][] = [];
  const walk = (cur: Thread, chain: CatalogPart[]) => {
    if (accept(cur) && isMinimal(from, chain, accept, singles, rules)) result.push(chain);
    if (chain.length >= max) return;
    for (const p of parts) {
      if (chain.includes(p)) continue;
      const outs = outletsOf(p);
      if (outs.length !== 1) continue;
      if (!canConnect(cur, inletOf(p).thread, rules)) continue;
      walk(outs[0]!.thread, [...chain, p]);
    }
  };
  walk(from, []);
  return result;
}

type Candidate = Omit<Proposal, "findings" | "score">;

/** 決められた長さまでの並びで、つながる構成をすべて作る */
function enumerate(
  input: SolveInput,
  usable: CatalogPart[],
  acceptsLine: (i: number) => (t: Thread) => boolean,
  rules: Catalog["threads"]["rules"],
  limit: (typeof LIMITS)[number],
): Candidate[] {
  const serial = usable.filter((p) => !isBranch(p));
  const faucetOut = { part: FAUCET_PART, port: FAUCET_PORT };
  const candidates: Candidate[] = [];

  if (input.lines.length === 1) {
    for (const ch of chains(input.faucet, acceptsLine(0), serial, rules, limit.single)) {
      const b = new Builder();
      b.connect(b.chain(faucetOut, ch), lineEndpoint(0));
      candidates.push({ parts: b.parts, connections: b.connections });
    }
  } else {
    // 同時に使うなら切替弁は使えない
    const branches = usable.filter((p) => isBranch(p) && (p.category === "tee" || !input.simultaneous));
    for (const br of branches) {
      const [oa, ob] = outletsOf(br);
      if (!oa || !ob) continue;
      const pre = chains(input.faucet, (t) => canConnect(t, inletOf(br).thread, rules), serial, rules, limit.pre);
      if (pre.length === 0) continue;
      // 出口 a → ライン0, b → ライン1。出口の形が違う分岐に備えて逆向きも試す
      for (const [toLine0, toLine1] of [[oa, ob], [ob, oa]] as const) {
        // 長い並びは、短い並びでは届かない枝にだけ使う（もう一方の枝まで長く探すと候補が増えすぎる）
        const post = (from: Thread, accept: (t: Thread) => boolean) => {
          let found: CatalogPart[][] = [];
          for (let max = SHORT_POST; max <= limit.post && found.length === 0; max++) {
            found = chains(from, accept, serial, rules, max);
          }
          return found;
        };
        const post0 = post(toLine0.thread, acceptsLine(0));
        const post1 = post(toLine1.thread, acceptsLine(1));
        for (const p0 of pre) {
          for (const c0 of post0) {
            for (const c1 of post1) {
              const b = new Builder();
              const end = b.chain(faucetOut, p0);
              const bp = b.add(br);
              b.connect(end, { part: bp.id, port: inletOf(br).id });
              b.connect(b.chain({ part: bp.id, port: toLine0.id }, c0), lineEndpoint(0));
              b.connect(b.chain({ part: bp.id, port: toLine1.id }, c1), lineEndpoint(1));
              candidates.push({ parts: b.parts, connections: b.connections });
            }
          }
        }
      }
    }
  }
  return candidates;
}

/** 部品の並びを、ID 付きの構成に組み立てる */
class Builder {
  parts: Part[] = [];
  connections: Connection[] = [];
  private n = 0;

  add(c: CatalogPart): Part {
    const part: Part = { id: `p${++this.n}`, partRef: c.id, category: c.category, ports: c.ports };
    this.parts.push(part);
    return part;
  }

  /** from（部品 ID と出口）から chain を順につなぎ、最後の出口を返す */
  chain(from: { part: string; port: string }, chain: CatalogPart[]): { part: string; port: string } {
    let cur = from;
    for (const c of chain) {
      const part = this.add(c);
      this.connections.push({ from: cur, to: { part: part.id, port: inletOf(c).id } });
      cur = { part: part.id, port: outletsOf(c)[0]!.id };
    }
    return cur;
  }

  connect(from: { part: string; port: string }, to: { part: string; port: string }) {
    this.connections.push({ from, to });
  }
}

/**
 * 計算結果を覚えておく。入力の組み合わせは十数通りしかないので、同じ Worker で2回目からは計算しない。
 * （Workers のメモリ内だけ。KV など課金されうる保存先は使わない）
 */
const memo = new WeakMap<Catalog, Map<string, SolveResult>>();

/** 検査済みの入力から計算する（同じ入力の結果は覚えておく） */
export function solveValidated(input: SolveInput, catalog: Catalog): SolveResult {
  const key = JSON.stringify(input);
  let cache = memo.get(catalog);
  if (!cache) memo.set(catalog, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return structuredClone(hit);
  const result = solveUncached(input, catalog);
  if (cache.size < 200) cache.set(key, result);
  return structuredClone(result);
}

/** 覚えた結果を使わずに計算する（計算時間のテスト用） */
export function solveUncached(input: SolveInput, catalog: Catalog): SolveResult {
  if (input.lines.length > 2) throw new UnsupportedInputError("ラインは2本までに対応しています");

  const rules = catalog.threads.rules;
  // 自動弁は手持ちなので、電磁弁は構成に使わない
  const usable = catalog.parts.filter((p) => p.category !== "solenoid_valve");
  const inlets = input.lines.map((l, i) => {
    if (l.inlet) checkKnownThread(l.inlet, catalog);
    const found = lineInlets(input, i, catalog);
    if (!found) throw new UnsupportedInputError(`つなぐ先「${l.kind}」は一覧（data/devices.yaml）にありません`);
    return found;
  });
  const acceptsLine = (i: number) => (t: Thread) => inlets[i]!.some((inl) => canConnect(t, inl, rules));
  checkKnownThread(input.faucet, catalog);

  let candidates: Candidate[] = [];
  for (const limit of LIMITS) {
    candidates = enumerate(input, usable, acceptsLine, rules, limit);
    if (candidates.length > 0) break;
  }

  if (candidates.length === 0) throw new UnsupportedInputError("この前提でつながる構成が見つかりませんでした");

  // 構成は自分で組み立てたので、つながるかの検査（checkStructure）は省く
  const scored = candidates.map((c) => {
    const r = lint(c, input, catalog, { trusted: true });
    return { ...c, findings: r.findings, score: r.score };
  });
  // 点数の高い順。同点なら部品の少ない順、ねじ込みの少ない順（ワンタッチは工具もテープも要らない）、
  // 最後に部品 ID の並び（コード順）で決める（結果を毎回同じにする）。比べる値は先に1回だけ作る
  const keyed = scored.map((p) => ({
    p,
    threaded: p.parts.filter((x) => x.ports.some((pt) => ["G", "R", "Rc"].includes(pt.thread.standard))).length,
    sig: p.parts.map((x) => x.partRef).join(","),
  }));
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  keyed.sort(
    (a, b) =>
      b.p.score - a.p.score ||
      a.p.parts.length - b.p.parts.length ||
      a.threaded - b.threaded ||
      cmp(a.sig, b.sig),
  );

  // 同じ部品の組み合わせ（つなぐ向きだけ違う）は1つにまとめる
  const seen = new Set<string>();
  const proposals: Proposal[] = [];
  for (const { p } of keyed) {
    const k = [...p.parts.map((x) => x.partRef)].sort().join(",");
    if (seen.has(k)) continue;
    seen.add(k);
    proposals.push(p);
    if (proposals.length >= MAX_PROPOSALS) break;
  }
  return { proposals };
}
