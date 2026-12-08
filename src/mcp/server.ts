// MCP サーバー：ツール4つを公開する。構成を決めるのはソルバーで、LLM は聞き取りと説明だけ。
// fs を使わないので Workers からも Node からも使える。

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Catalog, CatalogPart } from "../catalog/schema.js";
import { InvalidConfigError, lint } from "../lint.js";
import { Connection, type Part, type Proposal, SolveInput } from "../schema.js";
import { solve, UnsupportedInputError } from "../solver.js";

const DISCLAIMER =
  "提案は参考情報です。施工と、取り付け後の漏れ確認は利用者の責任で行ってください。対象は蛇口の吐水口より下流だけです。";

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

const describePart = (c: CatalogPart) => ({
  id: c.id,
  name: c.name,
  category: c.category,
  ports: c.ports.map((p) => ({ id: p.id, direction: p.direction, ...p.thread })),
  pressure: c.pressure ?? "耐圧未確認（出典のある耐圧値がない）",
  traits: c.traits,
  ...(c.note ? { note: c.note } : {}),
});

/** 構成を、LLM が説明しやすい形（部品名つき）にする */
function present(p: Proposal, catalog: Catalog) {
  const ref = new Map(catalog.parts.map((c) => [c.id, c]));
  return {
    score: p.score,
    parts: p.parts.map((x) => ({ id: x.id, partRef: x.partRef, name: ref.get(x.partRef)?.name ?? x.partRef })),
    connections: p.connections.map((c) => `${c.from.part}.${c.from.port} → ${c.to.part}.${c.to.port}`),
    findings: p.findings,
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
        "結果は findings（無駄や弱点の指摘）も含めて説明し、最後に免責を伝えてください。",
        "部品は抽象部品です。具体的な品番を探すのは利用者の依頼があるときだけにしてください。",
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
            options: [
              { label: "先端にねじが切ってある横水栓・細め（G1/2、ねじの外径 約21mm）", value: { standard: "G", gender: "male", nominalSize: "1/2" } },
              { label: "先端にねじが切ってある横水栓・太め（G3/4、ねじの外径 約26mm）", value: { standard: "G", gender: "male", nominalSize: "3/4" } },
              { label: "首が回る蛇口の、パイプを外した根元（W26 山20）", value: { standard: "W26", gender: "male", nominalSize: "W26" } },
            ],
            note: "利用者がわからないときは、ねじの山の外側の太さ（直径）を測ってもらう。蛇口より上流（給水装置）は対象外。",
          },
          {
            field: "lines",
            ask: "蛇口の先に何をつなぎますか？（1つか2つ）",
            options: catalog.lines.map((l) => ({ label: l.name, value: { kind: l.kind } })),
            note: "自動弁は手持ちのものをつなぐ前提で、自動弁そのものは構成に含めません。",
          },
          {
            field: "lines[].inlet",
            ask: "自動弁の入口のねじはどれですか？（自動弁をつなぐときだけ。わからなければ省略）",
            options: [
              { label: "散水用のタイマー弁（ワンタッチか G3/4 めねじ）", value: null },
              { label: "Rc1/4 めねじ（工業用の電磁弁に多い）", value: { standard: "Rc", gender: "female", nominalSize: "1/4" } },
            ],
            note: "省略すると散水用のタイマー弁として計算します。指定するときは lines の自動弁の要素に inlet として入れます。工業用の電磁弁は、水に使える型か、家の水道の圧力で開く型かを利用者に確かめてもらってください。",
          },
          {
            field: "simultaneous",
            ask: "2つを同時に使いますか？（つなぐものが1つなら不要）",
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
        return json({ proposals: result.proposals.map((p) => present(p, catalog)), disclaimer: DISCLAIMER });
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
        return json({ score: r.score, findings: r.findings, disclaimer: DISCLAIMER });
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
      description: "抽象部品 ID から、名前・接続口のねじ・耐圧（出典つき）・弱点になりうる性質を返す。ID を省くと全部品の一覧を返す。",
      inputSchema: { partRef: z.string().optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ partRef }) => {
      if (partRef === undefined) return json(catalog.parts.map((c) => ({ id: c.id, name: c.name, category: c.category })));
      const c = catalog.parts.find((x) => x.id === partRef);
      return c ? json(describePart(c)) : fail(`知らない部品です: ${partRef}`);
    },
  );

  return server;
}
