// 耐圧の確かめ方の文。Web 画面と MCP の両方で同じ文を出す（LLM が耐圧の値を自分で決めなくて済むように）。
// 耐圧は商品ごとに違うので、ソルバーは値を決めない。規格（JIS など）が定めている部品だけ、その規格を示す。

import type { Catalog } from "./catalog/schema.js";
import type { Proposal } from "./schema.js";

export function pressureNotes(p: Pick<Proposal, "parts" | "pressureChecks">, catalog: Catalog): string[] {
  const ref = new Map(catalog.parts.map((c) => [c.id, c]));
  const byId = new Map(p.parts.map((x) => [x.id, x]));
  const name = (partId: string) => {
    const part = byId.get(partId);
    return part ? (ref.get(part.partRef)?.name ?? part.partRef) : partId;
  };
  // 同じ部品が2点あっても名前は1回だけ並べる
  const names = (ids: string[]) => [...new Set(ids.map(name))].map((n) => `「${n}」`).join("");

  const notes: string[] = [];
  const seen = new Set<string>();
  for (const c of p.pressureChecks) {
    if (!c.standard) continue;
    const n = name(c.partId);
    if (seen.has(n)) continue;
    seen.add(n);
    notes.push(`「${n}」は、${c.standard.standard} の品なら耐圧 ${c.standard.maxMPa}MPa です（規格で決まる）。選ぶ商品がその規格の品か確かめてください。`);
  }
  const product = p.pressureChecks.filter((c) => !c.standard).map((c) => c.partId);
  if (product.length === p.pressureChecks.length && product.length > 0) {
    notes.push("どの部品も、規格で耐圧が決まりません。商品を選ぶときに、メーカーの仕様で耐圧を確かめてください。");
  } else if (product.length > 0) {
    notes.push(`${names(product)}は、規格で耐圧が決まりません。商品を選ぶときに、メーカーの仕様で耐圧を確かめてください。`);
  }
  const pressurized = p.pressureChecks.filter((c) => c.pressurized).map((c) => c.partId);
  if (pressurized.length > 0) {
    notes.push(`${names(pressurized)}は、常に水圧がかかる区間にあります。特に耐圧の確かな商品を選んでください。`);
  }
  return notes;
}
