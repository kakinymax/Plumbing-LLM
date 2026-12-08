import { describe, expect, it } from "vitest";
import { loadCatalog } from "../../src/catalog/node.js";
import { lint } from "../../src/lint.js";
import type { Proposal, SolveInput } from "../../src/schema.js";
import { solve, UnsupportedInputError } from "../../src/solver.js";

const catalog = loadCatalog();
const faucet = { standard: "W26", gender: "male", nominalSize: "W26" } as const;
const two = (simultaneous: boolean): SolveInput => ({
  faucet,
  lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }],
  simultaneous,
});
const hoseOnly: SolveInput = { faucet, lines: [{ kind: "sprinkler_hose" }], simultaneous: false };

const refs = (p: Proposal) => p.parts.map((x) => x.partRef);
const codes = (p: Proposal) => p.findings.map((f) => f.code);

describe("solve", () => {
  it("同じ入力なら毎回同じ結果", () => {
    expect(solve(two(false), catalog)).toEqual(solve(two(false), catalog));
  });

  it("候補は点数の高い順", () => {
    for (const input of [two(false), two(true), hoseOnly]) {
      const scores = solve(input, catalog).proposals.map((p) => p.score);
      expect(scores).toEqual([...scores].sort((a, b) => b - a));
    }
  });

  it("電磁弁は使わない（自動弁は手持ち）", () => {
    for (const input of [two(false), two(true)]) {
      for (const p of solve(input, catalog).proposals) expect(refs(p)).not.toContain("sol_g34");
    }
  });

  it("同時に使うなら切替弁は出さない", () => {
    for (const p of solve(two(true), catalog).proposals) {
      expect(p.parts.some((x) => x.category === "diverter_valve")).toBe(false);
    }
  });

  it("ホースだけなら、バンド留めよりワンタッチを先に出す", () => {
    expect(refs(solve(hoseOnly, catalog).proposals[0]!)).toEqual(["fc_w26_quick"]);
  });

  it("ラインが3本以上は未対応として断る", () => {
    const input: SolveInput = { faucet, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }, { kind: "sprinkler_hose" }], simultaneous: true };
    expect(() => solve(input, catalog)).toThrow(UnsupportedInputError);
  });

  it("2本のラインでも Workers 無料枠（CPU 10ms）に収まる", () => {
    for (let i = 0; i < 5; i++) solve(two(false), catalog); // 温める
    const times = Array.from({ length: 9 }, () => {
      const t = performance.now();
      solve(two(false), catalog);
      return performance.now() - t;
    }).sort((a, b) => a - b);
    expect(times[4]).toBeLessThan(10);
  });
});

describe("lint", () => {
  const chain = (...ids: string[]) => {
    const parts = ids.map((id, i) => {
      const c = catalog.parts.find((x) => x.id === id)!;
      return { id: `p${i}`, partRef: id, category: c.category, ports: c.ports };
    });
    const connections = parts.map((p, i) => ({
      from: i === 0 ? { part: "faucet", port: "outlet" } : { part: `p${i - 1}`, port: "out" },
      to: { part: p.id, port: "in" },
    }));
    connections.push({ from: { part: `p${parts.length - 1}`, port: "out" }, to: { part: "line:0", port: "inlet" } });
    return { parts, connections };
  };

  it("規格の往復を見つける（G → R → G）", () => {
    const r = lint(chain("fc_w26_g12", "ad_g12_r12", "ad_rc12_g12", "ad_g12_quick"), hoseOnly, catalog);
    expect(r.findings.map((f) => f.code)).toContain("standard_roundtrip");
  });

  it("外してもつながる部品を見つける", () => {
    const r = lint(chain("fc_w26_quick", "hc_quick_swivel"), hoseOnly, catalog);
    expect(r.findings.find((f) => f.code === "removable_part")?.partIds).toEqual(["p1"]);
  });

  it("既製品1点で置き換えられる並びを見つける", () => {
    const r = lint(chain("fc_w26_g12", "ad_g12_quick"), hoseOnly, catalog);
    expect(r.findings.map((f) => f.code)).toContain("replaceable_sequence");
  });

  it("弁を含む並びは置き換えの対象にしない", () => {
    const r = lint(chain("fc_w26_quick", "sv_quick"), hoseOnly, catalog);
    expect(r.findings.map((f) => f.code)).not.toContain("replaceable_sequence");
  });

  it("同時に使わないのにチーズで分岐すると指摘する", () => {
    const top = solve(two(true), catalog).proposals[0]!;
    expect(codes(top)).not.toContain("idle_branch_pressurized");
    const r = lint(top, two(false), catalog);
    expect(r.findings.map((f) => f.code)).toContain("idle_branch_pressurized");
  });

  it("耐圧未確認の部品は減点する", () => {
    const r = lint(chain("fc_w26_quick"), hoseOnly, catalog);
    expect(r.findings.map((f) => f.code)).toContain("pressure_unverified");
  });
});
