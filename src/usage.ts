// 構成を使うときの注意。Web 画面と MCP の両方で同じ文を出す（LLM が自分で注意を付け足さなくて済むように）。

import type { Catalog } from "./catalog/schema.js";
import { stopsFlow } from "./lint.js";
import type { Proposal, SolveInput } from "./schema.js";

export function usageNotes(p: Pick<Proposal, "parts">, input: Pick<SolveInput, "lines">, catalog: Catalog): string[] {
  const notes: string[] = [];
  if (input.lines.some((l) => stopsFlow(l.kind, catalog))) {
    notes.push("自動弁で水やりする間は、蛇口を開けたままにします（水を出したり止めたりするのは自動弁です）。そのため、自動弁までの部品には常に水圧がかかります。");
  }
  const diverters = p.parts.filter((x) => x.category === "diverter_valve").length;
  const autoValve = input.lines.some((l) => stopsFlow(l.kind, catalog));
  if (diverters === 1) {
    notes.push(
      autoValve
        ? "切替弁は、どちらか一方にだけ水を流します。自動弁で水やりする間は、切替弁を自動弁の側にしておいてください。"
        : "切替弁は、どちらか一方にだけ水を流します。使う側に切り替えてから蛇口を開けてください。",
    );
  } else if (diverters > 1) {
    notes.push("切替弁は、どれも片方にだけ水を流します。使うものに水が届くよう、途中の切替弁をすべてそちら側にしておいてください。");
  }
  return notes;
}
