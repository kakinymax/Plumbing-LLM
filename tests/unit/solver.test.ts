import { describe, expect, it } from "vitest";
import { loadCatalog } from "../../src/catalog/node.js";
import { InvalidConfigError, lint } from "../../src/lint.js";
import type { Part, Proposal, SolveInput } from "../../src/schema.js";
import { solve, solveUncached, UnsupportedInputError } from "../../src/solver.js";
import { QUICK_BRAND_NOTE, usageNotes } from "../../src/usage.js";
import { largeCatalog } from "./support/large-catalog.js";

const catalog = loadCatalog();
const faucet = { standard: "W26", gender: "male", nominalSize: "W26" } as const;
const two = (simultaneous: boolean): SolveInput => ({
  faucet,
  lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }],
  simultaneous,
});
const rc14 = { standard: "Rc", gender: "female", nominalSize: "1/4" } as const;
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

  it("つなぐ先が空なら断る（入力の検査を通さずに呼んでも）", () => {
    expect(() => solveUncached({ faucet, lines: [], simultaneous: false }, catalog)).toThrow(UnsupportedInputError);
  });

  it("つなぐ先が4つ以上は未対応として断る", () => {
    const input: SolveInput = { faucet, lines: [{ kind: "auto_valve" }, ...Array(3).fill({ kind: "sprinkler_hose" })], simultaneous: true };
    expect(() => solve(input, catalog)).toThrow(UnsupportedInputError);
  });

  const g12 = { standard: "G", gender: "male", nominalSize: "1/2" } as const;
  const g34 = { standard: "G", gender: "male", nominalSize: "3/4" } as const;
  /** 中央値で測る（最初の数回は温める） */
  const median = (input: SolveInput, cat = catalog) => {
    for (let i = 0; i < 5; i++) solveUncached(input, cat);
    const times = Array.from({ length: 9 }, () => {
      const t = performance.now();
      solveUncached(input, cat);
      return performance.now() - t;
    }).sort((a, b) => a - b);
    return times[4]!;
  };
  /** 時間のかかる入力：蛇口3種類 × つなぐ先1〜3つ（工業用の電磁弁を含む） × 同時に使う／使わない */
  const heavyInputs = (): SolveInput[] =>
    [faucet, g12, g34].flatMap((f) =>
      [
        [{ kind: "solenoid_rc14" }],
        [{ kind: "solenoid_rc14" }, { kind: "sprinkler_hose" }],
        [{ kind: "auto_valve" }, { kind: "solenoid_rc14" }, { kind: "sprinkler_hose" }],
        [{ kind: "solenoid_rc14" }, { kind: "solenoid_rc14" }, { kind: "sprinkler_hose" }],
      ].flatMap((lines) => [false, true].map((simultaneous) => ({ faucet: f, lines, simultaneous }))),
    );

  it("つなぐ先が3つでも Workers 無料枠（CPU 10ms）に収まる", () => {
    for (const input of heavyInputs()) expect(median(input)).toBeLessThan(10);
  });

  it("部品を数百点に増やしても CPU 10ms に収まる", () => {
    const large = largeCatalog(catalog);
    expect(large.parts.length).toBeGreaterThan(300);
    for (const input of heavyInputs()) expect(median(input, large)).toBeLessThan(10);
  });
});

