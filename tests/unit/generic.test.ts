import { describe, expect, it } from "vitest";
import { isConfirmed } from "../../src/catalog/confirmed.js";
import { loadCatalog } from "../../src/catalog/node.js";
import type { Catalog } from "../../src/catalog/schema.js";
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
    const w26ToG38 = catalog.parts.find((p) => p.id === "g_fc_w26w26f_g38m")!;
    expect(w26ToG38.name).toBe("水栓継手（W26 → G3/8 おねじ）");
    expect(w26ToG38.origin).toBe("generated");
  });

  it("ワンタッチと W26 の相手は G だけ。テーパねじ（R/Rc）と組む型は作らない", () => {
    // 4社のカタログに、ワンタッチや W26 を R/Rc と直接組む商品は無かった（2026-12-10）
    const special = (s: string) => s === "hose_quick" || s === "W26";
    for (const p of generated) {
      const stds = p.ports.map((x) => x.thread.standard);
      if (stds.some(special)) expect(stds.some((s) => s === "R" || s === "Rc")).toBe(false);
    }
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
    // W26 → G1/2 → G3/8 の2点は、未確認の型「水栓継手（W26 → G3/8 おねじ）」1点と同じ形だが、勧めない
    const parts = [
      { id: "a", partRef: "fc_w26_g12" },
      { id: "b", partRef: "rd_g12_g38" },
      { id: "c", partRef: "g_hq_g38f_quickstdm" },
    ].map((x) => {
      const c = catalog.parts.find((p) => p.id === x.partRef)!;
      return { id: x.id, partRef: c.id, category: c.category, ports: c.ports };
    });
    const connections = [
      { from: { part: "faucet", port: "outlet" }, to: { part: "a", port: "in" } },
      { from: { part: "a", port: "out" }, to: { part: "b", port: "in" } },
      { from: { part: "b", port: "out" }, to: { part: "c", port: "in" } },
      { from: { part: "c", port: "out" }, to: { part: "line:0", port: "inlet" } },
    ];
    const input: SolveInput = { faucet: w26, lines: [{ kind: "sprinkler_hose" }], simultaneous: false };
    const r = lint({ parts, connections }, input, catalog);
    // 3点まとめて一覧の「蛇口ニップル」1点にできる指摘は出てよいが、未確認の型は名前を出さない
    expect(r.findings.some((f) => f.message.includes("水栓継手（W26 → G3/8"))).toBe(false);
  });

  it("画面では、未確認の部品に印を付けて説明する", () => {
    const input: SolveInput = {
      faucet: w26,
      lines: [{ kind: "auto_valve", inlet: { standard: "Rc", gender: "female", nominalSize: "1/4" } }, { kind: "sprinkler_hose" }],
      simultaneous: false,
    };
    // 裏付けのデータが増えても変わらないよう、自動で用意した型の裏付けを外した一覧で確かめる
    const bare: Catalog = { ...catalog, parts: catalog.parts.map((p) => (p.origin === "generated" ? { ...p, evidence: [] } : p)) };
    const html = resultHtml(solve(input, bare).proposals, bare, input);
    expect(html).toContain('<span class="tag">市販品は未確認</span>');
    expect(html).toContain("同じ形の商品が売られているかは確かめていません");
  });

  it("どの案にも未確認の部品が入るときは、確認済みの部品だけで組める一番良い案を最後に足す", () => {
    // 裏付けのデータが増えても変わらないよう、自動で用意した型の裏付けを外した一覧で確かめる
    const bare: Catalog = { ...catalog, parts: catalog.parts.map((p) => (p.origin === "generated" ? { ...p, evidence: [] } : p)) };
    const input: SolveInput = { faucet: w26, lines: [{ kind: "solenoid_rc14" }, { kind: "sprinkler_hose" }], simultaneous: false };
    const ps = solve(input, bare).proposals;
    const ref = new Map(bare.parts.map((p) => [p.id, p]));
    const allConfirmed = (p: (typeof ps)[number]) => p.parts.every((x) => isConfirmed(ref.get(x.partRef)!));
    expect(ps.slice(0, -1).some(allConfirmed)).toBe(false);
    expect(allConfirmed(ps.at(-1)!)).toBe(true);
    expect(ps).toHaveLength(6);
  });

  it("裏付け（data/evidence.yaml）のある型は確認済みとして扱い、印を付けない", () => {
    const id = "g_rd_rc12f_r14m";
    const evidence = [{ part: id, maker: "試験", product: "試験用", url: "https://example.com/", quote: "Rc1/2×R1/4", checked: "2026-12-09" }];
    const withEvidence: Catalog = {
      ...catalog,
      parts: catalog.parts.map((p) => (p.id === id ? { ...p, evidence } : p.origin === "generated" ? { ...p, evidence: [] } : p)),
    };
    const input: SolveInput = { faucet: w26, lines: [{ kind: "solenoid_rc14" }, { kind: "sprinkler_hose" }], simultaneous: false };
    const ps = solve(input, withEvidence).proposals;
    expect(ps[0]!.parts.map((x) => x.partRef)).toContain(id);
    expect(ps).toHaveLength(5); // 1番目が確認済みだけになったので、足す案はない
    const bestSection = resultHtml(ps, withEvidence, input).split("ほかの案と、選ばなかった理由")[0]!;
    expect(bestSection).not.toContain('<span class="tag">市販品は未確認</span>');
  });
});
