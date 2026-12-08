// Web 画面の入口。計算はすべてブラウザの中で行う（サーバーは使わない）。

import catalog from "virtual:catalog"; // ビルド時に検査済みの部品データ（scripts/build-web.mjs）
import type { LineKind, SolveInput, Thread } from "../schema.js";
import { solveValidated as solve } from "../solve-core.js";
import { esc, resultHtml } from "./view.js";
/** 画面の選択肢 → ねじ */
const FAUCETS: Record<string, Thread> = {
  W26: { standard: "W26", gender: "male", nominalSize: "W26" },
  G12: { standard: "G", gender: "male", nominalSize: "1/2" },
  G34: { standard: "G", gender: "male", nominalSize: "3/4" },
};
const VALVE_INLETS: Record<string, Thread | undefined> = {
  garden: undefined, // 散水用タイマー弁（lines.yaml の候補を使う）
  rc14: { standard: "Rc", gender: "female", nominalSize: "1/4" },
};

const form = document.querySelector<HTMLFormElement>("#conditions")!;
const result = document.querySelector<HTMLElement>("#result")!;
const simField = document.querySelector<HTMLFieldSetElement>("#simultaneous")!;
const valveField = document.querySelector<HTMLFieldSetElement>("#valve-inlet")!;
const status = document.querySelector<HTMLElement>("#status")!;

function readInput(): SolveInput | string {
  const data = new FormData(form);
  const kinds = data.getAll("line") as LineKind[];
  if (kinds.length === 0) return "つなぐものを1つ以上選んでください。";
  const faucet = FAUCETS[String(data.get("faucet"))] ?? FAUCETS.W26!;
  const valveInlet = VALVE_INLETS[String(data.get("valve_inlet"))];
  return {
    faucet,
    lines: kinds.map((kind) => (kind === "auto_valve" && valveInlet ? { kind, inlet: valveInlet } : { kind })),
    simultaneous: data.get("simultaneous") === "yes",
  };
}

function update() {
  const input = readInput();
  const two = typeof input !== "string" && input.lines.length > 1;
  const hasValve = typeof input !== "string" && input.lines.some((l) => l.kind === "auto_valve");
  valveField.disabled = !hasValve;
  valveField.classList.toggle("muted", !hasValve);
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
