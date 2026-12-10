// YAML の文字列から Catalog を作り、ファイルをまたいだ整合性を検査する。
// fs を使わないので Workers からも使える。

import { parse as parseYaml } from "yaml";
import type { Port } from "../schema.js";
import { canConnect } from "./compat.js";
import { genericParts } from "./generic.js";
import { type Catalog, type CatalogPart, DevicesFile, EvidenceFile, FaucetsFile, PartsFile, ThreadsFile } from "./schema.js";

export interface CatalogSources {
  threads: string;
  parts: string;
  devices: string;
  faucets: string;
  evidence: string;
}

export class CatalogError extends Error {
  constructor(readonly problems: string[]) {
    super(`部品データに問題があります:\n- ${problems.join("\n- ")}`);
  }
}

/** 文字列から読み込み、問題があれば CatalogError を投げる */
export function parseCatalog(src: CatalogSources): Catalog {
  const problems: string[] = [];
  const read = <T>(name: string, text: string, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }): T | undefined => {
    const r = schema.safeParse(parseYaml(text));
    if (r.success) return r.data;
    for (const i of r.error.issues) problems.push(`${name}: ${i.path.join(".")}: ${i.message}`);
    return undefined;
  };
  const threads = read("threads.yaml", src.threads, ThreadsFile);
  const parts = read("parts.yaml", src.parts, PartsFile);
  const devices = read("devices.yaml", src.devices, DevicesFile);
  const faucets = read("faucets.yaml", src.faucets, FaucetsFile);
  const evidence = read("evidence.yaml", src.evidence, EvidenceFile);
  if (!threads || !parts || !devices || !faucets || !evidence) throw new CatalogError(problems);

  // 一覧の部品のあとに、自動で用意した変換ジョイントの型を足す（どちらも同じ検査を通す）
  const all = [...parts.parts, ...genericParts(threads, parts.parts)];
  // 市販品の裏付けを、部品に付ける
  const byId = new Map(all.map((p) => [p.id, p]));
  for (const e of evidence.evidence) {
    const p = byId.get(e.part);
    if (p) p.evidence = [...p.evidence, e]; // 既定値の配列を共有しないよう、作り直す
    else problems.push(`evidence.yaml: 部品 ${e.part} がない（自動で用意した型の ID は読み込み時に決まる）`);
  }
  const catalog: Catalog = { threads, parts: all, devices: devices.devices, faucets: faucets.faucets };
  problems.push(...checkCatalog(catalog));
  if (problems.length > 0) throw new CatalogError(problems);
  return catalog;
}

const ins = (p: CatalogPart) => p.ports.filter((x) => x.direction === "inlet");
const outs = (p: CatalogPart) => p.ports.filter((x) => x.direction === "outlet");

