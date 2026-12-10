// 構成を使うときの注意。Web 画面と MCP の両方で同じ文を出す（LLM が自分で注意を付け足さなくて済むように）。

import type { Catalog } from "./catalog/schema.js";
import { stopsFlow } from "./lint.js";
import type { Proposal, SolveInput } from "./schema.js";

/** ワンタッチ継手には、ねじのような共通の規格の形がない。メーカーをそろえるよう伝える */
export const QUICK_BRAND_NOTE =
  "ワンタッチの部品（ニップルとコネクター）は、メーカーによって形が違うことがあり、メーカーは自社の部品どうしの組み合わせで適合を示しています。できるだけ同じメーカーでそろえ、手持ちのホースのコネクターとも合うか確かめてください。";

export function usageNotes(p: Pick<Proposal, "parts">, input: Pick<SolveInput, "lines">, catalog: Catalog): string[] {
  const notes: string[] = [];
  if (input.lines.some((l) => stopsFlow(l, catalog))) {
    notes.push("自動弁で水やりする間は、蛇口を開けたままにします（水を出したり止めたりするのは自動弁です）。そのため、自動弁までの部品には常に水圧がかかります。");
    notes.push("常に水圧がかかる区間は、抜けたり漏れたりしにくいよう、ワンタッチや差し込みを使わずにねじでつないでいます。ワンタッチは、切替弁や止水栓の先（開けたときだけ水が来るところ）にだけ使います。");
  }
  const diverters = p.parts.filter((x) => x.category === "diverter_valve").length;
  const autoValve = input.lines.some((l) => stopsFlow(l, catalog));
  if (diverters === 1) {
    notes.push(
      autoValve
        ? "切替弁は、どちらか一方にだけ水を流します。自動弁で水やりする間は、切替弁を自動弁の側にしておいてください。"
        : "切替弁は、どちらか一方にだけ水を流します。使う側に切り替えてから蛇口を開けてください。",
    );
  } else if (diverters > 1) {
    notes.push("切替弁は、どれも片方にだけ水を流します。使うものに水が届くよう、途中の切替弁をすべてそちら側にしておいてください。");
  }
  if (autoValve && p.parts.some((x) => x.category === "shutoff_valve")) {
    notes.push("止水栓は、その先を使うときだけ開け、使い終わったら閉めてください。閉めておけば、その先には水圧がかかりません。");
  }
  if (p.parts.some((x) => x.ports.some((pt) => pt.thread.standard === "hose_quick"))) notes.push(QUICK_BRAND_NOTE);
  return notes;
}
