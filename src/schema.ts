import { z } from "zod";

// ---- ねじ ----------------------------------------------------------------

/**
 * ねじ規格。
 * - W26: 横水栓の吐水口ねじ（W26 山20）
 * - G: 管用平行ねじ / R: 管用テーパおねじ / Rc: 管用テーパめねじ
 * - hose_quick: 散水ホース用のワンタッチ接続（ねじではないが接続規格として扱う）
 * - faucet_plain: 先にねじが無い蛇口の先（横水栓・万能ホーム水栓）。蛇口ニップルをバンドで締めて付ける
 * - hose_barb: ホースの差し込み（＋バンド）
 */
export const ThreadStandard = z.enum(["W26", "G", "R", "Rc", "hose_quick", "hose_barb", "faucet_plain"]);
export type ThreadStandard = z.infer<typeof ThreadStandard>;

/** おねじ／めねじ。ホース差し込み口は male、ホースの内側は female として扱う */
export const Gender = z.enum(["male", "female"]);
export type Gender = z.infer<typeof Gender>;

/**
 * 接続口のねじ。nominalSize は呼び径。
 * W26 は "W26"、G は "3/8" "1/2" "3/4" "1"、R/Rc はそれに "1/8" "1/4" を加えたもの、hose_quick は "std"、hose_barb はホース内径（"15" など）、faucet_plain は蛇口の先の外径の範囲（"14-18"）。
 */
export const Thread = z.object({
  standard: ThreadStandard,
  gender: Gender,
  nominalSize: z.string().min(1),
});
export type Thread = z.infer<typeof Thread>;

// ---- 入力 ----------------------------------------------------------------

/**
 * 蛇口の下流につなぐ器具。data/devices.yaml の id（auto_valve、sprinkler_hose など）。
 * 構成は器具の入口までで、器具そのものは含めない。一覧にない id は計算のときに断る。
 */
export const LineKind = z.string().regex(/^[a-z0-9_]+$/);
export type LineKind = z.infer<typeof LineKind>;

export const SolveInput = z.object({
  /** 蛇口の吐水口ねじ */
  faucet: Thread,
  /** つなぎたいライン（1本以上） */
  lines: z
    .array(
      z
        .object({
          /** 一覧（data/devices.yaml）の器具の id。一覧にない器具は省略し、inlet で受け口のねじを書く */
          kind: LineKind.optional(),
          /** 器具の呼び名（表示用。例「タイマー付き電磁弁」） */
          name: z.string().max(40).optional(),
          /** 器具の受け口のねじ。kind があるときは devices.yaml の受け口の候補の代わりに使う */
          inlet: Thread.optional(),
          /** 器具が自分で水を出し止めするか（タイマーや電磁弁）。kind があるときは devices.yaml の値の代わりに使う */
          stopsFlow: z.boolean().optional(),
        })
        .refine((l) => l.kind !== undefined || l.inlet !== undefined, {
          message: "つなぐ先は、一覧の器具（kind）か、受け口のねじ（inlet）のどちらかを書いてください",
        }),
    )
    .min(1),
  /** 複数ラインを同時に使うか。ラインが1本なら無視する */
  simultaneous: z.boolean(),
});
export type SolveInput = z.infer<typeof SolveInput>;

// ---- 出力 ----------------------------------------------------------------

/** 抽象部品の種類 */
export const PartCategory = z.enum([
  "faucet_connector", // 蛇口ニップル・水栓継手
  "adapter", // 規格の変換継手（同じ呼び径でねじ規格だけ変える）
  "coupling", // ニップル・ソケット（同じ規格・同じ呼び径で、おす／めすだけ変える）
  "reducer", // 径違い継手（径を絞る／広げる）
  "shutoff_valve", // 止水弁・手元ストップ
  "tee", // チーズ（分岐）
  "diverter_valve", // 切替弁（どちらか一方に流す）
  "solenoid_valve", // 電磁弁（自動弁）
  "hose_connector", // ホース接続
]);
export type PartCategory = z.infer<typeof PartCategory>;

export const Port = z.object({
  id: z.string().min(1),
  direction: z.enum(["inlet", "outlet"]),
  thread: Thread,
});
export type Port = z.infer<typeof Port>;

export const Part = z.object({
  /** 構成内で一意な ID */
  id: z.string().min(1),
  /** data/*.yaml の抽象部品 ID */
  partRef: z.string().min(1),
  category: PartCategory,
  ports: z.array(Port).min(1),
});
export type Part = z.infer<typeof Part>;

/** 接続の端点。蛇口は part: "faucet"、ラインの末端は part: "line:<index>" */
export const Endpoint = z.object({ part: z.string().min(1), port: z.string().min(1) });
export type Endpoint = z.infer<typeof Endpoint>;

export const Connection = z.object({ from: Endpoint, to: Endpoint });
export type Connection = z.infer<typeof Connection>;

export { FAUCET_PART, FAUCET_PORT, lineEndpoint } from "./constants.js";

export const LintFinding = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  partIds: z.array(z.string()),
  /** この指摘での減点 */
  penalty: z.number(),
});
export type LintFinding = z.infer<typeof LintFinding>;

/** 部品1点の耐圧の確かめ方。採点には使わない */
export const PressureCheck = z.object({
  /** 構成内の部品 ID */
  partId: z.string().min(1),
  /** 常に水圧がかかる区間にあるか。ここにある部品は特に耐圧を確かめる */
  pressurized: z.boolean(),
  /** 規格で決まる耐圧（その規格の品を選べばよい）。null なら規格で決まらず、商品ごとにメーカーの仕様で確かめる */
  standard: z.object({ standard: z.string(), maxMPa: z.number(), source: z.string() }).nullable(),
});
export type PressureCheck = z.infer<typeof PressureCheck>;

export const Proposal = z.object({
  parts: z.array(Part),
  /** 水の流れの向き（from が上流） */
  connections: z.array(Connection),
  findings: z.array(LintFinding),
  /** 部品ごとの耐圧の確かめ方（parts と同じ順） */
  pressureChecks: z.array(PressureCheck),
  /** 減点の合計。案の順位はこれで決まる */
  penalty: z.number(),
  /** 100 − 減点の合計。0 点が下限（つなぐ先が多いと減点が 100 を超えることがある） */
  score: z.number(),
});
export type Proposal = z.infer<typeof Proposal>;

export const SolveResult = z.object({
  /** 良い順。先頭が「最初の回答」 */
  proposals: z.array(Proposal).min(1),
});
export type SolveResult = z.infer<typeof SolveResult>;
