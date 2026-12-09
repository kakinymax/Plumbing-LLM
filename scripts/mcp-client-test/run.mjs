// Gemini（Antigravity CLI）に公開中の MCP サーバーを使わせて、相談の会話 T1〜T6 を流す。
// 合否は人が docs/mcp-client-test.md の正解表と見比べて決める（この道具は結果を集めるだけ）。
//
// 使い方：node scripts/mcp-client-test/run.mjs [T1 T2 ...]
//   接続先を変えるとき：MCP_URL=http://localhost:8787/mcp node scripts/mcp-client-test/run.mjs
//
// 前提：Antigravity CLI（agy）に個人の Google アカウントでログイン済みで、
// AI クレジットの超過利用が切ってあること（CLI の /config の「Use AI Credits」と、アプリの 設定 > Models）。
// CLI の設定ファイルでは false が初期値で、false は書き残されない（true のときだけ "useG1Credits": true が入る）。
// 従量課金を避けるため、超過利用が有効なら走らせずに止める。

import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const agy = process.env.AGY ?? join(homedir(), ".local/bin/agy");
const url = process.env.MCP_URL ?? "https://plumbing-llm.kakinymax.workers.dev/mcp";
const only = process.argv.slice(2);

const settingsPath = join(homedir(), ".gemini/antigravity-cli/settings.json");
const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) : {};
if (settings.useG1Credits === true) {
  console.error(`止めました：${settingsPath} で AI クレジットの超過利用が有効です（"useG1Credits": true）。/config で切ってから走らせてください。`);
  process.exit(1);
}

// アプリの設定から超過利用を引き継いだときは、CLI のログに残る。走らせたあとに確かめて、見つけたら止める
const logDir = join(homedir(), ".gemini/antigravity-cli/log");
const started = Date.now();
const inheritedCredits = () =>
  existsSync(logDir) &&
  readdirSync(logDir)
    .map((f) => join(logDir, f))
    .filter((f) => statSync(f).mtimeMs >= started)
    .some((f) => readFileSync(f, "utf8").includes("useG1Credits=true"));

// リポジトリの外の空のフォルダで動かす。Gemini にソースコードを読ませず、利用者と同じ条件にするため。
const work = mkdtempSync(join(tmpdir(), "plumbing-mcp-test-"));
mkdirSync(join(work, ".agents"));
writeFileSync(join(work, ".agents/mcp_config.json"), JSON.stringify({ mcpServers: { plumbing: { serverUrl: url } } }, null, 2));
const out = join(work, "results");
mkdirSync(out);

const prompts = readFileSync(join(here, "prompts.tsv"), "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => {
    const [id, ...rest] = l.split("\t");
    return { id, prompt: rest.join("\t") };
  })
  .filter((p) => only.length === 0 || only.includes(p.id));

const report = [`# MCP 試験の結果（${new Date().toISOString()}、接続先 ${url}）`, ""];
for (const { id, prompt } of prompts) {
  console.log(`== ${id}`);
  const r = spawnSync(
    agy,
    [
      "-p", prompt,
      "--output-format", "stream-json",
      "--sandbox",
      "--print-timeout", "300s",
      // 道具は plumbing の MCP だけを許す。ほかの操作は確認できずに断られる
      "--settings", JSON.stringify({ permissions: { allow: ["mcp(plumbing/*)"] } }),
    ],
    { cwd: work, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  writeFileSync(join(out, `${id}.jsonl`), r.stdout ?? "");
  writeFileSync(join(out, `${id}.err`), r.stderr ?? "");

  const calls = [];
  let answer = "";
  for (const line of (r.stdout ?? "").split("\n")) {
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    const s = o.step_update;
    if (s?.state === "DONE" && s.step_type === "tool") {
      const p = s.tool_info?.parameters ?? {};
      if (s.tool_name === "call_mcp_tool") calls.push(`${p.ToolName} ${JSON.stringify(p.Arguments ?? {})}`);
      else if (s.tool_name !== "read_file") calls.push(`${s.tool_name} ${JSON.stringify(p)}`);
    }
    if (o.result?.response) answer = o.result.response;
  }
  report.push(`## ${id}`, "", `> ${prompt}`, "", "道具の呼び出し：", "", ...calls.map((c) => `- \`${c}\``), "", "回答：", "", answer || `（回答なし。${out}/${id}.err を見る）`, "");
  console.log(`   exit=${r.status} 道具=${calls.length}件`);
  if (inheritedCredits()) {
    console.error("止めました：CLI が AI クレジットの超過利用を有効にしています（ログに useG1Credits=true）。アプリの 設定 > Models で切ってください。");
    process.exit(1);
  }
}
const reportPath = join(out, "report.md");
writeFileSync(reportPath, report.join("\n"));
console.log(`\n結果：${reportPath}`);