describe("出口の太さが違う分岐", () => {
  /** G3/4 めねじ入口・出口が G1/2 と G3/4 のチーズを足した一覧（出口の順番を選べる） */
  const withMixedTee = (outs: ["1/2", "3/4"] | ["3/4", "1/2"]) => {
    const t = (nominalSize: string, gender: "male" | "female") => ({ standard: "G", gender, nominalSize }) as const;
    const tee = {
      id: "tee_mixed",
      name: "試験用の径違いチーズ",
      category: "tee",
      ports: [
        { id: "in", direction: "inlet", thread: t("3/4", "female") },
        { id: "a", direction: "outlet", thread: t(outs[0], "male") },
        { id: "b", direction: "outlet", thread: t(outs[1], "male") },
      ],
      pressure: null,
      traits: [],
      origin: "listed",
      evidence: [],
    } as const;
    return { ...catalog, parts: [...catalog.parts.filter((p) => !["tee_g34", "dv_g34"].includes(p.id)), tee] } as typeof catalog;
  };

  it("出口の並び順を入れ替えても、同じ点数の構成を出す（分岐の手前の絞りを出口ごとに見る）", () => {
    const g12in = { standard: "G", gender: "female", nominalSize: "1/2" } as const;
    const input: SolveInput = {
      faucet: { standard: "G", gender: "male", nominalSize: "3/4" },
      lines: [{ kind: "auto_valve", inlet: g12in }, { kind: "sprinkler_hose" }, { kind: "sprinkler_hose" }],
      simultaneous: true,
    };
    const best = (cat: typeof catalog) => lint(solve(input, cat).proposals[0]!, input, cat).penalty;
    expect(best(withMixedTee(["1/2", "3/4"]))).toBe(best(withMixedTee(["3/4", "1/2"])));
  });
});

describe("つなぐ先が3つ", () => {
  it("分岐の先でさらに分岐して、3つすべてに届く", () => {
    for (const simultaneous of [false, true]) {
      const input: SolveInput = { faucet, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }, { kind: "solenoid_rc14" }], simultaneous };
      const best = solve(input, catalog).proposals[0]!;
      expect(best.parts.filter((x) => x.category === "tee" || x.category === "diverter_valve")).toHaveLength(2);
      for (const i of [0, 1, 2]) expect(best.connections.some((c) => c.to.part === `line:${i}`)).toBe(true);
      expect(() => lint(best, input, catalog)).not.toThrow();
      expect(lint(best, input, catalog).score).toBe(best.score);
    }
  });

  it("同時に使うなら切替弁は出さない", () => {
    const input: SolveInput = { faucet, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }, { kind: "sprinkler_hose" }], simultaneous: true };
    for (const p of solve(input, catalog).proposals) expect(p.parts.some((x) => x.category === "diverter_valve")).toBe(false);
  });
});

