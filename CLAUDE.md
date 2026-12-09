# Plumbing LLM

蛇口まわりの分岐・自動弁の部品構成を、無駄を指摘しながら提案するツール。計画と合格テストは `docs/PLAN.md`。

## 判断とその理由

- 構成を決めるのはソルバー（決定的なコード）。LLM に構成を生成させるコードは書かない。水漏れという実害があり、LLM の自己評価は当てにならないため
- LLM の役割は、前提の聞き取り・結果の説明・品番の検索だけ
- 示すのは規格同士の最適なつなぎ方で、具体的な商品ではない。部品は品番ではなく抽象部品（ねじ規格・呼び径）で扱う。品番や価格は変わるが、規格は変わらないため。実際の商品を探すのは、MCP を使うクラウドの LLM の役目
- 変換ジョイント（入口1つ・出口1つの継手）は、ねじ規格の表から型を自動で用意し、市販品が未確認の印（`origin: generated`）を付けて使う（2026-12-09 利用者の決定）。部品を1点ずつ網羅するより、つなぎ方の最適化に集中するため。同じ減点なら一覧の部品を先に出し、採点は変えない。分岐・弁・特殊な部品だけを `data/parts.yaml` に手で載せる
- 型の「確認済み」は、メーカーの資料で同じ形の商品を確かめた裏付け（`data/evidence.yaml`：メーカー・出典 URL・ねじの文言・確かめた日）で決める（2026-12-09 利用者の決定）。カタログの丸ごと収集や EC の API は使わない（メーカーは PDF を配らず自動取得を断る所もあり、EC の API は仕様が自由記述で価格も入るため）。提案に出る型から、AI の検索結果やメーカーの図面を自分で確かめて足していく。どの案にも未確認の部品が入るときは、確認済みの部品だけで組める一番良い案を1つ足す
- 耐圧は商品ごとに違うので、ソルバーは値を決めない。JIS などの規格が使用圧力を定めている部品だけ、規格の番号・値・出典 URL を書く（商品の仕様からは取らない）。決まらない部品は、商品を探す側がメーカーの仕様で確かめる。耐圧は採点に使わない（2026-12-09 利用者の決定）
- 対象は蛇口の吐水口より下流だけ。給水装置側の構成は出さない
- EC サイトのスクレイピングや価格の自動取得はしない（規約のため）
- 公開しても従量課金が起きない構成にする。Cloudflare は無料プランでカード未登録のまま使い、上限を超えたら止まるだけにする。有料のサービスや、超過分が課金される設定は使わない（利用者が思わぬ請求を避けたいため）
- そのため 1 回の計算は Workers 無料枠の CPU 10ms に収める。ソルバーを変えたら `tests/unit/solver.test.ts` の計算時間のテストで確かめる（部品を数百点に増やした試験用の一覧 `tests/unit/support/large-catalog.ts` でも測る）

## 技術

TypeScript / Vitest / Zod / Cloudflare Workers（Web 画面とリモート MCP サーバー）。部品データは `data/*.yaml` が唯一の正。

## コマンド

- `npm test`：単体テスト（`tests/unit/`）。常に緑を保つ
- `npm run test:acceptance`：合格テスト A〜C（`tests/acceptance/`）。フェーズ2で全件通過。以後は常に緑を保つ
- `npm run test:all`：両方
- `npm run typecheck`：型検査

- `npm run validate:data`：部品データ（`data/*.yaml`）の検証だけを走らせる。`npm test` にも含まれる

- `npm run dev`：Workers をこの機械で動かす（`http://localhost:8787/mcp` が MCP の接続先）
- `npm run deploy`：Cloudflare に公開する。ログイン（`npx wrangler login`）は人間が行う

- `node scripts/mcp-client-test/run.mjs`：公開中の MCP を Gemini（Antigravity CLI、Google AI Pro の定額の枠）に使わせて、相談の会話 T1〜T6 を流す。合否は `docs/mcp-client-test.md` の正解表と人が見比べる。AI クレジットの超過利用（従量課金）は切ったまま使う

