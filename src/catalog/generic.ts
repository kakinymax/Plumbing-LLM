// 変換ジョイントの型を、ねじ規格の表から自動で用意する（2026-12-09 利用者の決定）。
// この道具が示すのは規格同士のつなぎ方で、実際の商品を探すのはクラウドの LLM。
// そのため、市販品があると確かめていない型も「未確認」（origin: generated）の印付きで使う。
// 手で一覧に載せた部品（origin: listed）と同じ形の型は作らない。
//
// 作る型（どれも入口1つ・出口1つ。売っていそうな形に限る）：
// - 変換継手：同じ呼び径で、平行ねじ（G）とテーパねじ（R/Rc）を行き来する
// - 径違い継手：同じねじの仲間（G どうし、R/Rc どうし）で、呼び径だけを変える
// - ニップル・ソケット：同じねじ・同じ呼び径で、両側おねじ、両側めねじ
// - ホース口：G → ワンタッチ（おす）、ねじ → ホース差し込み
// - ワンタッチ変換：ワンタッチ（めす） → G
// - 水栓継手：W26 めねじ → G・ワンタッチ・ホース差し込み
// 規格と呼び径を一度に両方変える型や、分岐・弁は作らない（分岐・弁は一覧に載せたものだけ）。
// ワンタッチと W26 の相手は平行ねじ（G）だけにする（2026-12-10 利用者の決定）。
// カクダイ・オンダ製作所・SANEI・タカギのカタログを読み、どれも相手は G で、テーパねじ（R/Rc）と
// 組む形は無かった。R につなぐときは、G の部品と変換継手（G → R）の2点で組む。
// ホース差し込みは R と組む市販品がある（カクダイ 613-30）ので、そのまま。

import type { Thread } from "../schema.js";
import type { CatalogPart, ThreadsFile } from "./schema.js";

/** ねじの仲間。同じ仲間の中でだけ呼び径を変える */
const FAMILY: Record<string, string> = { G: "parallel", R: "taper", Rc: "taper" };
const SCREW = new Set(Object.keys(FAMILY));

const label = (t: Thread): string => {
  switch (t.standard) {
    case "W26":
      return t.gender === "male" ? "W26 おねじ" : "W26";
    case "hose_quick":
      return t.gender === "male" ? "ワンタッチ" : "ワンタッチ（めす）";
    case "hose_barb":
      return `ホース差し込み ${t.nominalSize}`;
    default:
      return `${t.standard}${t.nominalSize} ${t.gender === "male" ? "おねじ" : "めねじ"}`;
  }
};

const code = (t: Thread) =>
  `${t.standard.replace("hose_", "").toLowerCase()}${t.nominalSize.replace("/", "").toLowerCase()}${t.gender === "male" ? "m" : "f"}`;

const key = (i: Thread, o: Thread) => `${i.standard}|${i.gender}|${i.nominalSize}>${o.standard}|${o.gender}|${o.nominalSize}`;

/** 規格の表に載っている、ありうるねじ（規格 × 呼び径 × 性別）。性別は組み合わせ規則で使われる側だけ */
function threadStates(threads: ThreadsFile): Thread[] {
  const males = new Set(threads.rules.map((r) => r.male));
  const females = new Set(threads.rules.map((r) => r.female));
  const out: Thread[] = [];
  for (const s of threads.standards) {
    for (const nominalSize of s.sizes) {
      if (males.has(s.id)) out.push({ standard: s.id as Thread["standard"], gender: "male", nominalSize });
      if (females.has(s.id)) out.push({ standard: s.id as Thread["standard"], gender: "female", nominalSize });
    }
  }
  return out;
}

export function genericParts(threads: ThreadsFile, listed: readonly CatalogPart[]): CatalogPart[] {
  const states = threadStates(threads);
  const screws = states.filter((t) => SCREW.has(t.standard));
  const parallel = screws.filter((t) => t.standard === "G");
  const find = (standard: string, gender: Thread["gender"]) => states.filter((t) => t.standard === standard && t.gender === gender);

  // 一覧の部品と同じ形（入口と、ただ1つの出口が同じ）は作らない
  const taken = new Set<string>();
  for (const p of listed) {
    const i = p.ports.filter((x) => x.direction === "inlet");
    const o = p.ports.filter((x) => x.direction === "outlet");
    if (i.length === 1 && o.length === 1) taken.add(key(i[0]!.thread, o[0]!.thread));
  }

  const parts: CatalogPart[] = [];
  const add = (prefix: string, name: string, category: CatalogPart["category"], i: Thread, o: Thread, traits: CatalogPart["traits"] = []) => {
    const k = key(i, o);
    if (taken.has(k)) return;
    taken.add(k);
    parts.push({
      id: `g_${prefix}_${code(i)}_${code(o)}`,
      name,
      category,
      ports: [
        { id: "in", direction: "inlet", thread: i },
        { id: "out", direction: "outlet", thread: o },
      ],
      pressure: null,
      traits,
      origin: "generated",
      evidence: [],
    });
  };

  for (const i of screws) {
    for (const o of screws) {
      const sameFamily = FAMILY[i.standard] === FAMILY[o.standard];
      const sameSize = i.nominalSize === o.nominalSize;
      if (!sameFamily && sameSize) {
        add("cv", `変換継手（${label(i)} → ${label(o)}）`, "adapter", i, o);
      } else if (sameFamily && !sameSize) {
        add("rd", `径違い継手（${label(i)} → ${label(o)}）`, "reducer", i, o);
      } else if (sameFamily && sameSize && i.standard === o.standard && i.gender === o.gender) {
        add("cp", i.gender === "male" ? `ニップル（${label(i)} ×2）` : `ソケット（${label(i)} ×2）`, "coupling", i, o);
      }
    }
    if (i.standard === "G") for (const o of find("hose_quick", "male")) add("hq", `ホース口（${label(i)} → ${label(o)}）`, "adapter", i, o);
    for (const o of find("hose_barb", "male")) add("hb", `ホース口（${label(i)} → ${label(o)}）`, "adapter", i, o, ["barb_band"]);
  }
  for (const i of find("hose_quick", "female")) {
    for (const o of parallel) add("qs", `ワンタッチ変換（${label(i)} → ${label(o)}）`, "adapter", i, o);
  }
  for (const i of find("W26", "female")) {
    for (const o of [...parallel, ...find("hose_quick", "male")]) add("fc", `水栓継手（${label(i)} → ${label(o)}）`, "faucet_connector", i, o);
    for (const o of find("hose_barb", "male")) add("fc", `水栓継手（${label(i)} → ${label(o)}）`, "faucet_connector", i, o, ["barb_band"]);
  }
  return parts;
}