describe("自動弁の入口を指定する", () => {
  const g12 = { standard: "G", gender: "male", nominalSize: "1/2" } as const;
  /** 最後の部品の出口が、自動弁の入口（Rc1/4 めねじ）に合う R1/4 おねじか */
  const endsWithR14 = (p: Proposal) => {
    const into = p.connections.find((c) => c.to.part === "line:0")!;
    const port = p.parts.find((x) => x.id === into.from.part)!.ports.find((x) => x.id === into.from.port)!;
    return port.thread;
  };

  it("Rc1/4 めねじの入口までつなぐ（蛇口の形 3 種類とも）", () => {
    for (const f of [faucet, g12, { standard: "G", gender: "male", nominalSize: "3/4" } as const]) {
      const input: SolveInput = { faucet: f, lines: [{ kind: "auto_valve", inlet: rc14 }], simultaneous: false };
      const best = solve(input, catalog).proposals[0]!;
      expect(endsWithR14(best)).toEqual({ standard: "R", gender: "male", nominalSize: "1/4" });
    }
  });

  it("Rc1/4 の自動弁と散水ホースの2本でも構成が出る", () => {
    for (const simultaneous of [false, true]) {
      const input: SolveInput = { faucet: g12, lines: [{ kind: "auto_valve", inlet: rc14 }, { kind: "sprinkler_hose" }], simultaneous };
      expect(solve(input, catalog).proposals.length).toBeGreaterThan(0);
    }
  });

  it("G3/4 の蛇口で、工業用の電磁弁とタイマー弁の2つでも、分岐の手前で細くしない構成を出す", () => {
    for (const simultaneous of [false, true]) {
      const input: SolveInput = { faucet: { standard: "G", gender: "male", nominalSize: "3/4" }, lines: [{ kind: "solenoid_rc14" }, { kind: "auto_valve" }], simultaneous };
      const best = solve(input, catalog).proposals[0]!;
      expect(codes(best)).not.toContain("restriction_before_branch");
      expect(best.score).toBeGreaterThan(40);
    }
  });

  it("指定しなければ散水用のタイマー弁として計算する（今までと同じ）", () => {
    const withInlet: SolveInput = { faucet, lines: [{ kind: "auto_valve", inlet: rc14 }], simultaneous: false };
    const without: SolveInput = { faucet, lines: [{ kind: "auto_valve" }], simultaneous: false };
    expect(refs(solve(without, catalog).proposals[0]!)).toEqual(["fc_w26_g34"]);
    expect(refs(solve(withInlet, catalog).proposals[0]!)).not.toEqual(["fc_w26_g34"]);
  });

  it("ソルバーの案は、つながるかの検査を省かなくても通る（検査を省いてよい根拠）", () => {
    const faucets = [faucet, g12, { standard: "G", gender: "male", nominalSize: "3/4" } as const];
    for (const f of faucets) {
      for (const inlet of [undefined, rc14]) {
        for (const simultaneous of [false, true]) {
          const input: SolveInput = { faucet: f, lines: [{ kind: "auto_valve", ...(inlet ? { inlet } : {}) }, { kind: "sprinkler_hose" }], simultaneous };
          for (const p of solve(input, catalog).proposals) {
            expect(lint(p, input, catalog).score).toBe(p.score);
          }
        }
      }
    }
  });

  it("一覧の工業用の電磁弁（solenoid_rc14）は、入口に Rc1/4 を指定したのと同じ結果になる", () => {
    for (const simultaneous of [false, true]) {
      const byDevice: SolveInput = { faucet: g12, lines: [{ kind: "solenoid_rc14" }, { kind: "sprinkler_hose" }], simultaneous };
      const byInlet: SolveInput = { faucet: g12, lines: [{ kind: "auto_valve", inlet: rc14 }, { kind: "sprinkler_hose" }], simultaneous };
      expect(solve(byDevice, catalog).proposals.map((p) => p.score)).toEqual(solve(byInlet, catalog).proposals.map((p) => p.score));
    }
  });

  it("一覧にないつなぐ先は断る", () => {
    expect(() => solve({ faucet, lines: [{ kind: "no_such_device" }], simultaneous: false }, catalog)).toThrow(/一覧/);
  });

  it("部品データにないねじは断る", () => {
    const input: SolveInput = {
      faucet,
      lines: [{ kind: "auto_valve", inlet: { standard: "Rc", gender: "female", nominalSize: "5/8" } }],
      simultaneous: false,
    };
    expect(() => solve(input, catalog)).toThrow(/部品データにありません/);
  });
});

