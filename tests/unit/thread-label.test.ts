import { describe, expect, it } from "vitest";
import { loadCatalog } from "../../src/catalog/node.js";
import { solve } from "../../src/solver.js";
import { parseThreadLabel } from "../../src/thread-label.js";

const ok = (text: string, g?: "male" | "female") => {
  const r = parseThreadLabel(text, g);
  if ("error" in r) throw new Error(r.error);
  return r.thread;
};
const err = (text: string, g?: "male" | "female") => {
  const r = parseThreadLabel(text, g);
  return "error" in r ? r.error : undefined;
};

describe("器具に書いてあるねじの表記を読む", () => {
  it("今の JIS の表記", () => {
    expect(ok("Rc1/4")).toEqual({ standard: "Rc", gender: "female", nominalSize: "1/4" });
    expect(ok("R 1/2")).toEqual({ standard: "R", gender: "male", nominalSize: "1/2" });
    expect(ok("G3/4 めねじ")).toEqual({ standard: "G", gender: "female", nominalSize: "3/4" });
    expect(ok("Ｇ１／２ オネジ")).toEqual({ standard: "G", gender: "male", nominalSize: "1/2" });
    expect(ok("Rc½")).toEqual({ standard: "Rc", gender: "female", nominalSize: "1/2" });
    expect(ok("R1")).toEqual({ standard: "R", gender: "male", nominalSize: "1" });
  });

  it("古い JIS の PT・PF と、呼び径の A", () => {
    expect(ok("PT1/4 めねじ")).toEqual({ standard: "Rc", gender: "female", nominalSize: "1/4" });
    expect(ok("PT3/8 おねじ")).toEqual({ standard: "R", gender: "male", nominalSize: "3/8" });
    expect(ok("PF1/2 メネジ")).toEqual({ standard: "G", gender: "female", nominalSize: "1/2" });
    expect(ok("Rc 8A")).toEqual({ standard: "Rc", gender: "female", nominalSize: "1/4" });
  });

  it("W26・ワンタッチ・ホース", () => {
    expect(ok("W26山20", "male")).toEqual({ standard: "W26", gender: "male", nominalSize: "W26" });
    expect(ok("ワンタッチ（コネクター）")).toEqual({ standard: "hose_quick", gender: "female", nominalSize: "std" });
    expect(ok("ホース内径15")).toEqual({ standard: "hose_barb", gender: "female", nominalSize: "15" });
  });

  it("ねじの無い蛇口", () => {
    expect(ok("ねじ無し")).toEqual({ standard: "faucet_plain", gender: "male", nominalSize: "14-18" });
    expect(ok("先にねじが無い横水栓")).toEqual({ standard: "faucet_plain", gender: "male", nominalSize: "14-18" });
  });

  it("おす・めすが決まらないときは、確かめるよう返す。蛇口は既定でおねじ", () => {
    expect(err("PT1/2")).toMatch(/おねじ.*めねじ/);
    expect(err("G1/2")).toMatch(/おねじ.*めねじ/);
    expect(ok("G1/2", "male")).toEqual({ standard: "G", gender: "male", nominalSize: "1/2" });
  });

  it("表にない規格や径は、理由を添えて断る", () => {
    expect(err("NPT1/4")).toMatch(/アメリカ/);
    expect(err("Rp1/2")).toMatch(/Rp/);
    expect(err("M20×1.5")).toMatch(/メートル/);
    expect(err("R1-1/4")).toMatch(/表/);
    expect(err("ホース内径12")).toMatch(/15/);
  });
});

describe("一覧にない器具を、受け口のねじで受け付ける", () => {
  const catalog = loadCatalog();
  const faucet = { standard: "G", gender: "male", nominalSize: "1/2" } as const;

  it("名前と受け口だけで計算できる", () => {
    const r = solve({ faucet, lines: [{ name: "浄水器", inlet: ok("G1/2 めねじ") }], simultaneous: false }, catalog);
    expect(r.proposals.length).toBeGreaterThan(0);
  });

  it("水を出し止めする器具（stopsFlow）なら、常に水圧がかかる前提で採点し、使い方の注意も変わる", () => {
    const line = { name: "電磁弁", inlet: ok("PT1/4 めねじ") };
    const plain = solve({ faucet, lines: [line, { kind: "sprinkler_hose" }], simultaneous: false }, catalog).proposals[0]!;
    const stops = solve({ faucet, lines: [{ ...line, stopsFlow: true }, { kind: "sprinkler_hose" }], simultaneous: false }, catalog).proposals[0]!;
    expect(stops.score).toBeLessThanOrEqual(plain.score);
    expect(stops.findings.some((f) => /常に水圧/.test(f.message))).toBe(true);
  });

  it("一覧の器具（kind）も、受け口のねじ（inlet）も無いつなぐ先は断る", () => {
    expect(() => solve({ faucet, lines: [{ name: "何か" }], simultaneous: false }, catalog)).toThrow(/kind|inlet/);
  });
});
