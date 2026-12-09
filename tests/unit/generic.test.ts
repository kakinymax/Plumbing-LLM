import { describe, expect, it } from "vitest";
import { loadCatalog } from "../../src/catalog/node.js";
import { lint } from "../../src/lint.js";
import type { SolveInput } from "../../src/schema.js";
import { solve } from "../../src/solver.js";
import { resultHtml } from "../../src/web/view.js";

const catalog = loadCatalog();
const generated = catalog.parts.filter((p) => p.origin === "generated");
const listed = catalog.parts.filter((p) => p.origin === "listed");
const w26 = { standard: "W26", gender: "male", nominalSize: "W26" } as const;
const sig = (p: (typeof catalog.parts)[number]) =>
  p.ports.map((x) => `${x.direction}:${x.thread.standard}/${x.thread.gender}/${x.thread.nominalSize}`).join(",");

describe("自動で用意する変換ジョイントの型", () => {
  it("ねじ規格の表から用意し、市販品は未確認の印を付ける", () => {
    expect(generated.length).toBeGreaterThan(200);
    const w26ToR14 = catalog.parts.find((p) => p.id === "g_fc_w26w26f_r14m")!;
    expect(w26ToR14.name).toBe("水栓継手（W26 → R1/4 おねじ）");
    expect(w26ToR14.origin).toBe("generated");
  });

  it("一覧の部品と同じ形の型は作らない", () => {
    const listedSigs = new Set(listed.map(sig));
    expect(generated.filter((p) => listedSigs.has(sig(p)))).toEqual([]);
  });

  it("分岐と弁は作らない。どれも入口1つ・出口1つ", () => {
    for (const p of generated) {
      expect(p.category.endsWith("_valve") || p.category === "tee").toBe(false);
      expect(p.ports).toHaveLength(2);
    }
  });

  it("規格と呼び径を一度に両方は変えない（ホース・蛇口継手を除く）", () => {
    for (const p of generated.filter((x) => ["adapter", "reducer"].includes(x.category))) {
      const [i, o] = [p.ports[0]!.thread, p.ports[1]!.thread];
      if (i.standard.startsWith("hose") || o.standard.startsWith("hose")) continue;
      const family = (s: string) => (s === "G" ? "G" : "taper");
      expect(family(i.standard) !== family(o.standard) && i.nominalSize !== o.nominalSize).toBe(false);
    }
  });

  it("同じ減点なら、一覧の部品の案を先に出す", () => {
    // ホースだけ：一覧の蛇口ニップルと同じ点の未確認の型があっても、一覧の部品が1番目
    const best = solve({ faucet: w26, lines: [{ kind: "sprinkler_hose" }], simultaneous: false }, catalog).proposals[0]!;
    expect(best.parts.map((x) => x.partRef)).toEqual(["fc_w26_quick"]);
  });

  it("「1点で置き換えられる」の指摘には、未確認の型を勧めない", () => {
    // W26 → G1/2 → R1/2 の2点は、未確認の型「水栓継手（W26 → R1/2 おねじ）」1点と同じ形だが、指摘しない
    const parts = [
      { id: "a", partRef: "fc_w26_g12" },
      { id: "b", partRef: "ad_g12_r12" },
      { id: "c", partRef: "sv_rc12" },
      { id: "d", partRef: "g_hq_r12m_quickstdm" },
    ].map((x) => {
      const c = catalog.parts.find((p) => p.id === x.partRef)!;
      return { id: x.id, partRef: c.id, category: c.category, ports: c.ports };
    });
    const connections = [
      { from: { part: "faucet", port: "outlet" }, to: { part: "a", port: "in" } },
      { from: { part: "a", port: "out" }, to: { part: "b", port: "in" } },
      { from: { part: "b", port: "out" }, to: { part: "c", port: "in" } },
      { from: { part: "c", port: "out" }, to: { part: "d", port: "in" } },
      { from: { part: "d", port: "out" }, to: { part: "line:0", port: "inlet" } },
    ];
    const input: SolveInput = { faucet: w26, lines: [{ kind: "sprinkler_hose" }], simultaneous: false };
    const r = lint({ parts, connections }, input, catalog);
    expect(r.findings.map((f) => f.code)).not.toContain("replaceable_sequence");
  });

  it("画面では、未確認の部品に印を付けて説明する", () => {
    const input: SolveInput = {
      faucet: w26,
      lines: [{ kind: "auto_valve", inlet: { standard: "Rc", gender: "female", nominalSize: "1/4" } }, { kind: "sprinkler_hose" }],
      simultaneous: false,
    };
    const html = resultHtml(solve(input, catalog).proposals, catalog, input);
    expect(html).toContain('<span class="tag">市販品は未確認</span>');
    expect(html).toContain("同じ形の商品が売られているかは確かめていません");
  });
});
