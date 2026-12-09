// 計算時間の試験用に、部品を数百点に増やした一覧を作る。規格表どおりの組み合わせ
// （呼び径の組ごとの径違い、規格の変換、呼び径ごとのチーズ・切替弁・止水栓など）を機械的に足す。
// 実在の部品の一覧ではない（耐圧はすべて未確認として扱う）。

import type { Catalog, CatalogPart } from "../../../src/catalog/schema.js";
import type { Thread } from "../../../src/schema.js";

type Std = "G" | "R" | "Rc" | "hose_quick";
const t = (standard: Std, nominalSize: string): Thread => ({
  standard,
  gender: standard === "Rc" ? "female" : standard === "R" ? "male" : "male",
  nominalSize,
});
const female = (x: Thread): Thread => ({ ...x, standard: x.standard === "R" ? "Rc" : x.standard, gender: "female" });

export function largeCatalog(base: Catalog): Catalog {
  const sizesOf = (id: string) => base.threads.standards.find((s) => s.id === id)!.sizes;
  const G = sizesOf("G");
  const R = sizesOf("R");
  const ends: Thread[] = [...G.map((s) => t("G", s)), ...R.map((s) => t("R", s)), t("hose_quick", "std")];

  const extra: CatalogPart[] = [];
  const seen = new Set(base.parts.map((p) => JSON.stringify(p.ports.map((x) => [x.direction, x.thread]))));
  const add = (category: CatalogPart["category"], inlet: Thread, outlets: Thread[]) => {
    const ports = [
      { id: "in", direction: "inlet" as const, thread: inlet },
      ...outlets.map((o, i) => ({ id: `out${i + 1}`, direction: "outlet" as const, thread: o })),
    ];
    const key = JSON.stringify(ports.map((x) => [x.direction, x.thread]));
    if (seen.has(key)) return;
    seen.add(key);
    extra.push({ id: `x${extra.length}`, name: `試験用 ${extra.length}`, category, ports, pressure: null, traits: [], origin: "listed", evidence: [] });
  };

  // 直列の部品：入口はめねじ・おねじの両方、出口もおねじ・めねじの両方
  for (const a of ends) {
    for (const b of ends) {
      if (a.standard === "hose_quick" && b.standard === "hose_quick") continue;
      const category = a.nominalSize === b.nominalSize || a.standard === "hose_quick" || b.standard === "hose_quick" ? "adapter" : "reducer";
      add(category, female(a), [b]);
      if (a.standard !== "hose_quick") add(category, a, [b]);
      if (b.standard !== "hose_quick") add(category, female(a), [female(b)]);
    }
  }
  // 呼び径ごとのチーズ・切替弁・止水栓
  for (const e of ends) {
    add("tee", female(e), [e, e]);
    add("diverter_valve", female(e), [e, e]);
    add("shutoff_valve", female(e), [e]);
  }
  return { ...base, parts: [...base.parts, ...extra] };
}
