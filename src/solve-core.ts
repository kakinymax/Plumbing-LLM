// 前提から部品構成を計算する本体（決定的なコード。LLM は使わない）。
// zod を使わないので、ブラウザにも軽く載る。入力の検査は src/solver.ts の solve() で行う。
//
// 探し方：
// 1. ねじの形（規格・おすめす・呼び径）に番号を振り、部品を「形から形へ行く道」とみなす。
// 2. 枝（直列の部品の並び）は、起点の形ごとに1回だけ、安い順の最短経路の探索で、形ごとに数本ずつ見つける。
//    部品の「安さ」は採点の減点のうち、部品ごとに足し算できるもの（部品・接続・弱点）。
// 3. 分岐のある構成は「この形の出口から、このつなぐ先の組を受け持つ」部分構成を、安い順に数個ずつ
//    組み立てる（同じ部分は覚えておく）。分岐の先でさらに分岐してもよい。分岐より上流の絞りの減点もここで見込む。
//    「最低でもいくらかかるか」の見積もりの安い分岐から試し、上位に入れない見込みになったら打ち切る。
// 4. こうして集めた候補を、無駄チェック（src/lint.ts）で採点し直して並べる。足し算できない減点
//    （規格の往復など）はここで効く。

import { canConnect } from "./catalog/compat.js";
import type { Catalog, CatalogPart } from "./catalog/schema.js";
import { lineInlets, lint, PENALTY, SIZE_ORDER, stopsFlow } from "./lint.js";
import { FAUCET_PART, FAUCET_PORT, lineEndpoint } from "./constants.js";
import type { Connection, Part, Proposal, SolveInput, SolveResult, Thread } from "./schema.js";
import { isConfirmed } from "./catalog/confirmed.js";

/** 扱えるラインの数 */
export const MAX_LINES = 3;
/** 1本の枝に直列につなぐ部品の最大数 */
const MAX_CHAIN = 5;
/** 枝ごとに残す並びの数（起点からの探索でも、ねじの形ごとにこの数だけ残す） */
const K_CHAIN = 8;
/** 部分構成ごとに残す数 */
const K_TREE = 8;
/** 採点し直す候補の数 */
const K_ROOT = 24;
/** 確認済みの部品だけの案は1つあればよいので、探す幅を絞る（CPU 10ms に収めるため） */
const K_ROOT_FALLBACK = 2;
/** 返す候補の数 */
const MAX_PROPOSALS = 5;

const inletOf = (p: CatalogPart) => p.ports.find((x) => x.direction === "inlet")!;
const outletsOf = (p: CatalogPart) => p.ports.filter((x) => x.direction === "outlet");
const isBranch = (p: CatalogPart) => p.category === "tee" || p.category === "diverter_valve";
const isValve = (p: CatalogPart) => p.category.endsWith("_valve");
const threadKey = (t: Thread) => `${t.standard}/${t.gender}/${t.nominalSize}`;
/** ワンタッチや差し込みのつなぎ目。常に水圧がかかる区間には使わない（2026-12-10 利用者の決定） */
export const isPushFit = (t: Thread) => t.standard === "hose_quick" || t.standard === "hose_barb" || t.standard === "faucet_plain";
/** 手で開け閉めする弁（止水栓・切替弁）。水を出し止めする器具へ向かわない枝では、ここより先は常には水圧がかからない */
const isManualValve = (p: CatalogPart) => p.traits.includes("manual_valve");

/**
 * 枝の探し方。
 * 0：常には水圧がかからない。
 * 1：常に水圧がかかる（水を出し止めする器具へ向かう枝）。ワンタッチ・差し込みは使えない。
 * 2：常に水圧がかかるが、手で開け閉めする弁を通ったら、その先はかからない（チーズで分けた、器具へ向かわない枝）
 */
type Mode = 0 | 1 | 2;

export class UnsupportedInputError extends Error {}

/** 部品データにない規格・呼び径を指定されたら、計算の前に断る */
function checkKnownThread(t: Thread, catalog: Catalog) {
  const std = catalog.threads.standards.find((s) => s.id === t.standard);
  if (!std || !std.sizes.includes(t.nominalSize)) {
    throw new UnsupportedInputError(`ねじ ${t.standard} ${t.nominalSize} は部品データにありません`);
  }
}

// ---- 部品の安さ ------------------------------------------------------------

/** 探す順番だけに使う小さな差。減点の最小単位（1）よりずっと小さい */
const UNCONFIRMED_TIEBREAK = 0.01;

/**
 * 部品1点の、足し算できる減点。採点（lint）と同じ重みを使う。
 * pressurized：この部品に常に水圧がかかるか（水を出し止めする器具へ向かう枝か）
 */