/** スキーマでは表せない、ファイルをまたいだ検査。問題の一覧を返す */
export function checkCatalog(c: Catalog): string[] {
  const problems: string[] = [];
  const sizesOf = new Map(c.threads.standards.map((s) => [s.id, new Set(s.sizes)]));

  // 規格
  const stdIds = c.threads.standards.map((s) => s.id);
  for (const d of duplicates(stdIds)) problems.push(`threads.yaml: 規格 ${d} が重複`);
  for (const r of c.threads.rules) {
    for (const s of [r.male, r.female]) {
      if (!sizesOf.has(s)) problems.push(`threads.yaml: 規則 ${r.male}/${r.female} の ${s} が standards にない`);
    }
  }

  const checkThreadSize = (where: string, port: Pick<Port, "thread">) => {
    const sizes = sizesOf.get(port.thread.standard);
    if (!sizes) problems.push(`${where}: 規格 ${port.thread.standard} が standards にない`);
    else if (!sizes.has(port.thread.nominalSize)) {
      problems.push(`${where}: ${port.thread.standard} に呼び径 ${port.thread.nominalSize} はない`);
    }
  };

  // 部品
  for (const d of duplicates(c.parts.map((p) => p.id))) problems.push(`parts.yaml: ID ${d} が重複`);
  for (const p of c.parts) {
    const where = `parts.yaml: ${p.id}`;
    for (const d of duplicates(p.ports.map((x) => x.id))) problems.push(`${where}: 接続口 ${d} が重複`);
    for (const port of p.ports) checkThreadSize(`${where}.${port.id}`, port);
    const i = ins(p);
    const o = outs(p);
    if (i.length !== 1) problems.push(`${where}: 入口はちょうど1つ（${i.length}）`);
    if (o.length < 1) problems.push(`${where}: 出口が1つ以上必要`);
    problems.push(...checkCategory(where, p, i, o));
  }

  // つなぐ先
  for (const d of duplicates(c.devices.map((l) => l.id))) problems.push(`devices.yaml: ${d} が重複`);
  for (const l of c.devices) {
    l.inlets.forEach((t, n) => checkThreadSize(`devices.yaml: ${l.id}.inlets[${n}]`, { thread: t }));
    const feedable = c.parts.some((p) => outs(p).some((o) => l.inlets.some((t) => canConnect(o.thread, t, c.threads.rules))));
    if (!feedable) problems.push(`devices.yaml: ${l.id} につながる出口を持つ部品がない`);
  }

  // 蛇口
  for (const d of duplicates(c.faucets.map((f) => f.id))) problems.push(`faucets.yaml: ${d} が重複`);
  for (const f of c.faucets) {
    checkThreadSize(`faucets.yaml: ${f.id}.outlet`, { thread: f.outlet });
    if (f.outlet.gender !== "male") problems.push(`faucets.yaml: ${f.id} の吐水口はおねじ`);
    const usable = c.parts.some((p) => ins(p).some((i) => canConnect(f.outlet, i.thread, c.threads.rules)));
    if (!usable) problems.push(`faucets.yaml: ${f.id} につながる入口を持つ部品がない`);
  }

  return problems;
}

function checkCategory(where: string, p: CatalogPart, i: Port[], o: Port[]): string[] {
  const problems: string[] = [];
  const inlet = i[0];
  if (!inlet) return problems;
  const sameSize = o.every((x) => x.thread.nominalSize === inlet.thread.nominalSize);
  const sameStd = o.every((x) => x.thread.standard === inlet.thread.standard);
  switch (p.category) {
    case "faucet_connector":
      // 蛇口の先だけにつながる形：自在水栓の根元（W26）か、ねじの無い蛇口の先
      if (inlet.thread.standard !== "W26" && inlet.thread.standard !== "faucet_plain") problems.push(`${where}: 蛇口継手の入口は W26 か、ねじの無い蛇口の先`);
      break;
    case "adapter":
      if (o.length !== 1 || sameStd) problems.push(`${where}: 変換継手は出口1つで、規格が入口と違う`);
      break;
    case "coupling":
      if (o.length !== 1 || !sameStd || !sameSize) problems.push(`${where}: ニップル・ソケットは出口1つで、規格・呼び径が入口と同じ`);
      break;
    case "reducer":
      if (o.length !== 1 || sameSize) problems.push(`${where}: 径違い継手は出口1つで、呼び径が入口と違う`);
      break;
    case "tee":
    case "diverter_valve":
      if (o.length !== 2) problems.push(`${where}: 分岐は出口2つ`);
      break;
    case "solenoid_valve":
    case "shutoff_valve":
    case "hose_connector":
      if (o.length !== 1) problems.push(`${where}: 出口は1つ`);
      break;
  }
  if (p.category === "diverter_valve" && !p.traits.includes("manual_valve")) {
    problems.push(`${where}: 切替弁には manual_valve を付ける`);
  }
  return problems;
}

function duplicates(xs: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const x of xs) (seen.has(x) ? dup : seen).add(x);
  return [...dup];
}
