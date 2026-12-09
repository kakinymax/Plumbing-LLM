// Web 画面の入口。計算はすべてブラウザの中で行う（サーバーは使わない）。
// 蛇口とつなぐ先の選択肢は、部品データ（data/faucets.yaml・devices.yaml）から作る。

import data from "virtual:catalog"; // ビルド時に検査済みの部品データ（scripts/build-web.mjs）
import type { Catalog } from "../catalog/schema.js";
import type { SolveInput } from "../schema.js";
import { solveValidated as solve } from "../solve-core.js";
import { deviceOptionsHtml, esc, faucetOptionsHtml, resultHtml, scoreLabel } from "./view.js";

/** 最初に選んでおくもの（元の相談） */
const DEFAULT_FAUCET = "swivel_w26";
const DEFAULT_DEVICES = ["auto_valve", "sprinkler_hose"];
/** 今の計算が扱えるつなぐ先の数 */
const MAX_LINES = 3;
const catalog: Catalog = data;

const form = document.querySelector<HTMLFormElement>("#conditions")!;
const result = document.querySelector<HTMLElement>("#result")!;
const simField = document.querySelector<HTMLFieldSetElement>("#simultaneous")!;
const status = document.querySelector<HTMLElement>("#status")!;
document.querySelector<HTMLElement>("#faucet-options")!.innerHTML = faucetOptionsHtml(catalog, DEFAULT_FAUCET);
document.querySelector<HTMLElement>("#device-options")!.innerHTML = deviceOptionsHtml(catalog, DEFAULT_DEVICES);

function readInput(): SolveInput | string {
  const fd = new FormData(form);
  const kinds = fd.getAll("line").map(String);
  if (kinds.length === 0) return "つなぐものを1つ以上選んでください。";
  if (kinds.length > MAX_LINES) return `つなぐものは${MAX_LINES}つまで選べます。`;
  const faucet = catalog.faucets.find((f) => f.id === fd.get("faucet")) ?? catalog.faucets[0]!;
  return {
    faucet: faucet.outlet,
    lines: kinds.map((kind) => ({ kind })),
    simultaneous: fd.get("simultaneous") === "yes",
  };
}

function update() {
  const input = readInput();
  const two = typeof input !== "string" && input.lines.length > 1;
  simField.disabled = !two;
  simField.classList.toggle("muted", !two);
  if (typeof input === "string") {
    result.innerHTML = `<p class="empty">${esc(input)}</p>`;
    status.textContent = input;
    return;
  }
  try {
    const { proposals } = solve(input, catalog);
    result.innerHTML = resultHtml(proposals, catalog, input);
    status.textContent = proposals[0] ? `おすすめの構成を更新しました（${scoreLabel(proposals[0])}）` : "";
  } catch (e) {
    result.innerHTML = `<p class="empty">${esc(e instanceof Error ? e.message : String(e))}</p>`;
  }
}

form.addEventListener("change", update);
form.addEventListener("submit", (e) => e.preventDefault());
update();