function partCost(p: CatalogPart, pressurized: boolean): number {
  let c = PENALTY.part + PENALTY.connection;
  // 市販品が未確認の型は、同じ減点なら確認済みの部品より後に探す。採点には入れない
  if (!isConfirmed(p)) c += UNCONFIRMED_TIEBREAK;
  if (p.traits.includes("barb_band")) c += pressurized ? PENALTY.barbBandUnderPressure : PENALTY.barbBand;
  if (p.traits.includes("rotating") && pressurized) c += PENALTY.rotatingUnderPressure;
  return c;
}

// ---- 径の絞り --------------------------------------------------------------

/** ねじの呼び径の順位。ワンタッチなど呼び径のないねじは -1 */
const sizeIdx = (t: Thread) => SIZE_ORDER.indexOf(t.nominalSize);

/**
 * last（上流で最後に分かっている呼び径の順位。分からなければ -1）から chain を通ったとき、
 * 途中で径が細くなるか（src/lint.ts の narrowingSteps と同じ見方）と、通ったあとの last
 */
function trackSize(last: number, chain: CatalogPart[]): { narrows: boolean; last: number } {
  let narrows = false;
  for (const p of chain) {
    for (const port of [inletOf(p), outletsOf(p)[0]!]) {
      const i = sizeIdx(port.thread);
      if (i < 0) continue;
      if (last >= 0 && i < last) narrows = true;
      last = i;
    }
  }
  return { narrows, last };
}

/** 分岐の部品の入口から outlet 番目の出口へ通ったとき、径が細くなるかと、通ったあとの last */
function throughBranch(last: number, br: CatalogPart, outlet: number): { narrows: boolean; last: number } {
  let narrows = false;
  for (const port of [inletOf(br), outletsOf(br)[outlet]!]) {
    const i = sizeIdx(port.thread);
    if (i < 0) continue;
    if (last >= 0 && i < last) narrows = true;
    last = i;
  }
  return { narrows, last };
}

// ---- ねじの形の表 ----------------------------------------------------------

/**
 * 部品データに出てくるねじの形（規格・おすめす・呼び径）に番号を振り、
 * 「この出口にこの入口がつながるか」を表にしておく（計算の途中で何度も引くため）
 */
class Graph {
  readonly threads: Thread[] = [];
  private readonly ids = new Map<string, number>();
  /** conn[a * n + b]：形 a の出口に、形 b の入口がつながるか */
  conn!: Uint8Array;

  constructor(threads: Thread[], rules: Catalog["threads"]["rules"]) {
    for (const t of threads) this.id(t);
    const n = this.threads.length;
    this.conn = new Uint8Array(n * n);
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) this.conn[a * n + b] = canConnect(this.threads[a]!, this.threads[b]!, rules) ? 1 : 0;
  }

  get n() {
    return this.threads.length;
  }

  id(t: Thread): number {
    const k = threadKey(t);
    let i = this.ids.get(k);
    if (i === undefined) {
      if (this.conn) throw new Error(`表にないねじ ${k}`);
      i = this.threads.length;
      this.ids.set(k, i);
      this.threads.push(t);
    }
    return i;
  }

  /** 形ごとに、accept を満たすか */
  accepting(accept: (t: Thread) => boolean): Uint8Array {
    return Uint8Array.from(this.threads, (t) => (accept(t) ? 1 : 0));
  }
}

/** 枝の行き先。acc[形]：その形の出口なら行き先に入れる */
interface Target {
  key: string;
  acc: Uint8Array;
}

// ---- 枝（直列の並び）の探索 ------------------------------------------------

interface Chain {
  parts: CatalogPart[];
  cost: number;
}

/** 小さい順に取り出せる入れ物（二分ヒープ） */
class Heap<T> {
  private readonly keys: number[] = [];
  private readonly vals: T[] = [];
  get size() {
    return this.keys.length;
  }
  push(k: number, v: T) {
    const { keys, vals } = this;
    let i = keys.length;
    keys.push(k);
    vals.push(v);
    while (i > 0) {
      const j = (i - 1) >> 1;
      if (keys[j]! <= k) break;
      keys[i] = keys[j]!;
      vals[i] = vals[j]!;
      i = j;
    }
    keys[i] = k;
    vals[i] = v;
  }
  pop(): T | undefined {
    const { keys, vals } = this;
    if (keys.length === 0) return undefined;
    const top = vals[0]!;
    const k = keys.pop()!;
    const v = vals.pop()!;
    const n = keys.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const m = r < n && keys[r]! < keys[l]! ? r : l;
        if (keys[m]! >= k) break;
        keys[i] = keys[m]!;
        vals[i] = vals[m]!;
        i = m;
      }
      keys[i] = k;
      vals[i] = v;
    }
    return top;
  }
}

