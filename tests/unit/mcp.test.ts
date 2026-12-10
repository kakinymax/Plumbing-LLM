// MCP の公式クライアントでツールを呼び、Claude から呼ばれたときと同じ形で確かめる。

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { loadCatalog } from "../../src/catalog/node.js";
import { createServer } from "../../src/mcp/server.js";

const faucet = { standard: "W26", gender: "male", nominalSize: "W26" };
let client: Client;

beforeAll(async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(loadCatalog()).connect(a);
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(b);
});

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = r.content[0]!.text;
  return { isError: r.isError ?? false, text, json: () => JSON.parse(text) };
};

describe("MCP サーバー", () => {
  it("ツールは4つ", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["explain_part", "lint", "list_requirements", "solve"]);
  });

  it("list_requirements は聞くことを返す", async () => {
    const r = (await call("list_requirements")).json();
    expect(r.questions.map((q: { field: string }) => q.field)).toEqual(["faucet", "lines", "lines[].inlet", "lines[].stopsFlow", "simultaneous"]);
  });

  it("list_requirements の選択肢は、蛇口とつなぐ先の一覧データから作る", async () => {
    const r = (await call("list_requirements")).json();
    const faucetQ = r.questions.find((q: { field: string }) => q.field === "faucet");
    expect(faucetQ.options).toHaveLength(4);
    for (const o of faucetQ.options) expect(o.identify).toBeTruthy();
    const linesQ = r.questions.find((q: { field: string }) => q.field === "lines");
    expect(linesQ.options.map((o: { value: { kind: string } }) => o.value.kind)).toEqual(
      expect.arrayContaining(["auto_valve", "solenoid_rc14", "sprinkler_hose"]),
    );
  });

  it("solve は元の相談（同時に使わない）に切替弁の構成を返す", async () => {
    const r = (await call("solve", { faucet, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }], simultaneous: false })).json();
    // 自動弁までは常に水圧がかかるので、ねじの切替コックで分け、ワンタッチはホース側だけに使う
    expect(r.proposals[0].parts.map((p: { partRef: string }) => p.partRef)).toEqual(["dv_w26_g12", "fc_w26_quick", "g_rd_g12f_g34m"]);
    expect(r.disclaimer).toMatch(/漏れ確認/);
  });

  it("solve は部品と接続の数、使い方の注意を添える（LLM が数え直したり注意を足したりしないように）", async () => {
    const r = (await call("solve", { faucet, lines: [{ kind: "auto_valve" }, { kind: "sprinkler_hose" }], simultaneous: false })).json();
    const best = r.proposals[0];
    expect(best.counts).toEqual({ parts: 3, connections: 5 });
    expect(best.usage.join("\n")).toMatch(/蛇口を開けたまま/);
    expect(best.usage.join("\n")).toMatch(/切替弁を自動弁の側/);
    expect(best.pressure.join("\n")).toMatch(/メーカーの仕様で耐圧を確かめて/);
    expect(best.pressure.join("\n")).toMatch(/常に水圧がかかる区間/);
  });

  it("案内文で、蛇口がわからないときは全種類を計算し、道具にない注意を足さないよう伝える", () => {
    const text = client.getInstructions() ?? "";
    expect(text).toMatch(/選択肢すべてについて solve/);
    expect(text).toMatch(/counts/);
    expect(text).toMatch(/usage/);
    expect(text).toMatch(/耐圧の値を推測で書かない/);
  });

  it("solve は対応していない入力をエラーで返す", async () => {
    const r = await call("solve", { faucet, lines: [{ kind: "auto_valve" }, ...Array(3).fill({ kind: "sprinkler_hose" })], simultaneous: true });
    expect(r.isError).toBe(true);
  });

  it("lint は利用者の構成の無駄を指摘する", async () => {
    const r = (
      await call("lint", {
        faucet,
        lines: [{ kind: "sprinkler_hose" }],
        simultaneous: false,
        parts: [
          { id: "a", partRef: "fc_w26_quick" },
          { id: "b", partRef: "hc_quick_swivel" },
        ],
        connections: [
          { from: { part: "faucet", port: "outlet" }, to: { part: "a", port: "in" } },
          { from: { part: "a", port: "out" }, to: { part: "b", port: "in" } },
          { from: { part: "b", port: "out" }, to: { part: "line:0", port: "inlet" } },
        ],
      })
    ).json();
    expect(r.findings.map((f: { code: string }) => f.code)).toContain("removable_part");
    expect(r.counts).toEqual({ parts: 2, connections: 3 });
  });

  it("lint は知らない部品をエラーで返す", async () => {
    const r = await call("lint", {
      faucet,
      lines: [{ kind: "sprinkler_hose" }],
      simultaneous: false,
      parts: [{ id: "a", partRef: "no_such_part" }],
      connections: [{ from: { part: "faucet", port: "outlet" }, to: { part: "a", port: "in" } }],
    });
    expect(r.isError).toBe(true);
  });

  it("solve は、自動で用意した型（市販品は未確認）に印を付ける", async () => {
    // 裏付けのデータが増えても変わらないよう、自動で用意した型の裏付けを外した一覧のサーバーで確かめる
    const catalog = loadCatalog();
    const bare = { ...catalog, parts: catalog.parts.map((p) => (p.origin === "generated" ? { ...p, evidence: [] } : p)) };
    const [sa, sb] = InMemoryTransport.createLinkedPair();
    await createServer(bare).connect(sa);
    const bareClient = new Client({ name: "test-bare", version: "0.0.0" });
    await bareClient.connect(sb);
    const res = (await bareClient.callTool({
      name: "solve",
      arguments: {
        faucet,
        lines: [{ kind: "auto_valve", inlet: { standard: "Rc", gender: "female", nominalSize: "1/4" } }, { kind: "sprinkler_hose" }],
        simultaneous: false,
      },
    })) as { content: { text: string }[] };
    const r = JSON.parse(res.content[0]!.text);
    const flagged = r.proposals[0].parts.filter((p: { unconfirmed?: boolean }) => p.unconfirmed);
    expect(flagged.length).toBeGreaterThan(0);
    expect(flagged.every((p: { partRef: string }) => p.partRef.startsWith("g_"))).toBe(true);
    expect(r.proposals[0].allConfirmed).toBe(false);
  });

  it("solve は、一覧にない器具を、器具に書いてあるねじの表記のまま受け付ける", async () => {
    const r = (
      await call("solve", {
        faucet: "G1/2",
        lines: [{ name: "タイマー付き電磁弁", inlet: "PT1/4 めねじ", stopsFlow: true }, { kind: "sprinkler_hose" }],
        simultaneous: false,
      })
    ).json();
    expect(r.proposals.length).toBeGreaterThan(0);
    expect(r.proposals[0].usage.some((u: string) => /開けたまま/.test(u))).toBe(true);
  });

  it("solve は、おす・めすが決まらない表記なら、確かめるよう返す", async () => {
    const r = await call("solve", { faucet: "G1/2", lines: [{ name: "電磁弁", inlet: "PT1/4" }], simultaneous: false });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/おねじ.*めねじ/);
  });

  it("explain_part は、市販品の裏付けを出典つきで返す", async () => {
    const r = (await call("explain_part", { partRef: "fc_w26_quick" })).json();
    expect(r.evidence[0].maker).toBe("タカギ");
    expect(r.evidence[0].url).toMatch(/^https:/);
    expect(r.unconfirmed).toBeUndefined();
  });

  it("案内文で、未確認の部品は無理に商品を当てはめず、メーカーの用途の注意も確かめるよう伝える", () => {
    const text = client.getInstructions() ?? "";
    expect(text).toMatch(/unconfirmed/);
    expect(text).toMatch(/似た商品を無理に当てはめず/);
    expect(text).toMatch(/用途や使用上の注意/);
  });

  it("explain_part の一覧は、一覧に載せた部品だけを返し、自動で用意した型は数だけ伝える", async () => {
    const r = (await call("explain_part", {})).json();
    expect(r.parts.every((p: { id: string }) => !p.id.startsWith("g_"))).toBe(true);
    expect(r.generated).toMatch(/自動で用意した変換ジョイントの型が \d+ 種類/);
  });

  it("explain_part は、規格で耐圧が決まらない部品にそう明示する", async () => {
    const r = (await call("explain_part", { partRef: "dv_quick" })).json();
    expect(r.name).toMatch(/切替/);
    expect(r.pressure).toMatch(/規格で耐圧が決まらない/);
  });

  it("lint はつながらない構成をエラーで返す", async () => {
    const r = await call("lint", {
      faucet,
      lines: [{ kind: "sprinkler_hose" }],
      simultaneous: false,
      parts: [{ id: "a", partRef: "fc_w26_g12" }],
      connections: [
        { from: { part: "faucet", port: "outlet" }, to: { part: "a", port: "in" } },
        { from: { part: "a", port: "out" }, to: { part: "line:0", port: "inlet" } },
      ],
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/ねじが合いません/);
  });
});
