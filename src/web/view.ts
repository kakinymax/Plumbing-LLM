// Web 画面の表示。構成を HTML の文字列にする（DOM を使わないのでテストできる）。

import type { Catalog } from "../catalog/schema.js";
import { PENALTY } from "../lint.js";
import { FAUCET_PART } from "../constants.js";
import { pressureNotes } from "../pressure.js";
import { usageNotes } from "../usage.js";

const UNCONFIRMED = "市販品は未確認";
import type { Part, Proposal, SolveInput, Thread } from "../schema.js";
import { isConfirmed } from "../catalog/confirmed.js";

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const STANDARD_LABEL: Record<Thread["standard"], string> = {
  W26: "W26",
  G: "G",
  R: "R",
  Rc: "Rc",
  hose_quick: "ワンタッチ",
  hose_barb: "ホース差し込み",
  faucet_plain: "ねじの無い蛇口の先",
};

export function threadLabel(t: Thread): string {
  const g = t.gender === "male" ? "おす" : "めす";
  if (t.standard === "hose_quick") return `ワンタッチ（${g}）`;
  if (t.standard === "hose_barb") return `ホース差し込み ${t.nominalSize}mm（${g}）`;
  if (t.standard === "W26") return `W26（${g}ねじ）`;
  if (t.standard === "faucet_plain") return t.gender === "male" ? `ねじの無い蛇口の先（外径 ${t.nominalSize.replace("-", "〜")}mm）` : `ねじの無い蛇口にかぶせる口（外径 ${t.nominalSize.replace("-", "〜")}mm）`;
  return `${STANDARD_LABEL[t.standard]}${t.nominalSize}（${g}ねじ）`;
}

// ---- 前提フォームの選択肢（data/faucets.yaml・devices.yaml から作る） ----------

export function faucetOptionsHtml(catalog: Catalog, checked: string): string {
  return catalog.faucets
    .map(
      (f) =>
        `<label class="choice"><input type="radio" name="faucet" value="${esc(f.id)}"${f.id === checked ? " checked" : ""}> ${esc(f.name)}</label>` +
        `<p class="hint choice-hint">${esc(f.identify)}</p>`,
    )
    .join("");
}

export function deviceOptionsHtml(catalog: Catalog, checked: string[]): string {
  return catalog.devices
    .map(
      (d) =>
        `<label class="choice"><input type="checkbox" name="line" value="${esc(d.id)}"${checked.includes(d.id) ? " checked" : ""}> ${esc(d.name)}</label>` +
        (d.note ? `<p class="hint choice-hint">${esc(d.note)}</p>` : ""),
    )
    .join("");
}

// ---- 構成図 ----------------------------------------------------------------

interface TreeNode {
  id: string;
  children: TreeNode[];
}

/** 接続から、蛇口を根とする木を作る */
export function toTree(p: Pick<Proposal, "connections">): TreeNode {
  const build = (id: string, seen: Set<string>): TreeNode => {
    if (seen.has(id)) return { id, children: [] };
    const next = new Set(seen).add(id);
    return { id, children: p.connections.filter((c) => c.from.part === id).map((c) => build(c.to.part, next)) };
  };
  return build(FAUCET_PART, new Set());
}

interface Ctx {
  parts: Map<string, Part>;
  catalog: Catalog;
  input: SolveInput;
  flagged: Set<string>;
}

function nodeHtml(id: string, ctx: Ctx): string {
  if (id === FAUCET_PART) {
    return `<div class="node node-end"><span class="node-kind">蛇口</span><span class="node-name">${esc(threadLabel(ctx.input.faucet))}</span></div>`;
  }
  if (id.startsWith("line:")) {
    const line = ctx.input.lines[Number(id.slice(5))];
    const name = line?.name ?? ctx.catalog.devices.find((d) => d.id === line?.kind)?.name ?? line?.kind ?? "器具";
    const inlet = line?.inlet ? `・入口 ${threadLabel(line.inlet)}` : "";
    return `<div class="node node-end"><span class="node-kind">つなぐ先</span><span class="node-name">${esc(name + inlet)}</span></div>`;
  }
  const part = ctx.parts.get(id);
  if (!part) return "";
  const c = ctx.catalog.parts.find((x) => x.id === part.partRef);
  const inlet = part.ports.find((x) => x.direction === "inlet");
  const outlets = part.ports.filter((x) => x.direction === "outlet");
  const ports = inlet
    ? `<span class="node-ports">${esc(threadLabel(inlet.thread))} → ${esc(outlets.map((o) => threadLabel(o.thread)).join("・"))}</span>`
    : "";
  const warn = ctx.flagged.has(id) ? `<span class="node-warn" title="指摘あり">!</span>` : "";
  const tag = c && !isConfirmed(c) ? `<span class="tag">${UNCONFIRMED}</span>` : "";
  return `<div class="node${ctx.flagged.has(id) ? " node-flagged" : ""}">${warn}<span class="node-name">${esc(c?.name ?? part.partRef)}</span>${tag}${ports}</div>`;
}

function treeHtml(n: TreeNode, ctx: Ctx): string {
  const self = nodeHtml(n.id, ctx);
  if (n.children.length === 0) return self;
  if (n.children.length === 1) return `${self}<div class="arrow" aria-hidden="true"></div>${treeHtml(n.children[0]!, ctx)}`;
  const cols = n.children.map((c) => `<div class="branch-col"><div class="arrow" aria-hidden="true"></div>${treeHtml(c, ctx)}</div>`).join("");
  return `${self}<div class="branch">${cols}</div>`;
}

