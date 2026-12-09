// Cloudflare Workers の入口。/mcp でリモート MCP サーバーを公開する。/ などの Web 画面は public/ の静的ファイルが先に返る。
// 状態を持たない（リクエストごとにサーバーを作る）ので、Durable Objects などの有料になりうる機能は使わない。

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { parseCatalog } from "./catalog/parse.js";
import { createServer } from "./mcp/server.js";
import devices from "../data/devices.yaml";
import evidence from "../data/evidence.yaml";
import faucets from "../data/faucets.yaml";
import parts from "../data/parts.yaml";
import threads from "../data/threads.yaml";

// 起動時に一度だけ読む（リクエストごとの CPU 時間に含めない）
const catalog = parseCatalog({ threads, parts, devices, faucets, evidence });

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      // 状態を持たないので、サーバーから送る通知の流れ（GET）や、セッションの終了（DELETE）はない。
      // GET を受けると接続が開いたままになるため、仕様どおり 405 で断る
      if (request.method !== "POST") {
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
      }
      // sessionIdGenerator を渡さない＝状態を持たないモード
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await createServer(catalog).connect(transport);
      return transport.handleRequest(request);
    }
    return new Response("Not Found", { status: 404 });
  },
};
