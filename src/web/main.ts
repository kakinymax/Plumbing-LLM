// Web 画面の入口。計算はすべてブラウザの中で行う（サーバーは使わない）。

import catalog from "virtual:catalog"; // ビルド時に検査済みの部品データ（scripts/build-web.mjs）
import type { LineKind, SolveInput } from "../schema.js";
import { solveValidated as solve } from "../solve-core.js";
import { esc, resultHtml } from "./view.js";
const FAUCET: SolveInput["faucet"] = { standard: "W26", gender: "male", nominalSize: "W26" };

const form = document.querySelector<HTMLFormElement>("#conditions")!;
const result = document.querySelector<HTMLElement>("#result")!;
const simField = document.querySelector<HTMLFieldSetElement>("#simultaneous")!;
const status = document.querySelector<HTMLElement>("#status")!;

function readInput(): SolveInput | string {
  const data = new FormData(form);
  const kinds = data.getAll("line") as LineKind[];
  if (kinds.length === 0) return "つなぐものを1つ以上選んでください。";
  return {
    faucet: FAUCET,
    lines: kinds.map((kind) => ({ kind })),
    simultaneous: data.get("simultaneous") === "yes",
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
    status.textContent = proposals[0] ? `おすすめの構成を更新しました（${proposals[0].score}点）` : "";
  } catch (e) {
    result.innerHTML = `<p class="empty">${esc(e instanceof Error ? e.message : String(e))}</p>`;
  }
}

form.addEventListener("change", update);
form.addEventListener("submit", (e) => e.preventDefault());
update();