- `npm run build:web`：Web 画面の JavaScript（`public/app.js`、Git には入れない）を作る。`dev` / `deploy` のときは自動で走る

Web 画面は `public/`（HTML・CSS）と `src/web/`（表示は `view.ts`、計算はブラウザ内で `solve-core.ts` を呼ぶ）。ブラウザには zod と yaml を入れない：部品データはビルド時に検査して JSON で埋め込み（`scripts/build-web.mjs`）、計算の本体 `src/solve-core.ts`・`src/lint.ts` は schema から型だけを読む。サーバーでは計算しない。公開先は https://plumbing-llm.kakinymax.workers.dev （MCP は `/mcp`）。

MCP サーバーは `src/mcp/server.ts`（ツール4つ）、Workers の入口は `src/worker.ts`。状態を持たないモードで、リクエストごとにサーバーを作る。

部品データは `data/threads.yaml`（規格とつながる組み合わせ）、`data/parts.yaml`（手で載せる抽象部品。変換ジョイントの型は読み込み時に `src/catalog/generic.ts` が足す）、`data/devices.yaml`（つなぐ先の器具と受け口。入力の `lines[].kind` はこの id）、`data/faucets.yaml`（起点の蛇口と見分け方）、`data/evidence.yaml`（市販品の裏付け。確認済みかの判定は `src/catalog/confirmed.ts`）。画面と MCP の選択肢はこの2つから作る。形は `src/catalog/schema.ts`、ファイルをまたいだ検査は `src/catalog/parse.ts`。

合格テストはソルバーの採点を信用せず、構成の形だけで判定する（`tests/acceptance/helpers.ts`）。ソルバーの入出力は `src/schema.ts`、経路探索は `src/solve-core.ts`（ねじの形をたどる最短経路の探索。入力の検査は `src/solver.ts`）、無駄チェックと採点（減点の重み `PENALTY`）は `src/lint.ts`。耐圧の確かめ方の文は `src/pressure.ts`（画面と MCP で共通）。

## Gemini（`agy -p`）への任せ方

- 任せてよいのは、MCP の外部試験と、量の多い資料を読む作業（出典候補の調査、長い文書の要約、レビューの下見）だけ。1回ずつの単発実行に限る。自動の繰り返しや、エラー時のやり直しはしない。エラーや利用上限が出たら止めて人に知らせる
- 実行はリポジトリの外の空のフォルダで行う（資料はコピーして置く）。`--sandbox` でもフォルダ内のシェルコマンドは動くため
- 個人情報・秘密情報・認証情報（`.env`、トークン、鍵など）は、隔離フォルダにも置かず、依頼文にも入れない
- 出力は `--json-schema`（最終応答の形を JSON スキーマで固定するフラグ。`agy --help` にあり、2026-12-09 の試験で動作を確認）で短い要約に絞り、詳しい結果はフォルダ内のファイルに書かせる。長い生ログは会話に読み込まない
- 依頼文では出力の形を細かく指定し、「元の資料や道具の結果にない助言・推測は書き足さない」と明記する（この指定で、形式の違反も書き足しもなくなった）
- 時間制限（`--print-timeout`）は余裕を持たせる。資料の整理など重い作業は1回で3分ほどかかる（試験では166秒）ため、600秒以上にする
- Gemini の答えは正としない。数値・品番・耐圧は、コードで突き合わせるか出典を自分で開いて確かめてから使う。`data/*.yaml` への記入は Claude が行う
- リポジトリの編集、設計の判断、1分以内で済む作業は任せない
- 超過利用（AI クレジット）はオフのまま。API キーや有料の Google Cloud は使わない

## 人間を呼ぶとき

アカウント作成・ログイン認証・claude.ai の設定変更・実物の採寸・公開の判断が必要なとき。合格テスト（`tests/acceptance/`）の期待結果を変えたいとき。それ以外は自分で進めてよい。
