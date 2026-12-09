// MCP サーバー：ツール4つを公開する。構成を決めるのはソルバーで、LLM は聞き取りと説明だけ。
// fs を使わないので Workers からも Node からも使える。

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Catalog, CatalogPart } from "../catalog/schema.js";
import { InvalidConfigError, lint } from "../lint.js";
import { Connection, type Part, type Proposal, SolveInput } from "../schema.js";
import { solve, UnsupportedInputError } from "../solver.js";
import { pressureNotes } from "../pressure.js";
import { usageNotes } from "../usage.js";
import { isConfirmed } from "../catalog/confirmed.js";

const UNCONFIRMED = "市販品は未確認（ねじの規格の組み合わせから自動で用意した形）";

const DISCLAIMER =
  "提案は参考情報です。施工と、取り付け後の漏れ確認は利用者の責任で行ってください。対象は蛇口の吐水口より下流だけです。";

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

const describePart = (c: CatalogPart) => ({
  id: c.id,
  name: c.name,
  category: c.category,
  ports: c.ports.map((p) => ({ id: p.id, direction: p.direction, ...p.thread })),
  pressure: c.pressure ?? "規格で耐圧が決まらない部品です。商品を選ぶときに、メーカーの仕様で耐圧を確かめてください",
  ...(isConfirmed(c) ? {} : { unconfirmed: UNCONFIRMED }),
  ...(c.evidence.length > 0
    ? { evidence: c.evidence.map((e) => ({ maker: e.maker, product: e.product, url: e.url, quote: e.quote, checked: e.checked })) }
    : {}),
  traits: c.traits,
  ...(c.note ? { note: c.note } : {}),
});

/** 構成を、LLM が説明しやすい形（部品名つき・数え済み）にする */
function present(p: Proposal, catalog: Catalog, input: Pick<SolveInput, "lines">) {
  const ref = new Map(catalog.parts.map((c) => [c.id, c]));
  return {
    score: p.score,
    penalty: p.penalty,
    counts: { parts: p.parts.length, connections: p.connections.length },
    parts: p.parts.map((x) => ({
      id: x.id,
      partRef: x.partRef,
      name: ref.get(x.partRef)?.name ?? x.partRef,
      ...(() => {
        const c = ref.get(x.partRef);
        return c && !isConfirmed(c) ? { unconfirmed: true } : {};
      })(),
    })),
    allConfirmed: p.parts.every((x) => {
      const c = ref.get(x.partRef);
      return c === undefined || isConfirmed(c);
    }),
    connections: p.connections.map((c) => `${c.from.part}.${c.from.port} → ${c.to.part}.${c.to.port}`),
    findings: p.findings,
    usage: usageNotes(p, input, catalog),
    pressure: pressureNotes(p, catalog),
  };
}

