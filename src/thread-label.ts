// 器具や蛇口に書いてあるねじの表記（「Rc1/4」「PT1/4 めねじ」「PF1/2」「G3/4 オネジ」「8A」など）を、道具のねじに読み替える。
// 器具の説明書や銘板には古い JIS の表記（PT・PF・PS）がよく残っているので、その読み替えもここで行う。
// ブラウザでも使うので zod は読まない（型だけ）。

import type { Thread } from "./schema.js";

export type LabelResult = { thread: Thread } | { error: string };

const FRACTION: Record<string, string> = { "½": "1/2", "¼": "1/4", "¾": "3/4", "⅜": "3/8", "⅛": "1/8" };
/** 呼び径の「A」（mm 系の呼び）とインチの対応 */
const A_SIZE: Record<string, string> = { "6": "1/8", "8": "1/4", "10": "3/8", "15": "1/2", "20": "3/4", "25": "1" };

const GENDER_ASK = "おねじ（外側にねじ山がある）か、めねじ（穴の内側にねじ山がある）かを確かめて書き添えてください";

function normalize(text: string): string {
  // 「½」は NFKC で「1⁄2」（分数の斜線）になるので、先に読み替える
  let s = text;
  for (const [k, v] of Object.entries(FRACTION)) s = s.replaceAll(k, v);
  s = s.normalize("NFKC").replaceAll("⁄", "/"); // 全角の英数字や「／」をそろえる
  return s.replace(/\s+/g, "").replace(/インチ|吋/g, "");
}

function readGender(s: string): Thread["gender"] | undefined {
  if (/めねじ|メネジ|雌|内ねじ|内ネジ|female|\(F\)/i.test(s)) return "female";
  if (/おねじ|オネジ|雄|外ねじ|外ネジ|male|\(M\)/i.test(s)) return "male";
  return undefined;
}

function readSize(s: string): string | undefined {
  // 「1-1/4」「1.1/4」のような帯分数は表にない径。1/4 と取り違えないよう先に外す
  if (/\d[-.・]\d\/\d/.test(s)) return "big";
  const frac = s.match(/(?<![\d/])(\d\/\d)(?![\d/])/);
  if (frac) return frac[1];
  const a = s.match(/(?<!\d)(\d{1,2})A(?![a-z])/i);
  if (a) return A_SIZE[a[1]!] ?? "big";
  const inch = s.match(/(?:Rc|R|G|PT|PF)1(?![\d/])/i) ?? s.match(/(?<![\d/])1B(?![a-z])/i);
  if (inch) return "1";
  return undefined;
}

/**
 * 表記を読む。defaultGender は、表記におす・めすが書いていないときに使う（蛇口の吐水口なら male）。
 * 読めない・表にない規格は error（利用者に確かめてもらう文）を返す。
 */
export function parseThreadLabel(text: string, defaultGender?: Thread["gender"]): LabelResult {
  const s = normalize(text);
  const said = readGender(s);
  const gender = said ?? defaultGender;

  if (/NPT|NPS|UNF|UNC/i.test(s)) return { error: `「${text}」はアメリカの規格のねじで、この道具の表（日本の管用ねじ）にありません` };
  if (/(?<![a-z])M\d+/i.test(s) && !/W26/i.test(s)) return { error: `「${text}」はメートルねじで、この道具の表（管用ねじ）にありません` };
  if (/Rp|PS/i.test(s)) return { error: `「${text}」は平行めねじ（Rp）で、この道具の表にまだありません` };

  if (/ねじ(が)?(無|な)し?|ネジ(が)?(無|な)し?|ねじ山(が)?(無|な)/.test(s) && !/[GR]c?\d|PT|PF|W26/i.test(s)) {
    return { thread: { standard: "faucet_plain", gender: "male", nominalSize: "14-18" } };
  }
  if (/W26|山20/.test(s)) {
    return gender ? { thread: { standard: "W26", gender, nominalSize: "W26" } } : { error: `「${text}」は W26 です。${GENDER_ASK}` };
  }
  if (/ワンタッチ|カプラ|コネクター|コネクタ|ニップル/.test(s) && !/[GR]c?\d|PT|PF/i.test(s)) {
    // 散水用のワンタッチ。受ける側（コネクター）がめす、差し込む側（ニップル）がおす
    const g = said ?? (/コネクター|コネクタ/.test(s) ? "female" : /ニップル/.test(s) ? "male" : defaultGender);
    return g
      ? { thread: { standard: "hose_quick", gender: g, nominalSize: "std" } }
      : { error: `「${text}」は散水用のワンタッチです。受ける側（コネクター）か、差し込む側（ニップル）かを確かめてください` };
  }
  const hose = s.match(/(?:ホース|内径)(\d+)/);
  if (hose && !/[GR]c?\d|PT|PF/i.test(s)) {
    if (hose[1] !== "15") return { error: `ホース内径 ${hose[1]}mm は、この道具の表（内径15mm）にありません` };
    return { thread: { standard: "hose_barb", gender: said ?? "female", nominalSize: "15" } };
  }

  const size = readSize(s);
  if (size === "big") return { error: `「${text}」の径は、この道具の表（1/8〜1）にありません` };
  if (!size) return { error: `「${text}」から、ねじの太さ（1/4、1/2 など）を読み取れませんでした` };

  if (/Rc/i.test(s)) return { thread: { standard: "Rc", gender: "female", nominalSize: size } };
  if (/PT|テーパ/i.test(s)) {
    // 古い JIS の PT は、おねじが R、めねじが Rc
    return gender
      ? { thread: { standard: gender === "male" ? "R" : "Rc", gender, nominalSize: size } }
      : { error: `「${text}」はテーパねじ（PT）です。${GENDER_ASK}` };
  }
  if (/(?<![a-z])R(?!c|p)/i.test(s)) return { thread: { standard: "R", gender: "male", nominalSize: size } };
  if (/PF|G|平行/i.test(s)) {
    // 古い JIS の PF は、今の G（管用平行ねじ）
    return gender ? { thread: { standard: "G", gender, nominalSize: size } } : { error: `「${text}」は平行ねじ（G）です。${GENDER_ASK}` };
  }
  return { error: `「${text}」のねじの種類（G・R・Rc など）を読み取れませんでした` };
}