/** 探索の途中の並び。親をたどると並び全体になる */
interface Label {
  /** 今いるねじの形（最後の部品の出口。部品がなければ起点） */
  s: number;
  g: number;
  parent: Label | null;
  /** 最後の部品（直列の部品の番号）。起点は -1 */
  p: number;
  len: number;
  /** 今いる出口のつなぎ目に、常に水圧がかかるか */
  pr: boolean;
}

/** 1回の計算の間だけ使う、直列の部品の下ごしらえと覚え書き */
class Search {
  private readonly pIn: Int32Array;
  private readonly pOut: Int32Array;
  private readonly valve: Uint8Array;
  /** 手で開け閉めする弁か */
  private readonly release: Uint8Array;
  /** 形ごとに、ワンタッチ・差し込みか */
  private readonly push: Uint8Array;
  /** cost[0]：普通の区間、cost[1]：常に水圧がかかる区間 */
  private readonly cost: [Float64Array, Float64Array];
  /** next[形]：その形の出口につなげる直列の部品 */
  private readonly next: Int32Array[];
  /** 1点の部品で行ける「入口の形 × n + 出口の形」 */
  private readonly singles = new Set<number>();
  private readonly hMemo = new Map<string, Float64Array>();
  private readonly chainMemo = new Map<string, Chain[]>();
  private readonly reachMemo = new Map<number, Label[][]>();

  constructor(
    readonly graph: Graph,
    private readonly serial: CatalogPart[],
  ) {
    const n = graph.n;
    this.pIn = Int32Array.from(serial, (p) => graph.id(inletOf(p).thread));
    this.pOut = Int32Array.from(serial, (p) => graph.id(outletsOf(p)[0]!.thread));
    this.valve = Uint8Array.from(serial, (p) => (isValve(p) ? 1 : 0));
    this.release = Uint8Array.from(serial, (p) => (isManualValve(p) ? 1 : 0));
    this.push = Uint8Array.from(graph.threads, (t) => (isPushFit(t) ? 1 : 0));
    this.cost = [Float64Array.from(serial, (p) => partCost(p, false)), Float64Array.from(serial, (p) => partCost(p, true))];
    this.next = Array.from({ length: n }, (_, a) => {
      const list: number[] = [];
      for (let p = 0; p < serial.length; p++) if (graph.conn[a * n + this.pIn[p]!]) list.push(p);
      return Int32Array.from(list);
    });
    for (let p = 0; p < serial.length; p++) this.singles.add(this.pIn[p]! * n + this.pOut[p]!);
  }