export function createServer(catalog: Catalog): McpServer {
  const server = new McpServer(
    { name: "plumbing-llm", version: "0.1.0" },
    {
      instructions: [
        "屋外の蛇口まわりの分岐・自動弁の部品構成を提案する道具です。",
        "構成は必ず solve で計算し、自分で部品の組み合わせを考えないでください。",
        "まず list_requirements で聞くことを確かめ、利用者に平易な言葉で聞き取ってから solve を呼びます。",
        "蛇口の形が利用者にわからないときは、list_requirements の蛇口の選択肢すべてについて solve を呼び、並べて示してください。見分け方も伝えます。",
        "結果は findings（無駄や弱点の指摘）も含めて説明し、最後に免責を伝えてください。",
        "部品や接続の数は数え直さず、結果の counts をそのまま使ってください。",
        "score は 100 − penalty（減点の合計）で、0 点が下限です。0 点の案どうしは penalty の少ない方が良い案です。",
        "使い方の注意は、結果の usage にあるものだけを伝えてください。蛇口を閉める・弁を閉じるなど、道具にない使い方の助言を自分で付け足さないでください。",
        "部品は抽象部品です。具体的な品番を探すのは利用者の依頼があるときだけにしてください。",
        "部品のうち unconfirmed: true のものは、ねじの規格の組み合わせから道具が自動で用意した形で、同じ形の商品が売られているかは確かめていません。品番を探して見つからなければ、似た商品を無理に当てはめず、そう伝えて次の案を探してください。どの案にも未確認の部品が入るときは、最後に、確認済みの部品だけで組んだ案（allConfirmed: true）を1つ足してあります。ねじの規格が部品と合うことをメーカーのページで確かめられない商品は勧めないでください。",
        "ワンタッチの部品（ニップルとコネクター）の品番を探すときは、できるだけ同じメーカーのシリーズでそろえてください。メーカーは自社の部品どうしの組み合わせで適合を示しています。",
        "品番を探したら、メーカーが書いている用途や使用上の注意（屋外散水用、食器洗い機には使わない、など）も確かめて伝えてください。",
        "耐圧は商品ごとに違うので、道具は値を決めません。結果の pressure にある確かめ方を伝えてください。品番を探すときは、見つけた商品の耐圧をメーカーの仕様で確かめ、規格の名前が示された部品はその規格の品かを確かめてください。耐圧の値を推測で書かないでください。",
      ].join("\n"),
    },
  );

  server.registerTool(
    "list_requirements",
    {
      title: "聞き取る前提の一覧",
      description: "solve を呼ぶ前に、利用者から聞き取る前提と選択肢を返す。",
      annotations: { readOnlyHint: true },
    },
    async () =>
      json({
        questions: [
          {
            field: "faucet",
            ask: "蛇口の先端の形はどれですか？",
            options: catalog.faucets.map((f) => ({ label: f.name, identify: f.identify, value: f.outlet })),
            note: "options の identify が見分け方。わからなければ、すべての選択肢で solve を呼んで並べて示す。蛇口より上流（給水装置）は対象外。",
          },
          {
            field: "lines",
            ask: "蛇口の先に何をつなぎますか？（1〜3つ。同じものを2つでもよい）",
            options: catalog.devices.map((d) => ({ label: d.name, value: { kind: d.id }, ...(d.note ? { note: d.note } : {}) })),
            note: "器具は手持ちのものをつなぐ前提で、器具そのものは構成に含めません。",
          },
          {
            field: "lines[].inlet",
            ask: "器具の入口のねじが、一覧の器具と違いますか？（わかるときだけ。ふつうは省略）",
            options: [],
            note: "省略すると、一覧の器具の受け口として計算します。指定するときは lines の要素に inlet として、ねじ（standard・gender・nominalSize）を入れます。",
          },
          {
            field: "simultaneous",
            ask: "つないだものを同時に使いますか？（つなぐものが1つなら不要）",
            options: [
              { label: "同時に使う", value: true },
              { label: "同時には使わない", value: false },
            ],
          },
        ],
        disclaimer: DISCLAIMER,
      }),
  );

  server.registerTool(
    "solve",
    {
      title: "部品構成を計算する",
      description: "前提から部品構成を計算し、良い順に最大5件返す。各案に無駄・弱点の指摘（findings）と点数が付く。",
      inputSchema: SolveInput.shape,
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      try {
        const result = solve(input, catalog);
        return json({ proposals: result.proposals.map((p) => present(p, catalog, input)), disclaimer: DISCLAIMER });
      } catch (e) {
        if (e instanceof UnsupportedInputError) return fail(e.message);
        throw e;
      }
    },
  );

  server.registerTool(
    "lint",
    {
      title: "構成の無駄を検査する",
      description:
        "利用者が考えた構成（部品と接続）の無駄・弱点を指摘し、点数を付ける。部品は explain_part で確かめられる抽象部品 ID（partRef）で指定する。蛇口は part: \"faucet\", port: \"outlet\"、ラインの末端は part: \"line:<番号>\", port: \"inlet\"。",
      inputSchema: {
        ...SolveInput.shape,
        parts: z.array(z.object({ id: z.string().min(1).max(40), partRef: z.string().min(1).max(60) })).min(1).max(30),
        connections: z.array(Connection).min(1).max(40),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ faucet, lines, simultaneous, parts, connections }) => {
      const ref = new Map(catalog.parts.map((c) => [c.id, c]));
      const unknown = parts.filter((p) => !ref.has(p.partRef)).map((p) => p.partRef);
      if (unknown.length > 0) return fail(`知らない部品です: ${unknown.join(", ")}`);
      const full: Part[] = parts.map((p) => {
        const c = ref.get(p.partRef)!;
        return { id: p.id, partRef: c.id, category: c.category, ports: c.ports };
      });
      try {
        const r = lint({ parts: full, connections }, { faucet, lines, simultaneous }, catalog);
        return json({
          score: r.score,
          penalty: r.penalty,
          counts: { parts: full.length, connections: connections.length },
          findings: r.findings,
          pressure: pressureNotes({ parts: full, pressureChecks: r.pressureChecks }, catalog),
          disclaimer: DISCLAIMER,
        });
      } catch (e) {
        if (e instanceof InvalidConfigError) return fail(e.message);
        throw e;
      }
    },
  );

  server.registerTool(
    "explain_part",
    {
      title: "部品の説明",
      description: "抽象部品 ID から、名前・接続口のねじ・耐圧（規格で決まる部品だけ。規格の番号と出典つき）・弱点になりうる性質・市販品の確認の有無を返す。ID を省くと、一覧に載せた部品の一覧を返す。",
      inputSchema: { partRef: z.string().optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ partRef }) => {
      if (partRef === undefined) {
        // 自動で用意した型は数が多いので、一覧には一覧の部品だけを載せる
        const listed = catalog.parts.filter((c) => c.origin === "listed");
        return json({
          parts: listed.map((c) => ({ id: c.id, name: c.name, category: c.category })),
          generated: `ほかに、ねじの規格の組み合わせから自動で用意した変換ジョイントの型が ${catalog.parts.length - listed.length} 種類あります（ID は g_ で始まる。${UNCONFIRMED}）`,
        });
      }
      const c = catalog.parts.find((x) => x.id === partRef);
      return c ? json(describePart(c)) : fail(`知らない部品です: ${partRef}`);
    },
  );

  return server;
}
