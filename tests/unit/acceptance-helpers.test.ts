// 合格テストの検査関数そのものが正しく判定するかを、手書きの構成で確かめる。

import { describe, expect, it } from "vitest";
import { Proposal, type Part, type Thread } from "../../src/schema.js";
import {
  branchesBelowRestriction,
  reachesAllLines,
  standardRoundTrips,
} from "../acceptance/helpers.js";

const t = (standard: Thread["standard"], gender: Thread["gender"], nominalSize: string): Thread => ({
  standard,
  gender,
  nominalSize,
});

const faucetConnector: Part = {
  id: "fc",
  partRef: "faucet_connector_w26_g12",
  category: "faucet_connector",
  ports: [
    { id: "in", direction: "inlet", thread: t("W26", "female", "W26") },
    { id: "out", direction: "outlet", thread: t("G", "male", "1/2") },
  ],
};

const tee = (id: string, size: string): Part => ({
  id,
  partRef: `tee_g${size}`,
  category: "tee",
  ports: [
    { id: "in", direction: "inlet", thread: t("G", "female", size) },
    { id: "a", direction: "outlet", thread: t("G", "male", size) },
    { id: "b", direction: "outlet", thread: t("G", "male", size) },
  ],
});

const reducer: Part = {
  id: "red",
  partRef: "reducer_g12_g38",
  category: "reducer",
  ports: [
    { id: "in", direction: "inlet", thread: t("G", "female", "1/2") },
    { id: "out", direction: "outlet", thread: t("G", "male", "3/8") },
  ],
};

const adapter = (id: string, from: Thread, to: Thread): Part => ({
  id,
  partRef: id,
  category: "adapter",
  ports: [
    { id: "in", direction: "inlet", thread: from },
    { id: "out", direction: "outlet", thread: to },
  ],
});

describe("branchesBelowRestriction", () => {
  it("分岐が絞りより上流なら空", () => {
    const p = Proposal.parse({
      parts: [faucetConnector, tee("tee", "1/2"), reducer],
      connections: [
        { from: { part: "faucet", port: "outlet" }, to: { part: "fc", port: "in" } },
        { from: { part: "fc", port: "out" }, to: { part: "tee", port: "in" } },
        { from: { part: "tee", port: "a" }, to: { part: "red", port: "in" } },
        { from: { part: "red", port: "out" }, to: { part: "line:0", port: "inlet" } },
        { from: { part: "tee", port: "b" }, to: { part: "line:1", port: "inlet" } },
      ],
      findings: [],
      penalty: 0,
      pressureChecks: [],
      score: 0,
    });
    expect(reachesAllLines(p, 2)).toBe(true);
    expect(branchesBelowRestriction(p)).toEqual([]);
  });

  it("絞りの下流に分岐があれば、その分岐を返す", () => {
    const p = Proposal.parse({
      parts: [faucetConnector, reducer, tee("tee", "3/8")],
      connections: [
        { from: { part: "faucet", port: "outlet" }, to: { part: "fc", port: "in" } },
        { from: { part: "fc", port: "out" }, to: { part: "red", port: "in" } },
        { from: { part: "red", port: "out" }, to: { part: "tee", port: "in" } },
        { from: { part: "tee", port: "a" }, to: { part: "line:0", port: "inlet" } },
        { from: { part: "tee", port: "b" }, to: { part: "line:1", port: "inlet" } },
      ],
      findings: [],
      penalty: 0,
      pressureChecks: [],
      score: 0,
    });
    expect(branchesBelowRestriction(p)).toEqual(["tee"]);
  });
});

describe("standardRoundTrips", () => {
  it("G → R → G は1回", () => {
    const p = Proposal.parse({
      parts: [
        faucetConnector,
        adapter("g2r", t("G", "female", "1/2"), t("R", "male", "1/2")),
        adapter("rc2g", t("Rc", "female", "1/2"), t("G", "male", "1/2")),
      ],
      connections: [
        { from: { part: "faucet", port: "outlet" }, to: { part: "fc", port: "in" } },
        { from: { part: "fc", port: "out" }, to: { part: "g2r", port: "in" } },
        { from: { part: "g2r", port: "out" }, to: { part: "rc2g", port: "in" } },
        { from: { part: "rc2g", port: "out" }, to: { part: "line:0", port: "inlet" } },
      ],
      findings: [],
      penalty: 0,
      pressureChecks: [],
      score: 0,
    });
    expect(standardRoundTrips(p)).toBe(1);
  });

  it("G だけなら0回", () => {
    const p = Proposal.parse({
      parts: [faucetConnector, tee("tee", "1/2")],
      connections: [
        { from: { part: "faucet", port: "outlet" }, to: { part: "fc", port: "in" } },
        { from: { part: "fc", port: "out" }, to: { part: "tee", port: "in" } },
        { from: { part: "tee", port: "a" }, to: { part: "line:0", port: "inlet" } },
        { from: { part: "tee", port: "b" }, to: { part: "line:1", port: "inlet" } },
      ],
      findings: [],
      penalty: 0,
      pressureChecks: [],
      score: 0,
    });
    expect(standardRoundTrips(p)).toBe(0);
  });
});
