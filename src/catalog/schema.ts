// 部品データ（data/*.yaml）の形。data/*.yaml が唯一の正で、ここはその形を決めるだけ。

import { z } from "zod";
import { LineKind, PartCategory, Port, Thread, ThreadStandard } from "../schema.js";

// ---- data/threads.yaml ----------------------------------------------------

export const SealMethod = z.enum(["gasket", "tape", "oring", "band"]);
export type SealMethod = z.infer<typeof SealMethod>;

export const ThreadStandardDef = z.object({
  id: ThreadStandard,
  name: z.string().min(1),
  /** この規格で使える呼び径 */
  sizes: z.array(z.string().min(1)).min(1),
  note: z.string().optional(),
});

/** おねじ側とめねじ側の組み合わせ。呼び径は同じであることが前提 */
export const ThreadRule = z.object({
  male: ThreadStandard,
  female: ThreadStandard,
  seal: SealMethod,
  note: z.string().optional(),
});
export type ThreadRule = z.infer<typeof ThreadRule>;

export const ThreadsFile = z.object({
  standards: z.array(ThreadStandardDef).min(1),
  rules: z.array(ThreadRule).min(1),
});
export type ThreadsFile = z.infer<typeof ThreadsFile>;

// ---- data/parts.yaml ------------------------------------------------------

/** 耐圧。値には必ず出典 URL を付ける。出典がなければ pressure: null（耐圧未確認） */
export const Pressure = z.object({
  maxMPa: z.number().positive(),
  source: z.url({ protocol: /^https$/ }),
});

/** 弱点になりうる性質（無駄チェックで使う） */
export const Trait = z.enum([
  "rotating", // 回転部がある
  "barb_band", // 差し込み＋バンドで留める
  "manual_valve", // 手で開け閉めする弁がある
]);
export type Trait = z.infer<typeof Trait>;

export const CatalogPart = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  name: z.string().min(1),
  category: PartCategory,
  ports: z.array(Port).min(2),
  pressure: Pressure.nullable(),
  traits: z.array(Trait).default([]),
  note: z.string().optional(),
});
export type CatalogPart = z.infer<typeof CatalogPart>;

export const PartsFile = z.object({ parts: z.array(CatalogPart).min(1) });

// ---- data/lines.yaml ------------------------------------------------------

/** ラインの末端（手持ちの機器やホース）の受け口。どれか1つにつながればよい */
export const LineDef = z.object({
  kind: LineKind,
  name: z.string().min(1),
  inlets: z.array(Thread).min(1),
  note: z.string().optional(),
});
export type LineDef = z.infer<typeof LineDef>;

export const LinesFile = z.object({ lines: z.array(LineDef).min(1) });

// ---- まとめ ---------------------------------------------------------------

export interface Catalog {
  threads: ThreadsFile;
  parts: CatalogPart[];
  lines: LineDef[];
}
