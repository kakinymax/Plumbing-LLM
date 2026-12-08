// Cloudflare Workers の入口。/mcp でリモート MCP サーバーを公開する。
// 状態を持たない（リクエストごとにサーバーを作る）ので、Durable Objects などの有料になりうる機能は使わない。

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { parseCatalog } from "./catalog/parse.js";
import { createServer } from "./mcp/server.js";
import lines from "../data/lines.yaml";
import parts from "../data/parts.yaml";
import threads from "../data/threads.yaml";

// 起動時に一度だけ読む（リクエストごとの CPU 時間に含めない）
const catalog = parseCatalog({ threads, parts, lines });

const INFO = [
  "Plumbing LLM — 蛇口まわりの部品構成を、無駄を指摘しながら提案する MCP サーバー",
  "MCP の接続先: /mcp",
  "提案は参考情報です。施工と、取り付け後の漏れ確認は利用者の責任で行ってください。",
].join("\n");

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      // sessionIdGenerator を渡さない＝状態を持たないモード
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await createServer(catalog).connect(transport);
      return transport.handleRequest(request);
    }
    if (url.pathname === "/") return new Response(INFO, { headers: { "content-type": "text/plain; charset=utf-8" } });
    return new Response("Not Found", { status: 404 });
  },
};