export function diagramHtml(p: Proposal, catalog: Catalog, input: SolveInput): string {
  const flagged = new Set(p.findings.flatMap((f) => f.partIds));
  const ctx: Ctx = { parts: new Map(p.parts.map((x) => [x.id, x])), catalog, input, flagged };
  return `<div class="diagram" role="group" aria-label="部品のつながり（上が蛇口、下がつなぐ先）">${treeHtml(toTree(p), ctx)}</div>`;
}

// ---- 採点表 ----------------------------------------------------------------

export interface ScoreRow {
  label: string;
  penalty: number;
}

/** 減点の内訳 */
export function scoreRows(p: Proposal): ScoreRow[] {
  const rows: ScoreRow[] = [];
  for (const f of p.findings) rows.push({ label: f.message, penalty: f.penalty });
  rows.push({ label: `部品 ${p.parts.length}点`, penalty: p.parts.length * PENALTY.part });
  rows.push({ label: `接続 ${p.connections.length}か所`, penalty: p.connections.length * PENALTY.connection });
  return rows;
}

export function scoreTableHtml(p: Proposal): string {
  const rows = scoreRows(p)
    .map((r) => `<tr><td>${esc(r.label)}</td><td class="num">−${r.penalty}</td></tr>`)
    .join("");
  return `<table class="score"><thead><tr><th>減点の理由</th><th class="num">点</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td>減点の合計</td><td class="num">−${p.penalty}</td></tr><tr><td>点数（100 − 減点の合計。0 点が下限）</td><td class="num">${p.score}</td></tr></tfoot></table>`;
}

/** 点数の表示。0 点で止まっている案は、比べられるよう減点の合計も添える */
export const scoreLabel = (p: Proposal) => (p.score > 0 ? `${p.score}点` : `0点（減点 ${p.penalty}）`);

// ---- 全体 ------------------------------------------------------------------

const partNames = (p: Proposal, catalog: Catalog) =>
  p.parts.map((x) => catalog.parts.find((c) => c.id === x.partRef)?.name ?? x.partRef);

/** 2番目以降の案で、最初の案より点が低い主な理由 */
function lossReasons(p: Proposal, best: Proposal): string[] {
  const bestCodes = new Set(best.findings.map((f) => f.code));
  const own = p.findings.filter((f) => !bestCodes.has(f.code)).map((f) => f.message);
  if (p.parts.length > best.parts.length) own.push(`部品が${p.parts.length - best.parts.length}点多い`);
  return own;
}

export function resultHtml(proposals: Proposal[], catalog: Catalog, input: SolveInput): string {
  const [best, ...others] = proposals;
  if (!best) return `<p class="empty">つながる構成が見つかりませんでした。</p>`;
  const list = (p: Proposal) =>
    `<ol class="parts">${p.parts
      .map((x) => {
        const c = catalog.parts.find((y) => y.id === x.partRef);
        const tag = c && !isConfirmed(c) ? ` <span class="tag">${UNCONFIRMED}</span>` : "";
        return `<li>${esc(c?.name ?? x.partRef)}${tag}</li>`;
      })
      .join("")}</ol>`;
  const allConfirmed = (p: Proposal) =>
    p.parts.every((x) => {
      const c = catalog.parts.find((y) => y.id === x.partRef);
      return c === undefined || isConfirmed(c);
    });
  const unconfirmed = !allConfirmed(best)
    ? `<p class="hint">「${UNCONFIRMED}」の部品は、ねじの規格の組み合わせから自動で用意した形です。同じ形の商品が売られているかは確かめていません。見つからないときは、ほかの案も見てください。${
        others.some(allConfirmed) ? "「市販品の確認済みの部品だけ」の印がある案は、確かめてある部品だけで組めます。" : ""
      }</p>`
    : "";
  const otherHtml = others
    .map((p) => {
      const reasons = lossReasons(p, best);
      const safe = !allConfirmed(best) && allConfirmed(p) ? `<span class="tag tag-ok">市販品の確認済みの部品だけ</span> ` : "";
      return `<li><details><summary><span class="other-score">${scoreLabel(p)}</span> ${safe}${esc(partNames(p, catalog).join(" ＋ "))}</summary>${
        reasons.length ? `<ul class="reasons">${reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""
      }${diagramHtml(p, catalog, input)}${scoreTableHtml(p)}</details></li>`;
    })
    .join("");
  const notes = usageNotes(best, input, catalog)
    .map((n) => `<p class="note">${esc(n)}</p>`)
    .join("");
  const pressure = pressureNotes(best, catalog)
    .map((n) => `<li>${esc(n)}</li>`)
    .join("");
  return `
    <section class="card best" aria-labelledby="best-title">
      <h2 id="best-title">おすすめの構成 <span class="badge">${scoreLabel(best)}</span></h2>
      <p class="hint">点数は案どうしを比べるためのものです。部品が1点でも減点されるので、満点にはなりません。</p>
      <h3>用意する部品</h3>${list(best)}${unconfirmed}${notes}
      ${pressure ? `<h3>耐圧の確かめ方</h3><ul class="pressure">${pressure}</ul>` : ""}
      <h3>つなぎ方</h3>${diagramHtml(best, catalog, input)}
      <h3>採点</h3>${scoreTableHtml(best)}
    </section>
    ${others.length ? `<section class="card" aria-labelledby="others-title"><h2 id="others-title">ほかの案と、選ばなかった理由</h2><ul class="others">${otherHtml}</ul></section>` : ""}`;
}
