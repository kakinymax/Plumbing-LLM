// docs/PLAN.md の合格テスト A〜C。元は実際の屋外蛇口の相談。
// 期待結果は人間が確認してから固定する。変えたいときは人間を呼ぶ（CLAUDE.md）。

import { describe, expect, it } from "vitest";
import { SolveResult, type SolveInput } from "../../src/schema.js";
import { loadCatalog } from "../../src/catalog/node.js";
import { solve } from "../../src/solver.js";
import {
  FAUCET_W26,
  branchesBelowRestriction,
  countCategory,
  reachesAllLines,
  standardRoundTrips,
} from "./helpers.js";

const catalog = loadCatalog();

function firstProposal(input: SolveInput) {
  const result = SolveResult.parse(solve(input, catalog));
  const first = result.proposals[0]!;
  expect(reachesAllLines(first, input.lines.length)).toBe(true);
  return first;
}

describe("A：同時に使わない", () => {
  const input: SolveInput = {
    faucet: FAUCET_W26,
    lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }],
    simultaneous: false,
  };

  it("最初の回答が切替弁1個の構成で、チーズでの分岐は出さない", () => {
    const p = firstProposal(input);
    expect(countCategory(p, "diverter_valve")).toBe(1);
    expect(countCategory(p, "tee")).toBe(0);
  });

  it("自動弁は手持ちなので、構成に含めない", () => {
    const p = firstProposal(input);
    expect(countCategory(p, "solenoid_valve")).toBe(0);
  });
});

describe("B：同時に使う", () => {
  const input: SolveInput = {
    faucet: FAUCET_W26,
    lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }],
    simultaneous: true,
  };

  it("両方に同時に流せる分岐（チーズ）がある", () => {
    const p = firstProposal(input);
    expect(countCategory(p, "tee")).toBeGreaterThanOrEqual(1);
  });

  it("分岐が径を絞るより上流にある", () => {
    const p = firstProposal(input);
    expect(branchesBelowRestriction(p)).toEqual([]);
  });

  it("規格の往復は0回", () => {
    const p = firstProposal(input);
    expect(standardRoundTrips(p)).toBe(0);
  });

  it("自動弁は手持ちなので、構成に含めない", () => {
    const p = firstProposal(input);
    expect(countCategory(p, "solenoid_valve")).toBe(0);
  });
});

describe("C：ホースだけ", () => {
  const input: SolveInput = {
    faucet: FAUCET_W26,
    lines: [{ kind: "sprinkler_hose" }],
    simultaneous: false,
  };

  it("部品1〜2点で、余計な変換継手を足さない", () => {
    const p = firstProposal(input);
    expect(p.parts.length).toBeGreaterThanOrEqual(1);
    expect(p.parts.length).toBeLessThanOrEqual(2);
    expect(countCategory(p, "adapter")).toBe(0);
    expect(countCategory(p, "reducer")).toBe(0);
  });
});
