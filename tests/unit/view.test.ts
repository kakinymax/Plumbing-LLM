import { describe, expect, it } from "vitest";
import { loadCatalog } from "../../src/catalog/node.js";
import type { SolveInput } from "../../src/schema.js";
import { solve } from "../../src/solver.js";
import { deviceOptionsHtml, esc, faucetOptionsHtml, resultHtml, scoreRows, threadLabel, toTree } from "../../src/web/view.js";

const catalog = loadCatalog();
const faucet = { standard: "W26", gender: "male", nominalSize: "W26" } as const;
const A: SolveInput = { faucet, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }], simultaneous: false };

describe("view", () => {
  it("HTML の特殊文字を逃がす", () => {
    expect(esc(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
  });

  it("ねじを平易な言葉にする", () => {
    expect(threadLabel({ standard: "G", gender: "male", nominalSize: "1/2" })).toBe("G1/2（おすねじ）");
    expect(threadLabel({ standard: "hose_quick", gender: "female", nominalSize: "std" })).toBe("ワンタッチ（めす）");
  });

  it("構成図の木は蛇口から始まり、分岐で2つに分かれる", () => {
    const best = solve(A, catalog).proposals[0]!;
    const tree = toTree(best);
    expect(tree.id).toBe("faucet");
    // 1番目の部品が切替コック（分岐）で、2つの出口の先にそれぞれのつなぐ先がある
    type Node = ReturnType<typeof toTree>;
    const lines = (n: Node): string[] => (n.id.startsWith("line:") ? [n.id] : n.children.flatMap(lines));
    const branch = tree.children[0]!;
    expect(branch.children).toHaveLength(2);
    expect(branch.children.map((c) => lines(c)).flat().sort()).toEqual(["line:0", "line:1"]);
  });

  it("採点表の減点の合計は penalty で、点数は 100 − 合計（0 点が下限）", () => {
    for (const p of solve(A, catalog).proposals) {
      const total = scoreRows(p).reduce((a, r) => a + r.penalty, 0);
      expect(total).toBe(p.penalty);
      expect(Math.max(0, 100 - total)).toBe(p.score);
    }
  });

  it("0 点で止まった案は、減点の合計も表示する", () => {
    const g12 = { standard: "G", gender: "male", nominalSize: "1/2" } as const;
    const input: SolveInput = { faucet: g12, lines: Array(3).fill({ kind: "solenoid_rc14" }), simultaneous: false };
    // 部品データが変わっても試せるよう、0 点で止まった案を作る
    const best = { ...solve(input, catalog).proposals[0]!, score: 0, penalty: 120 };
    expect(resultHtml([best], catalog, input)).toContain("0点（減点 120）");
  });

  it("自動弁の入口を指定したら、つなぐ先に入口のねじを書く", () => {
    const input: SolveInput = {
      faucet,
      lines: [{ kind: "auto_valve", inlet: { standard: "Rc", gender: "female", nominalSize: "1/4" } }],
      simultaneous: false,
    };
    const html = resultHtml(solve(input, catalog).proposals, catalog, input);
    expect(html).toContain("入口 Rc1/4（めすねじ）");
  });

  it("前提フォームの選択肢を一覧データから作り、指定したものに印を付ける", () => {
    const f = faucetOptionsHtml(catalog, "swivel_w26");
    expect(f.match(/type="radio"/g)).toHaveLength(catalog.faucets.length);
    expect(f).toContain('value="swivel_w26" checked');
    const d = deviceOptionsHtml(catalog, ["auto_valve"]);
    expect(d.match(/type="checkbox"/g)).toHaveLength(catalog.devices.length);
    expect(d).toContain('value="auto_valve" checked');
    expect(d).not.toContain('value="sprinkler_hose" checked');
  });

  it("結果にはおすすめの構成と、ほかの案が出る", () => {
    const html = resultHtml(solve(A, catalog).proposals, catalog, A);
    expect(html).toContain("おすすめの構成");
    expect(html).toContain("切替コック");
    expect(html).toContain("ほかの案");
  });
});
