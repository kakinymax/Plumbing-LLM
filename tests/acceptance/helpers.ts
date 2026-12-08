// 合格テスト用の検査関数。ソルバー自身の採点（findings / score）は信用せず、
// 出てきた構成の形だけを見て判定する。

import {
  FAUCET_PART,
  type Part,
  type Proposal,
  type SolveInput,
  type ThreadStandard,
} from "../../src/schema.js";

/** 屋外蛇口の吐水口（W26 山20、おねじ） */
export const FAUCET_W26: SolveInput["faucet"] = {
  standard: "W26",
  gender: "male",
  nominalSize: "W26",
};

export const countCategory = (p: Proposal, category: Part["category"]): number =>
  p.parts.filter((part) => part.category === category).length;

/** part ID → 直下流の part ID */
function downstreamMap(p: Proposal): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const c of p.connections) {
    const list = map.get(c.from.part) ?? [];
    list.push(c.to.part);
    map.set(c.from.part, list);
  }
  return map;
}

/** 蛇口から各ラインの末端までの経路（part ID の並び。蛇口と末端を含む） */
export function pathsToLines(p: Proposal): string[][] {
  const next = downstreamMap(p);
  const paths: string[][] = [];
  const walk = (node: string, path: string[]) => {
    if (path.includes(node)) throw new Error(`cycle at ${node}`);
    const here = [...path, node];
    if (node.startsWith("line:")) {
      paths.push(here);
      return;
    }
    for (const n of next.get(node) ?? []) walk(n, here);
  };
  walk(FAUCET_PART, []);
  return paths;
}

/** 全ラインに蛇口から水が届くか */
export function reachesAllLines(p: Proposal, lineCount: number): boolean {
  const reached = new Set(pathsToLines(p).map((path) => path.at(-1)));
  return Array.from({ length: lineCount }, (_, i) => `line:${i}`).every((l) => reached.has(l));
}

const isBranch = (part: Part) => part.category === "tee" || part.category === "diverter_valve";

/** 径を絞る部品。径違い継手、または入口と出口の呼び径が違う部品（蛇口継手は除く） */
function isRestriction(part: Part): boolean {
  if (part.category === "reducer") return true;
  if (part.category === "faucet_connector") return false;
  const inlets = part.ports.filter((x) => x.direction === "inlet").map((x) => x.thread.nominalSize);
  const outlets = part.ports.filter((x) => x.direction === "outlet").map((x) => x.thread.nominalSize);
  return outlets.some((o) => !inlets.includes(o));
}

/** 径の絞りより下流に分岐があれば、その分岐の part ID を返す（なければ空） */
export function branchesBelowRestriction(p: Proposal): string[] {
  const byId = new Map(p.parts.map((part) => [part.id, part]));
  const bad = new Set<string>();
  for (const path of pathsToLines(p)) {
    let restricted = false;
    for (const id of path) {
      const part = byId.get(id);
      if (!part) continue;
      if (restricted && isBranch(part)) bad.add(id);
      if (isRestriction(part)) restricted = true;
    }
  }
  return [...bad];
}

/** R と Rc は同じテーパ系として扱う */
const family = (s: ThreadStandard): string => (s === "R" || s === "Rc" ? "taper" : s);

/**
 * 規格の往復回数。
 * 各経路で、接続ごとのねじ規格（系）を順に見て、同じ呼び径で一度離れた規格に戻った回数を数える。
 * 例：G1/2 → R1/2 → G1/2 は 1 回。全経路で数えた最大値を返す。
 */
export function standardRoundTrips(p: Proposal): number {
  const byId = new Map(p.parts.map((part) => [part.id, part]));
  let worst = 0;
  for (const path of pathsToLines(p)) {
    const seq: { fam: string; size: string }[] = [];
    for (const id of path) {
      const part = byId.get(id);
      if (!part) continue;
      for (const port of part.ports) {
        seq.push({ fam: family(port.thread.standard), size: port.thread.nominalSize });
      }
    }
    let trips = 0;
    const seenBySize = new Map<string, string[]>();
    for (const { fam, size } of seq) {
      const seen = seenBySize.get(size) ?? [];
      const last = seen.at(-1);
      if (last !== undefined && last !== fam) {
        if (seen.includes(fam)) trips++;
        seen.push(fam);
      } else if (last === undefined) {
        seen.push(fam);
      }
      seenBySize.set(size, seen);
    }
    worst = Math.max(worst, trips);
  }
  return worst;
}
