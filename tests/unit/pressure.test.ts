import { describe, expect, it } from "vitest";
import { loadCatalog } from "../../src/catalog/node.js";
import type { Catalog } from "../../src/catalog/schema.js";
import { pressureNotes } from "../../src/pressure.js";
import type { SolveInput } from "../../src/schema.js";
import { solve } from "../../src/solver.js";
import { resultHtml } from "../../src/web/view.js";

const catalog = loadCatalog();
const faucet = { standard: "W26", gender: "male", nominalSize: "W26" } as const;
const A: SolveInput = { faucet, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }], simultaneous: false };
const hose: SolveInput = { faucet, lines: [{ kind: "sprinkler_hose" }], simultaneous: false };

/** 試験用：1つの部品に、規格で決まる耐圧を付けた一覧（実在の規格ではない） */
function withStandard(id: string): Catalog {
  return {
    ...catalog,
    parts: catalog.parts.map((p) =>
      p.id === id ? { ...p, pressure: { standard: "JIS X 0000", maxMPa: 1, source: "https://example.com/std" } } : p,
    ),
  };
}

describe("耐圧の確かめ方", () => {
  it("規格で決まらない部品は、商品ごとに確かめるよう伝える", () => {
    const notes = pressureNotes(solve(hose, catalog).proposals[0]!, catalog);
    expect(notes.join("\n")).toMatch(/どの部品も、規格で耐圧が決まりません。商品を選ぶときに、メーカーの仕様で耐圧を確かめてください/);
    expect(notes.join("\n")).not.toMatch(/常に水圧/);
  });

  it("規格で決まる部品は、規格の番号と値を示し、その規格の品か確かめるよう伝える", () => {
    const c = withStandard("fc_w26_quick");
    const notes = pressureNotes(solve(hose, c).proposals[0]!, c);
    expect(notes).toEqual([
      "「蛇口ニップル（W26 → ワンタッチ）」は、JIS X 0000 の品なら耐圧 1MPa です（規格で決まる）。選ぶ商品がその規格の品か確かめてください。",
    ]);
  });

  it("規格で決まる部品と決まらない部品がまざるときは、決まらない部品を名指しする", () => {
    const c = withStandard("fc_w26_quick");
    const notes = pressureNotes(solve(A, c).proposals[0]!, c);
    expect(notes).toContain(
      "「切替コック（自在水栓用。W26 めねじ → W26 おねじ ＋ G1/2 おねじ）」「径違い継手（G1/2 めねじ → G3/4 おねじ）」は、規格で耐圧が決まりません。商品を選ぶときに、メーカーの仕様で耐圧を確かめてください。",
    );
  });

  it("規格で決まっても、採点は変わらない", () => {
    const before = solve(A, catalog).proposals.map((p) => p.score);
    const after = solve(A, withStandard("dv_quick")).proposals.map((p) => p.score);
    expect(after).toEqual(before);
  });

  it("常に水圧がかかる区間の部品を名指しする（同じ部品は1回だけ）", () => {
    const notes = pressureNotes(solve(A, catalog).proposals[0]!, catalog);
    expect(notes.at(-1)).toBe(
      "「切替コック（自在水栓用。W26 めねじ → W26 おねじ ＋ G1/2 おねじ）」「径違い継手（G1/2 めねじ → G3/4 おねじ）」は、常に水圧がかかる区間にあります。特に耐圧の確かな商品を選んでください。",
    );
  });

  it("Web 画面のおすすめの構成に、耐圧の確かめ方を出す", () => {
    const html = resultHtml(solve(A, catalog).proposals, catalog, A);
    expect(html).toContain("<h3>耐圧の確かめ方</h3>");
    expect(html).toContain("メーカーの仕様で耐圧を確かめてください");
  });
});
