// 部品データ（data/*.yaml）の形。data/*.yaml が唯一の正で、ここはその形を決めるだけ。

import { z } from "zod";
import { PartCategory, Port, Thread, ThreadStandard } from "../schema.js";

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

/**
 * 規格で決まる耐圧。JIS などの規格が使用圧力を定めている部品だけに書く（商品の仕様からは取らない）。
 * 規格の番号・値・出典 URL をそろえる。決まらない部品は pressure: null で、商品を探すときにメーカーの仕様で確かめる。
 * どちらでも採点は変えない。
 */
export const Pressure = z.object({
  /** 規格の番号（例：JIS B 2301） */
  standard: z.string().min(1),
  maxMPa: z.number().positive(),
  source: z.url({ protocol: /^https$/ }),
});
export type Pressure = z.infer<typeof Pressure>;

/** 弱点になりうる性質（無駄チェックで使う） */
export const Trait = z.enum([
  "rotating", // 回転部がある
  "barb_band", // 差し込み＋バンドで留める
  "manual_valve", // 手で開け閉めする弁がある
]);
export type Trait = z.infer<typeof Trait>;

/**
 * 市販品の裏付け（data/evidence.yaml）。部品の型と同じ形の商品が、メーカーの資料に載っていることの出典。
 * 品番は出典を示すためだけに書く。価格は書かない
 */
export const Evidence = z.object({
  /** 裏付ける部品の ID（自動で用意した型は g_ で始まる） */
  part: z.string().regex(/^[a-z0-9_]+$/),
  maker: z.string().min(1),
  /** 出典の商品（商品名と品番） */
  product: z.string().min(1),
  /** メーカーの公式ページか公式の資料 */
  url: z.url({ protocol: /^https$/ }),
  /** 資料にあるねじの文言（短く、そのまま） */
  quote: z.string().min(1).max(60),
  /** 確かめた日 */
  checked: z.iso.date(),
  note: z.string().optional(),
});
export type Evidence = z.infer<typeof Evidence>;

export const EvidenceFile = z.object({ evidence: z.array(Evidence).default([]) });

export const CatalogPart = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  name: z.string().min(1),
  category: PartCategory,
  ports: z.array(Port).min(2),
  pressure: Pressure.nullable(),
  traits: z.array(Trait).default([]),
  note: z.string().optional(),
  /**
   * listed：一覧（parts.yaml）に手で載せた部品。よくある市販品の形
   * generated：ねじ規格の表から自動で用意した変換ジョイントの型。市販品があるかは未確認（src/catalog/generic.ts）
   */
  origin: z.enum(["listed", "generated"]).default("listed"),
  /** 市販品の裏付け。読み込み時に data/evidence.yaml から付ける */
  evidence: z.array(Evidence).default([]),
});
export type CatalogPart = z.infer<typeof CatalogPart>;

export const PartsFile = z.object({ parts: z.array(CatalogPart).min(1) });

// ---- data/devices.yaml ----------------------------------------------------

/** 器具の性質 */
export const DeviceTrait = z.enum([
  "stops_flow", // 器具が水を出し止めする（使う間は蛇口を開けたままにするので、器具までの部品に常に水圧がかかる）
]);
export type DeviceTrait = z.infer<typeof DeviceTrait>;

/** つなぐ先（手持ちの器具やホース）の受け口。どれか1つにつながればよい */
export const DeviceDef = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  name: z.string().min(1),
  inlets: z.array(Thread).min(1),
  traits: z.array(DeviceTrait).default([]),
  note: z.string().optional(),
});
export type DeviceDef = z.infer<typeof DeviceDef>;

export const DevicesFile = z.object({ devices: z.array(DeviceDef).min(1) });

// ---- data/faucets.yaml ----------------------------------------------------

/** 起点になる蛇口。identify は知識のない人に聞くための見分け方 */
export const FaucetDef = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  name: z.string().min(1),
  outlet: Thread,
  identify: z.string().min(1),
});
export type FaucetDef = z.infer<typeof FaucetDef>;

export const FaucetsFile = z.object({ faucets: z.array(FaucetDef).min(1) });

// ---- まとめ ---------------------------------------------------------------

export interface Catalog {
  threads: ThreadsFile;
  parts: CatalogPart[];
  devices: DeviceDef[];
  faucets: FaucetDef[];
}