  /**
   * 各ねじの形から行き先までの、いちばん安い並びの値段（途中で同じ部品を使わない・無駄がない、
   * という条件は外して数える）。本当の値段より高くはならないので、探索の見積もりに使える
   */
  h(target: Target, mode: Mode): Float64Array {
    const key = `${target.key}|${mode}`;
    let dist = this.hMemo.get(key);
    if (dist) return dist;
    const n = this.graph.n;
    const cost = this.cost[mode === 0 ? 0 : 1];
    const push = this.push;
    // 弁を通れば水圧がかからなくなる枝（mode 2）は、弁から先を mode 0 の値段で数える
    const after = mode === 2 ? this.h(target, 0) : undefined;
    dist = Float64Array.from(target.acc, (a, i) => (a && !(mode && push[i]) ? 0 : Infinity));
    for (let round = 0; round < MAX_CHAIN; round++) {
      let changed = false;
      for (let a = 0; a < n; a++) {
        if (mode && push[a]) continue;
        for (const p of this.next[a]!) {
          const released = after !== undefined && this.release[p];
          if (mode && !released && push[this.pOut[p]!]) continue;
          const d = cost[p]! + (released ? after[this.pOut[p]!]! : dist[this.pOut[p]!]!);
          if (d < dist[a]!) {
            dist[a] = d;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    this.hMemo.set(key, dist);
    return dist;
  }

  /**
   * label の並びの後ろに部品 p をつないでも、明らかな無駄がないか。
   * 無駄がある並びには、それより良い並びが必ず別にあるので捨てる。
   * - 外しても前後がそのままつながる部品（弁は除く）：ここでは、いま最後の部品だけを確かめる
   *   （それより前は、つなぐたびに確かめ済み）
   * - 連続した2点以上を、既製品1点で置き換えられる（弁を含む並びは除く）：p で終わる区間だけを確かめる
   */
  private canAppend(label: Label, p: number): boolean {
    const n = this.graph.n;
    if (label.parent && !this.valve[label.p] && this.graph.conn[label.parent.s * n + this.pIn[p]!]) return false;
    if (this.valve[p]) return true;
    for (let l: Label | null = label; l && l.p >= 0; l = l.parent) {
      if (this.valve[l.p]) break;
      if (this.singles.has(this.pIn[l.p]! * n + this.pOut[p]!)) return false;
    }
    return true;
  }

  /** 並びの最後の部品を外しても、行き先にそのまま届くなら無駄 */
  private lastRemovable(label: Label, target: Target): boolean {
    return !!label.parent && !this.valve[label.p] && !!target.acc[label.parent.s];
  }

  private static uses(label: Label, p: number): boolean {
    for (let l: Label | null = label; l && l.p >= 0; l = l.parent) if (l.p === p) return true;
    return false;
  }

  private partsOf(label: Label): CatalogPart[] {
    const out: CatalogPart[] = [];
    for (let l: Label | null = label; l && l.p >= 0; l = l.parent) out.push(this.serial[l.p]!);
    return out.reverse();
  }

  /**
   * 形 from の出口から、各ねじの形までの並びを、形ごとに安い順に最大 K_CHAIN 本ずつ探す（部品なしも含む）。
   * 同じ部品は1つの並びで1回まで。明らかな無駄がある並びは伸ばさない。
   * 起点ごとに1回だけ探し、行き先ごとの並びはここから選ぶ。
   */
  private reach(from: number, mode: Mode): Label[][] {
    const memoKey = from * 3 + mode;
    const hit = this.reachMemo.get(memoKey);
    if (hit) return hit;
    const n = this.graph.n;
    const kept: Label[][] = Array.from({ length: n }, () => []);
    // 残す数は、形ごと・水圧がかかるかどうかごとに数える（弁を通る前の並びが枠を埋めて、通ったあとの並びを捨てないように）
    const count = new Int32Array(n * 2);
    const slot = (s: number, pr: boolean) => s * 2 + (pr ? 1 : 0);
    const heap = new Heap<Label>();
    // 常に水圧がかかる出口がワンタッチ・差し込みなら、そこから先はつなげない
    if (!(mode && this.push[from])) heap.push(0, { s: from, g: 0, parent: null, p: -1, len: 0, pr: mode !== 0 });
    while (heap.size > 0) {
      const cur = heap.pop()!;
      if (count[slot(cur.s, cur.pr)]! >= K_CHAIN) continue;
      count[slot(cur.s, cur.pr)]!++;
      kept[cur.s]!.push(cur);
      if (cur.len >= MAX_CHAIN) continue;
      for (const p of this.next[cur.s]!) {
        const pr = cur.pr && !(mode === 2 && this.release[p]);
        if (count[slot(this.pOut[p]!, pr)]! >= K_CHAIN) continue;
        if (Search.uses(cur, p) || !this.canAppend(cur, p)) continue;
        if (pr && this.push[this.pOut[p]!]) continue;
        const g = cur.g + this.cost[cur.pr ? 1 : 0][p]!;
        heap.push(g, { s: this.pOut[p]!, g, parent: cur, p, len: cur.len + 1, pr });
      }
    }
    this.reachMemo.set(memoKey, kept);
    return kept;
  }

  /** 形 from の出口から target の入口までの並びを、安い順に最大 K_CHAIN 本返す */
  chains(from: number, target: Target, mode: Mode): Chain[] {
    const memoKey = `${from}|${target.key}|${mode}`;
    const hit = this.chainMemo.get(memoKey);
    if (hit) return hit;
    const found: Label[] = [];
    const kept = this.reach(from, mode);
    for (let a = 0; a < kept.length; a++) {
      if (!target.acc[a]) continue;
      for (const l of kept[a]!) if (!(l.pr && this.push[a]) && !this.lastRemovable(l, target)) found.push(l);
    }
    // 値段の順。同じ値段なら見つけた順（形の番号、形ごとの順位）のまま
    found.sort((x, y) => x.g - y.g);
    const result = found.slice(0, K_CHAIN).map((l) => ({ parts: this.partsOf(l), cost: l.g }));
    this.chainMemo.set(memoKey, result);
    return result;
  }
}

// ---- 分岐を含む構成の組み立て ----------------------------------------------

/** 部分構成：枝（直列の並び）のあと、ラインの末端か分岐に行く */
interface Tree {
  chain: CatalogPart[];
  end: { line: number } | { branch: CatalogPart; children: Tree[] };
  cost: number;
  /** 同じ組み立てを見分けるための文字列（分岐の先は、部分構成の番号で表す） */
  sig: string;
  /** 部分構成の通し番号（覚え書きに残したものだけに付く） */
  uid?: number;
}

/** ラインの組をビットで表したもの（ライン i はビット i） */
type Mask = number;
const linesOf = (m: Mask) => {
  const out: number[] = [];
  for (let i = 0; m >> i; i++) if ((m >> i) & 1) out.push(i);
  return out;
};

/** mask のラインを、parts 個の空でない組に分けるすべての分け方（組の順番は出口の順番） */
const assignMemo = new Map<string, Mask[][]>();
function assignments(mask: Mask, parts: number): Mask[][] {
  const key = `${mask}|${parts}`;
  const hit = assignMemo.get(key);
  if (hit) return hit;
  const lines = linesOf(mask);
  const out: Mask[][] = [];
  const groups: Mask[] = new Array(parts).fill(0);
  const walk = (i: number) => {
    if (i === lines.length) {
      if (groups.every((g) => g !== 0)) out.push([...groups]);
      return;
    }
    for (let g = 0; g < parts; g++) {
      groups[g]! |= 1 << lines[i]!;
      walk(i + 1);
      groups[g]! &= ~(1 << lines[i]!);
    }
  };
  walk(0);
  assignMemo.set(key, out);
  return out;
}
const lowestBit = (m: Mask) => m & -m;

/**
 * 候補の組み合わせ（各リストから1つずつ）を、安い順に最大 k 個。リストはどれも安い順に並んでいること。
 * 2つのリストの i 番目と j 番目を組むのは (i+1)(j+1) ≦ k のときだけでよい（それより後ろの組は、
 * 必ず k 個以上の組に負ける）。maxCost より高い組は作らない
 */
function bestCombos<T extends { cost: number }>(lists: T[][], k: number, maxCost: number): { items: T[]; cost: number }[] {
  // rest[n]：n 番目より後ろのリストを、いちばん安いものだけで埋めたときの合計
  const rest = lists.map((_, n) => lists.slice(n + 1).reduce((s, l) => s + l[0]!.cost, 0));
  let acc: { items: T[]; cost: number }[] = [{ items: [], cost: 0 }];
  for (const [n, list] of lists.entries()) {
    const next: { items: T[]; cost: number }[] = [];
    for (let i = 0; i < acc.length; i++) {
      const a = acc[i]!;
      for (let j = 0; j < list.length && (i + 1) * (j + 1) <= k; j++) {
        const x = list[j]!;
        if (a.cost + x.cost + rest[n]! > maxCost) break;
        next.push({ items: [...a.items, x], cost: a.cost + x.cost });
      }
    }
    next.sort((a, b) => a.cost - b.cost);
    acc = next.slice(0, k);
  }
  return acc;
}

/** 分岐の部品の下ごしらえ */
interface BranchDef {
  part: CatalogPart;
  target: Target;
  outs: number[];
  /** 出口のねじがすべて同じか（組の並べ替えが同じ構成になる） */
  sameOuts: boolean;
}

class TreeBuilder {
  private readonly memo = new Map<string, Tree[]>();
  private readonly lbMemo = new Map<string, number>();
  private uid = 0;
  private readonly branches: BranchDef[];
  /** ラインの種類（受け口と、水を出し止めする器具か）。同じ種類のラインは入れ替えても同じ構成になる */
  private readonly lineType: string[];

  /**
   * branchParts：使ってよい分岐の部品。
   * 常に水圧がかかるのは、水を出し止めする器具へ向かう枝と、その枝からチーズで分けた先（手で開け閉めする弁まで）。
   * 数え方は src/lint.ts の pressurizedParts と同じ
   */
  constructor(
    private readonly search: Search,
    branchParts: CatalogPart[],
    private readonly input: SolveInput,
    private readonly lineTargets: Target[],
    private readonly lineStops: boolean[],
  ) {
    const g = search.graph;
    this.lineType = lineTargets.map((t, i) => `${t.key}|${lineStops[i]}`);
    this.branches = branchParts.map((part) => {
        const inS = g.id(inletOf(part).thread);
        const outs = outletsOf(part).map((o) => g.id(o.thread));
        const acc = Uint8Array.from(g.threads, (_, a) => g.conn[a * g.n + inS]!);
        return { part, target: { key: `in:${inS}`, acc }, outs, sameOuts: outs.every((o) => o === outs[0]) };
      });
  }

  /** mask のラインを受け持つ部分構成の入口に、常に水圧がかかるか。upP：上流のチーズから水圧が来るか */
  private pressurized(mask: Mask, upP: boolean) {
    return upP || linesOf(mask).some((i) => this.lineStops[i]);
  }

  /** ライン1つへの枝の探し方 */
  private lineMode(line: number, pressurized: boolean): Mode {
    return this.lineStops[line] ? 1 : pressurized ? 2 : 0;
  }

  /** 分岐の出口から先に、上流の水圧が続くか（チーズは続く。切替弁は、選んだ側だけ） */
  private static childUpP(b: BranchDef, pressurized: boolean) {
    return b.part.category === "tee" && pressurized;
  }

  private branchCost(b: BranchDef, pressurized: boolean) {
    let c = partCost(b.part, pressurized);
    // 同時に使わないのにチーズで分けると、使わない側にも常に水圧がかかる
    if (b.part.category === "tee" && !this.input.simultaneous) c += PENALTY.idleBranchPressurized;
    return c;
  }

  /** 分け方のうち、試す必要があるものだけ（並べ替え・同じ器具の入れ替えで同じ構成になるものは除く） */
  private distinctAssignments(b: BranchDef, mask: Mask): Mask[][] {
    const tried = new Set<string>();
    return assignments(mask, b.outs.length).filter((groups) => {
      if (b.sameOuts && groups.some((g, i) => i > 0 && lowestBit(g) < lowestBit(groups[i - 1]!))) return false;
      const shape = groups.map((g) => linesOf(g).map((i) => this.lineType[i]).sort().join("+")).join("/");
      if (tried.has(shape)) return false;
      tried.add(shape);
      return true;
    });
  }

  /**
   * 形 s の出口から mask のラインすべてに水を届ける、いちばん安い部分構成の値段の見積もり
   * （本当の値段より高くはならない。分岐を試す順番と打ち切りに使う）
   */
  private lb(s: number, mask: Mask, upP: boolean): number {
    const key = `${s}|${mask}|${upP}`;
    const hit = this.lbMemo.get(key);
    if (hit !== undefined) return hit;
    const pr = this.pressurized(mask, upP);
    let best = Infinity;
    if ((mask & (mask - 1)) === 0) {
      const line = Math.log2(mask);
      best = this.search.h(this.lineTargets[line]!, this.lineMode(line, pr))[s]!;
    } else {
      for (const b of this.branches) best = Math.min(best, this.branchLb(s, mask, b, pr));
    }
    this.lbMemo.set(key, best);
    return best;
  }

  private branchLb(s: number, mask: Mask, b: BranchDef, pr: boolean): number {
    const toInlet = this.search.h(b.target, pr ? 1 : 0)[s]!;
    if (toInlet === Infinity) return Infinity;
    const up = TreeBuilder.childUpP(b, pr);
    let rest = Infinity;
    for (const groups of assignments(mask, b.outs.length)) {
      let sum = 0;
      for (let i = 0; i < groups.length && sum < rest; i++) sum += this.lb(b.outs[i]!, groups[i]!, up);
      rest = Math.min(rest, sum);
    }
    return toInlet + this.branchCost(b, pr) + rest;
  }

  /**
   * 形 from の出口から、mask のラインすべてに水を届ける部分構成を、安い順に最大 k 個。
   * size：上流で最後に分かっている呼び径の順位（-1 は不明）。narrowed：上流ですでに径を絞ったか
   * （分岐より上流の絞りの減点を、組み立ての段階から見込むため）
   */
  build(from: number, mask: Mask, size = -1, narrowed = false, k = K_TREE, upP = false): Tree[] {
    const memoKey = `${from}|${mask}|${size}|${narrowed}|${k}|${upP}`;
    const hit = this.memo.get(memoKey);
    if (hit) return hit;

    const pressurized = this.pressurized(mask, upP);
    const found: Tree[] = [];
    // 見つけた中で安い k 個の値段。k 個そろったら、k 番目より高いものは残らないので作らない
    // （同じ値段は並べ方の決まりで順位が決まるので、作っておく）
    const best: number[] = [];
    const bound = () => (best.length >= k ? best[k - 1]! : Infinity);
    const keep = (cost: number) => {
      let i = best.length;
      while (i > 0 && best[i - 1]! > cost) i--;
      best.splice(i, 0, cost);
      if (best.length > k) best.pop();
    };

    if ((mask & (mask - 1)) === 0) {
      const line = Math.log2(mask);
      for (const c of this.search.chains(from, this.lineTargets[line]!, this.lineMode(line, pressurized))) {
        found.push({ chain: c.parts, end: { line }, cost: c.cost, sig: `${c.parts.map((p) => p.id).join(">")}>L${line}` });
      }
    } else {
      // 見積もりの安い分岐から試し、見積もりが k 番目より高くなったら打ち切る
      const order = this.branches
        .map((b) => ({ b, lb: this.branchLb(from, mask, b, pressurized) }))
        .filter((x) => x.lb !== Infinity)
        .sort((x, y) => x.lb - y.lb);
      for (const { b, lb } of order) {
        if (lb > bound()) break;
        const br = b.part;
        // 分岐までの枝は、弁を通っても水圧が残るとして探す（分岐の先にも水を送るため）
        const chains = this.search.chains(from, b.target, pressurized ? 1 : 0);
        const up = TreeBuilder.childUpP(b, pressurized);
        if (chains.length === 0) continue;
        const brCost = this.branchCost(b, pressurized);
        const groupsList = this.distinctAssignments(b, mask);

        // 手前の並びを、通ったあとの径の状態ごとに分ける（状態が同じなら、分岐の先は同じ組み立てでよい）
        const byState = new Map<string, { pre: Chain[]; size: number; narrowed: boolean }>();
        for (const c of chains) {
          const t = trackSize(size, c.parts);
          const st = { size: t.last, narrowed: narrowed || t.narrows };
          const key = `${st.size}|${st.narrowed}`;
          const g = byState.get(key) ?? { pre: [], ...st };
          g.pre.push(c);
          byState.set(key, g);
        }
        for (const state of byState.values()) {
          const pre = state.pre;
          // 分岐より上流で径を絞っている
          const cost = brCost + (state.narrowed ? PENALTY.restrictionBeforeBranch : 0);
          // 出口ごとに、分岐の中で細くなるかが違う（径違いのチーズなど）
          const through = b.outs.map((_, i) => throughBranch(state.size, br, i));
          for (const groups of groupsList) {
            let restLb = 0;
            for (let i = 0; i < groups.length; i++) restLb += this.lb(b.outs[i]!, groups[i]!, up);
            if (pre[0]!.cost + cost + restLb > bound()) continue;
            const childLists = groups.map((g, i) =>
              this.build(b.outs[i]!, g, through[i]!.last, state.narrowed || through[i]!.narrows, K_TREE, up),
            );
            if (childLists.some((l) => l.length === 0)) continue;
            const lists: (Chain | Tree)[][] = [pre, ...childLists];
            for (const combo of bestCombos(lists, k, bound() - cost)) {
              const p = combo.items[0] as Chain;
              const children = combo.items.slice(1) as Tree[];
              keep(combo.cost + cost);
              found.push({
                chain: p.parts,
                end: { branch: br, children },
                cost: combo.cost + cost,
                sig: `${p.parts.map((x) => x.id).join(">")}>${br.id}(${children.map((c) => c.uid).join("|")})`,
              });
            }
          }
        }
      }
    }
    found.sort((a, b) => a.cost - b.cost || (a.sig < b.sig ? -1 : a.sig > b.sig ? 1 : 0));
    const seen = new Set<string>();
    const result = found.filter((t) => !seen.has(t.sig) && seen.add(t.sig)).slice(0, k);
    for (const t of result) t.uid = this.uid++;
    this.memo.set(memoKey, result);
    return result;
  }
}

// ---- 構成にする ------------------------------------------------------------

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

  tree(from: { part: string; port: string }, t: Tree) {
    const end = this.chain(from, t.chain);
    if ("line" in t.end) {
      this.connections.push({ from: end, to: lineEndpoint(t.end.line) });
      return;
    }
    const br = t.end.branch;
    const bp = this.add(br);
    this.connections.push({ from: end, to: { part: bp.id, port: inletOf(br).id } });
    outletsOf(br).forEach((o, i) => this.tree({ part: bp.id, port: o.id }, (t.end as { children: Tree[] }).children[i]!));
  }
}

type Candidate = Omit<Proposal, "findings" | "score" | "penalty" | "pressureChecks">;

// ---- 入口 ------------------------------------------------------------------

/**
 * 計算結果を覚えておく。入力の組み合わせは限られるので、同じ Worker で2回目からは計算しない。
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
  if (input.lines.length === 0) throw new UnsupportedInputError("つなぐ先を1つ以上選んでください");
  if (input.lines.length > MAX_LINES) throw new UnsupportedInputError(`つなぐ先は${MAX_LINES}つまでに対応しています`);

  const result = solveWith(input, catalog, catalog.parts);
  // どの案にも市販品が未確認の部品が入るときは、確認済みの部品だけで組める一番良い案を1つ足す。
  // 未確認の部品の商品が見つからなかったとき、乗り換えられる案を残すため
  const confirmed = new Map(catalog.parts.map((c) => [c.id, isConfirmed(c)]));
  const allConfirmed = (p: Proposal) => p.parts.every((x) => confirmed.get(x.partRef) !== false);
  if (!result.proposals.some(allConfirmed)) {
    try {
      const safe = solveWith(input, catalog, catalog.parts.filter(isConfirmed), K_ROOT_FALLBACK).proposals[0];
      if (safe) result.proposals.push(safe);
    } catch (e) {
      if (!(e instanceof UnsupportedInputError)) throw e; // 確認済みだけではつながらない
    }
  }
  return result;
}

/** 構成が見つからなかったときの説明。常に水圧がかかる区間をねじだけで組めないことが多いので、その理由を添える */
function noRouteMessage(input: SolveInput, catalog: Catalog, stops: boolean[]): string {
  if (!stops.some(Boolean)) return "この前提でつながる構成が見つかりませんでした";
  const why: string[] = [];
  if (input.faucet.standard === "faucet_plain") why.push("蛇口の先にねじが無く、蛇口ニップルをかぶせてバンドで締めるしか付け方がありません。タイマーや電磁弁をつけるには、先にねじのある蛇口が要ります");
  else if (isPushFit(input.faucet)) why.push("蛇口の先がねじではありません（ワンタッチや差し込みでしか付けられません）");
  input.lines.forEach((l, i) => {
    const inlets = lineInlets(input, i, catalog) ?? [];
    if (stops[i] && inlets.length > 0 && inlets.every(isPushFit)) {
      why.push(`「${l.name ?? catalog.devices.find((d) => d.id === l.kind)?.name ?? `つなぐ先${i + 1}`}」の受け口がワンタッチ（差し込み）です`);
    }
  });
  return [
    "水を出し止めする器具（タイマー・電磁弁など）までを、ねじだけでつなぐ構成が見つかりませんでした。",
    "器具を使う間は蛇口を開けたままにするので、その区間にはずっと水圧がかかります。そのため、ワンタッチや差し込みでつながない決まりにしています。",
    ...why,
  ].join("");
}

/** 使ってよい部品（parts）だけで計算する */
function solveWith(input: SolveInput, catalog: Catalog, parts: readonly CatalogPart[], kRoot = K_ROOT): SolveResult {
  const rules = catalog.threads.rules;
  // 自動弁は手持ちなので、電磁弁は構成に使わない
  const usable = parts.filter((p) => p.category !== "solenoid_valve");
  const serial = usable.filter((p) => !isBranch(p) && outletsOf(p).length === 1);
  const branchParts = usable.filter(isBranch);
  checkKnownThread(input.faucet, catalog);
  const graph = new Graph([input.faucet, ...usable.flatMap((p) => p.ports.map((x) => x.thread))], rules);
  const targets: Target[] = input.lines.map((l, i) => {
    if (l.inlet) checkKnownThread(l.inlet, catalog);
    const inlets = lineInlets(input, i, catalog);
    if (!inlets) throw new UnsupportedInputError(`つなぐ先「${l.kind}」は一覧（data/devices.yaml）にありません。一覧にない器具は、受け口のねじ（inlet）で書いてください`);
    return { key: `line:${inlets.map(threadKey).join("|")}`, acc: graph.accepting((t) => inlets.some((inl) => canConnect(t, inl, rules))) };
  });

  const search = new Search(graph, serial);
  const stops = input.lines.map((l) => stopsFlow(l, catalog));
  // 同時に使うなら切替弁は使えない
  const allowed = branchParts.filter((p) => p.category === "tee" || !input.simultaneous);
  const trees = new TreeBuilder(search, allowed, input, targets, stops).build(graph.id(input.faucet), (1 << input.lines.length) - 1, -1, false, kRoot);
  const candidates: Candidate[] = trees.map((t) => {
    const b = new Builder();
    b.tree({ part: FAUCET_PART, port: FAUCET_PORT }, t);
    return { parts: b.parts, connections: b.connections };
  });
  if (candidates.length === 0) throw new UnsupportedInputError(noRouteMessage(input, catalog, stops));

  // 構成は自分で組み立てたので、つながるかの検査（checkStructure）は省く
  const scored = candidates.map((c) => {
    const r = lint(c, input, catalog, { trusted: true });
    return { ...c, findings: r.findings, score: r.score, penalty: r.penalty, pressureChecks: r.pressureChecks };
  });
  // 減点の少ない順（点数の高い順）。同点なら市販品が未確認の部品の少ない順、部品の少ない順、ねじ込みの少ない順（ワンタッチは工具もテープも要らない）、
  // 最後に部品 ID の並び（コード順）で決める（結果を毎回同じにする）。比べる値は先に1回だけ作る
  const confirmed = new Map(catalog.parts.map((c) => [c.id, isConfirmed(c)]));
  const keyed = scored.map((p) => ({
    p,
    unconfirmed: p.parts.filter((x) => confirmed.get(x.partRef) === false).length,
    threaded: p.parts.filter((x) => x.ports.some((pt) => ["G", "R", "Rc"].includes(pt.thread.standard))).length,
    sig: p.parts.map((x) => x.partRef).join(","),
  }));
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  keyed.sort(
    (a, b) =>
      a.p.penalty - b.p.penalty ||
      a.unconfirmed - b.unconfirmed ||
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
