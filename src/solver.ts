import { SolveInput, type SolveResult } from "./schema.js";

/**
 * 前提から部品構成を計算する（決定的なコード。LLM は使わない）。
 * フェーズ2で実装する。
 */
export function solve(input: SolveInput): SolveResult {
  SolveInput.parse(input);
  throw new Error("solve() is not implemented yet (phase 2)");
}
