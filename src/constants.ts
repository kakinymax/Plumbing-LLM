// zod を使わない定数。ブラウザ向けの計算（src/solve-core.ts 以下）からも使う。

import type { Endpoint } from "./schema.js";

/** 接続の端点で蛇口を表す名前。ラインの末端は "line:<番号>" */
export const FAUCET_PART = "faucet";
export const FAUCET_PORT = "outlet";
export const lineEndpoint = (index: number): Endpoint => ({ part: `line:${index}`, port: "inlet" });
