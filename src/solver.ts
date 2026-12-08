// 前提から部品構成を計算する入口。入力を検査してから、本体（src/solve-core.ts）を呼ぶ。

import type { Catalog } from "./catalog/schema.js";
import { SolveInput, type SolveResult } from "./schema.js";
import { solveValidated } from "./solve-core.js";

export { solveUncached, solveValidated, UnsupportedInputError } from "./solve-core.js";

export function solve(rawInput: SolveInput, catalog: Catalog): SolveResult {
  return solveValidated(SolveInput.parse(rawInput), catalog);
}