describe("首が回る蛇口のパイプの根元で分ける（台所の自在水栓）", () => {
  // パイプを外して切替コックを入れ、パイプを付け直す。もう一方はホースをつなぐ口まで
  const kitchen: SolveInput = { faucet, lines: [{ kind: "swivel_pipe" }, { kind: "sprinkler_hose" }], simultaneous: false };

  it("自在水栓用の切替コックに、元のパイプとホースの口をつなぐ", () => {
    const best = solve(kitchen, catalog).proposals[0]!;
    expect(best.parts.map((x) => x.partRef)).toEqual(["dv_w26_g12", "ad_g12_quick"]);
    const pipe = best.connections.find((c) => c.to.part === "line:0")!;
    expect(pipe.from.port).toBe("pipe");
    expect(best.findings).toEqual([]);
  });

  it("自動弁がないので、常に水圧がかかる部品はない", () => {
    const best = solve(kitchen, catalog).proposals[0]!;
    expect(best.pressureChecks.some((c) => c.pressurized)).toBe(false);
  });

  it("自動弁がないときの切替弁の注意は、自動弁に触れない", () => {
    const best = solve(kitchen, catalog).proposals[0]!;
    expect(usageNotes(best, kitchen, catalog)).toEqual(["切替弁は、どちらか一方にだけ水を流します。使う側に切り替えてから蛇口を開けてください。", QUICK_BRAND_NOTE]);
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

  it("呼び径を持たない接続を挟んだ往復も数える（G1/2 → ワンタッチ → G1/2）", () => {
    const r = lint(chain("fc_w26_g12", "ad_g12_quick", "ad_quick_g12", "ad_g12_barb15"), hoseOnly, catalog);
    expect(r.findings.map((f) => f.code)).toContain("standard_roundtrip");
  });

  it("規格を変えずに太さだけ変えるのは往復ではない", () => {
    const av: SolveInput = { faucet, lines: [{ kind: "auto_valve" }], simultaneous: false };
    const r = lint(chain("fc_w26_g34", "rd_g34_g12", "ad_g12_quick"), av, catalog);
    expect(r.findings.map((f) => f.code)).not.toContain("standard_roundtrip");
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

  it("ワンタッチを挟んで径を絞っても、分岐より上流の絞りと数える（G3/4 → ワンタッチ → G1/2）", () => {
    const g34 = { standard: "G", gender: "male", nominalSize: "3/4" } as const;
    const ids = ["ad_g34_quick", "ad_quick_g12", "dv_g12", "ad_g12_quick", "ad_g12_quick"];
    const parts = ids.map((id, i) => {
      const c = catalog.parts.find((x) => x.id === id)!;
      return { id: `p${i}`, partRef: id, category: c.category, ports: c.ports };
    });
    const e = (part: string, port: string) => ({ part, port });
    const connections = [
      { from: e("faucet", "outlet"), to: e("p0", "in") },
      { from: e("p0", "out"), to: e("p1", "in") },
      { from: e("p1", "out"), to: e("p2", "in") },
      { from: e("p2", "a"), to: e("p3", "in") },
      { from: e("p2", "b"), to: e("p4", "in") },
      { from: e("p3", "out"), to: e("line:0", "inlet") },
      { from: e("p4", "out"), to: e("line:1", "inlet") },
    ];
    const input: SolveInput = { faucet: g34, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }], simultaneous: false };
    const r = lint({ parts, connections }, input, catalog);
    expect(r.findings.map((f) => f.code)).toContain("restriction_before_branch");
  });

  it("同時に使わないのにチーズで分岐すると指摘する", () => {
    const top = solve(two(true), catalog).proposals[0]!;
    expect(codes(top)).not.toContain("idle_branch_pressurized");
    const r = lint(top, two(false), catalog);
    expect(r.findings.map((f) => f.code)).toContain("idle_branch_pressurized");
  });

  it("耐圧は採点に使わず、部品ごとの確かめ方を返す", () => {
    const r = lint(chain("fc_w26_quick"), hoseOnly, catalog);
    expect(r.findings).toEqual([]);
    expect(r.pressureChecks).toHaveLength(1);
    expect(r.pressureChecks[0]).toMatchObject({ pressurized: false, standard: null });
  });

  it("水を出し止めする器具までの部品は常に水圧がかかる区間、切替弁の反対側はかからない区間として返す", () => {
    const top = solve(two(false), catalog).proposals[0]!;
    expect(top.pressureChecks.map((c) => c.partId)).toEqual(top.parts.map((x) => x.id));
    const pr = new Map(top.pressureChecks.map((c) => [top.parts.find((x) => x.id === c.partId)!.partRef, c.pressurized]));
    expect(pr.get("dv_w26_g12")).toBe(true);
    expect(pr.get("fc_w26_quick")).toBe(false);
  });

  it("ねじが合わない構成は検査を断る（G1/2 おねじを散水ホースに直結）", () => {
    expect(() => lint(chain("fc_w26_g12"), hoseOnly, catalog)).toThrow(InvalidConfigError);
  });

  it("ラインに届かない構成は検査を断る", () => {
    const c = chain("fc_w26_quick");
    c.connections.pop();
    expect(() => lint(c, hoseOnly, catalog)).toThrow(/何にもつながっていません/);
  });

  it("存在しない接続口や、同じ接続口への2本目は検査を断る", () => {
    const bad = chain("fc_w26_quick");
    bad.connections[0]!.to.port = "nope";
    expect(() => lint(bad, hoseOnly, catalog)).toThrow(/入口ではありません/);
    const dup = chain("fc_w26_quick");
    dup.connections.push({ ...dup.connections[1]! });
    expect(() => lint(dup, hoseOnly, catalog)).toThrow(/1本まで/);
  });

  it("置き換え先として弁や電磁弁を勧めない", () => {
    const av: SolveInput = { faucet, lines: [{ kind: "auto_valve" }], simultaneous: false };
    const r = lint(chain("fc_w26_g34", "ad_g34_quick", "ad_quick_g34"), av, catalog);
    const msgs = r.findings.filter((f) => f.code === "replaceable_sequence").map((f) => f.message).join("\n");
    expect(msgs).not.toMatch(/電磁弁|ストップ|切替/);
  });

  it("重なった置き換え指摘は1件にまとめる", () => {
    const r = lint(chain("fc_w26_g34", "ad_g34_quick", "ad_quick_g34", "ad_g34_quick"), hoseOnly, catalog);
    expect(r.findings.filter((f) => f.code === "replaceable_sequence")).toHaveLength(1);
  });

  /** 部品の ID を並べた木から構成を作る（[部品, 出口ごとの子]） */
  type T = string | [string, ...T[]];
  const build = (root: T): Pick<Proposal, "parts" | "connections"> => {
    const parts: Part[] = [];
    const connections: Proposal["connections"] = [];
    const walk = (t: T, from: { part: string; port: string }) => {
      if (typeof t === "string") return void connections.push({ from, to: { part: t, port: "inlet" } });
      const c = catalog.parts.find((x) => x.id === t[0])!;
      const id = `p${parts.length + 1}`;
      parts.push({ id, partRef: c.id, category: c.category, ports: c.ports });
      connections.push({ from, to: { part: id, port: c.ports.find((x) => x.direction === "inlet")!.id } });
      c.ports.filter((x) => x.direction === "outlet").forEach((o, i) => walk(t[i + 1]!, { part: id, port: o.id }));
    };
    walk(root, { part: "faucet", port: "outlet" });
    return { parts, connections };
  };

  it("常に水圧がかかる区間のワンタッチ・差し込みは、ねじでつなぐよう指摘する", () => {
    // 自動弁までをワンタッチでつないだ構成（2026-12-10 の決定より前の、ソルバーの1番目の案）
    const r = lint(build(["fc_w26_quick", ["dv_quick", "line:0", "line:1"]]), two(false), catalog);
    const found = r.findings.filter((f) => f.code === "push_fit_under_pressure");
    expect(found.length).toBeGreaterThan(0);
    expect(found[0]!.message).toMatch(/ねじでつないで/);
  });

  it("自動弁があってチーズで分けたら、ホース側の枝も手で開け閉めする弁までは常に水圧がかかる区間として見る", () => {
    const g12: SolveInput = { ...two(true), faucet: { standard: "G", gender: "male", nominalSize: "1/2" } };
    // チーズの先のホース側に、すぐワンタッチ
    const direct = lint(build(["tee_g12", ["g_rd_g12f_g34m", "line:0"], ["ad_g12_quick", "line:1"]]), g12, catalog);
    expect(direct.findings.map((f) => f.code)).toContain("push_fit_under_pressure");
    // ボールバルブを通ってから差し込み：弁より先は、開けたときだけ水圧がかかる
    const valved = lint(build(["tee_g12", ["g_rd_g12f_g34m", "line:0"], ["ad_g12_r12", ["sv_rc12", ["g_hb_r12m_barb15m", "line:1"]]]]), g12, catalog);
    expect(valved.findings.map((f) => f.code)).not.toContain("push_fit_under_pressure");
    expect(valved.findings.map((f) => f.code)).not.toContain("barb_band_under_pressure");
  });
});

describe("solve のいろいろな入力", () => {
  it("自動弁だけなら、常に水圧がかかるので、ワンタッチではなくねじの蛇口継手を出す", () => {
    const av: SolveInput = { faucet, lines: [{ kind: "auto_valve" }], simultaneous: false };
    expect(refs(solve(av, catalog).proposals[0]!)).toEqual(["fc_w26_g34"]);
  });

  it("散水ホースだけなら、常には水圧がかからないので、ワンタッチの蛇口ニップルを出す", () => {
    expect(refs(solve(hoseOnly, catalog).proposals[0]!)).toEqual(["fc_w26_quick"]);
  });

  it("どの案も、常に水圧がかかる区間をワンタッチ・差し込みでつながない", () => {
    const faucets = [faucet, { standard: "G", gender: "male", nominalSize: "1/2" } as const, { standard: "G", gender: "male", nominalSize: "3/4" } as const];
    const lineSets: SolveInput["lines"][] = [
      [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }],
      [{ kind: "solenoid_rc14" }, { kind: "sprinkler_hose" }, { kind: "sprinkler_hose" }],
      [{ kind: "auto_valve" }, { kind: "solenoid_rc14" }],
    ];
    for (const f of faucets) {
      for (const lines of lineSets) {
        for (const simultaneous of [false, true]) {
          const input: SolveInput = { faucet: f, lines, simultaneous };
          for (const p of solve(input, catalog).proposals) {
            expect(p.findings.map((x) => x.code)).not.toContain("push_fit_under_pressure");
          }
        }
      }
    }
  });

  it("チーズで分けたホース側は、手で開け閉めする弁を通してからワンタッチ・差し込みにつなぐ（弁の前の並びが探索の枠を埋めても取り逃さない）", () => {
    const input: SolveInput = { faucet: { standard: "G", gender: "male", nominalSize: "3/4" }, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }], simultaneous: true };
    const best = solve(input, catalog).proposals[0]!;
    expect(refs(best)).toContain("tee_g34");
    expect(best.parts.some((x) => x.category === "shutoff_valve")).toBe(true);
    expect(codes(best)).not.toContain("restriction_before_branch");
  });

  const plain = { standard: "faucet_plain", gender: "male", nominalSize: "14-18" } as const;

  it("先にねじが無い蛇口は、散水ホースだけなら蛇口ニップルで組める", () => {
    expect(refs(solve({ faucet: plain, lines: [{ kind: "sprinkler_hose" }], simultaneous: false }, catalog).proposals[0]!)).toEqual(["fc_plain_quick"]);
    const two = solve({ faucet: plain, lines: [{ kind: "sprinkler_hose" }, { kind: "sprinkler_hose" }], simultaneous: true }, catalog).proposals[0]!;
    expect(refs(two)).toContain("fc_plain_quick");
  });

  it("先にねじが無い蛇口に、水を出し止めする器具はつなげない（理由を返す）", () => {
    const input: SolveInput = { faucet: plain, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }], simultaneous: false };
    expect(() => solve(input, catalog)).toThrow(/蛇口の先にねじが無く/);
  });

  it("同時に使うなら、チーズで分けたホース側に G ねじのボールバルブを入れて、その先をワンタッチにする", () => {
    const input: SolveInput = { faucet: { standard: "G", gender: "male", nominalSize: "1/2" }, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }], simultaneous: true };
    const best = solve(input, catalog).proposals[0]!;
    expect(refs(best)).toEqual(expect.arrayContaining(["tee_g12", "sv_g12"]));
    expect(codes(best)).not.toContain("push_fit_under_pressure");
  });

  it("水を出し止めする器具の受け口がワンタッチだけなら、組めない理由を返す", () => {
    const input: SolveInput = {
      faucet,
      lines: [{ name: "散水タイマー", inlet: { standard: "hose_quick", gender: "female", nominalSize: "std" }, stopsFlow: true }],
      simultaneous: false,
    };
    expect(() => solve(input, catalog)).toThrow(/ねじだけでつなぐ構成が見つかりませんでした.*散水タイマー」の受け口がワンタッチ/);
  });

  it("同じ種類のラインを2本でも解ける", () => {
    for (const simultaneous of [true, false]) {
      const input: SolveInput = { faucet, lines: [{ kind: "sprinkler_hose" }, { kind: "sprinkler_hose" }], simultaneous };
      expect(solve(input, catalog).proposals.length).toBeGreaterThan(0);
    }
  });

  it("出した構成はすべて、構造の検査を通る", () => {
    for (const input of [two(false), two(true), hoseOnly]) {
      for (const p of solve(input, catalog).proposals) expect(() => lint(p, input, catalog)).not.toThrow();
    }
  });
});
