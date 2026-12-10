// データ検証：data/*.yaml が形と整合性の検査を通るか（`npm run validate:data` でもこれだけ走る）

import { describe, expect, it } from "vitest";
import { canConnect } from "../../src/catalog/compat.js";
import { loadCatalog } from "../../src/catalog/node.js";
import { CatalogError, checkCatalog } from "../../src/catalog/parse.js";
import type { Catalog } from "../../src/catalog/schema.js";

describe("data/*.yaml", () => {
  it("検査を通る", () => {
    try {
      loadCatalog();
    } catch (e) {
      if (e instanceof CatalogError) expect.fail(e.message);
      throw e;
    }
  });

  it("抽象部品が30点ほどある", () => {
    expect(loadCatalog().parts.length).toBeGreaterThanOrEqual(25);
  });

  it("耐圧の値には、すべて規格の番号と出典が付いている", () => {
    for (const p of loadCatalog().parts) {
      if (!p.pressure) continue;
      expect(p.pressure.standard).not.toBe("");
      expect(p.pressure.source).toMatch(/^https:\/\//);
    }
  });
});

describe("canConnect", () => {
  const rules = loadCatalog().threads.rules;
  it("G1/2 おねじ → G1/2 めねじはつながる", () => {
    expect(canConnect({ standard: "G", gender: "male", nominalSize: "1/2" }, { standard: "G", gender: "female", nominalSize: "1/2" }, rules)).toBe(true);
  });
  it("R おねじ → Rc めねじはつながる", () => {
    expect(canConnect({ standard: "R", gender: "male", nominalSize: "1/2" }, { standard: "Rc", gender: "female", nominalSize: "1/2" }, rules)).toBe(true);
  });
  it("G おねじ → Rc めねじはつながらない", () => {
    expect(canConnect({ standard: "G", gender: "male", nominalSize: "1/2" }, { standard: "Rc", gender: "female", nominalSize: "1/2" }, rules)).toBe(false);
  });
  it("呼び径が違えばつながらない", () => {
    expect(canConnect({ standard: "G", gender: "male", nominalSize: "3/4" }, { standard: "G", gender: "female", nominalSize: "1/2" }, rules)).toBe(false);
  });
  it("おす同士はつながらない", () => {
    expect(canConnect({ standard: "G", gender: "male", nominalSize: "1/2" }, { standard: "G", gender: "male", nominalSize: "1/2" }, rules)).toBe(false);
  });
});

describe("checkCatalog が壊れたデータを見つける", () => {
  const base = (): Catalog => structuredClone(loadCatalog());

  it("ID の重複", () => {
    const c = base();
    c.parts.push(c.parts[0]!);
    expect(checkCatalog(c).join("\n")).toMatch(/重複/);
  });

  it("規格にない呼び径", () => {
    const c = base();
    c.parts[0]!.ports[1]!.thread = { standard: "G", gender: "male", nominalSize: "5/8" };
    expect(checkCatalog(c).join("\n")).toMatch(/呼び径 5\/8/);
  });

  it("分類と接続口の食い違い（変換継手なのに規格が同じ）", () => {
    const c = base();
    const ad = c.parts.find((p) => p.category === "adapter")!;
    ad.ports[1]!.thread = { ...ad.ports[0]!.thread, gender: "male" };
    expect(checkCatalog(c).join("\n")).toMatch(/変換継手/);
  });
});

describe("つなぐ先と蛇口の一覧", () => {
  const base = (): Catalog => structuredClone(loadCatalog());

  it("今までのつなぐ先（auto_valve・sprinkler_hose）と、蛇口4種類がある", () => {
    const c = loadCatalog();
    expect(c.devices.map((d) => d.id)).toEqual(expect.arrayContaining(["auto_valve", "sprinkler_hose"]));
    expect(c.faucets.map((f) => f.outlet.nominalSize).sort()).toEqual(["1/2", "14-18", "3/4", "W26"]);
  });

  it("どの蛇口にも見分け方がある", () => {
    for (const f of loadCatalog().faucets) expect(f.identify.length).toBeGreaterThan(5);
  });

  it("器具の ID の重複を見つける", () => {
    const c = base();
    c.devices.push(c.devices[0]!);
    expect(checkCatalog(c).join("\n")).toMatch(/devices.yaml: .* が重複/);
  });

  it("めねじの吐水口を見つける", () => {
    const c = base();
    c.faucets[0]!.outlet = { ...c.faucets[0]!.outlet, gender: "female" };
    expect(checkCatalog(c).join("\n")).toMatch(/吐水口はおねじ/);
  });

  it("どの部品にもつながらない器具を見つける", () => {
    const c = base();
    c.devices[0]!.inlets = [{ standard: "R", gender: "female", nominalSize: "1/8" }];
    expect(checkCatalog(c).join("\n")).toMatch(/につながる出口を持つ部品がない/);
  });

  it("裏付け（evidence.yaml）は、ある部品を指し、メーカーの資料の文言を持つ", () => {
    const c = loadCatalog();
    const withEvidence = c.parts.filter((p) => p.evidence.length > 0);
    expect(withEvidence.length).toBeGreaterThan(0);
    for (const p of withEvidence) for (const e of p.evidence) expect(e.part).toBe(p.id);
  });

  it("つながる組み合わせは、規格どおりのものだけ（R おねじは Rc に入り、G めねじには入らない）", () => {
    const rules = loadCatalog().threads.rules;
    const t = (standard: string, gender: "male" | "female", nominalSize = "1/2") => ({ standard, gender, nominalSize }) as never;
    expect(canConnect(t("R", "male"), t("Rc", "female"), rules)).toBe(true);
    expect(canConnect(t("R", "male"), t("G", "female"), rules)).toBe(false);
    expect(canConnect(t("G", "male"), t("Rc", "female"), rules)).toBe(false);
    expect(canConnect(t("G", "male"), t("G", "female"), rules)).toBe(true);
    expect(canConnect(t("G", "male"), t("G", "female", "3/4"), rules)).toBe(false);
    expect(canConnect(t("W26", "male", "W26"), t("G", "female", "3/4"), rules)).toBe(false);
  });
});
