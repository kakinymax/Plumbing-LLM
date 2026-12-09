# 部品データへの協力

この道具の提案の良し悪しは、部品データ（`data/*.yaml`）で決まります。足りない部品や、規格で決まる耐圧（JIS など）を教えてもらえると助かります。

## Issue で知らせる（おすすめ）

コードや YAML を書かなくてもかまいません。

- [部品の追加・耐圧の出典](../../issues/new?template=part-request.yml)
- [提案がおかしい](../../issues/new?template=bad-proposal.yml)

## 自分で直す場合

### 部品を足す

`data/parts.yaml` に1件足します。入口1つ・出口1つの変換ジョイント（変換継手・径違い継手・ニップル・ソケット・ホース口など）は、ねじ規格の組み合わせから型を自動で用意しているので、足す必要はありません。同じ形の市販品をメーカーの資料で確かめたら、`data/evidence.yaml` に出典（メーカー・商品・URL・ねじの文言・確かめた日）を足すと「未確認」の印が外れます。分岐・弁・特殊な部品を足してください。

```yaml
- id: ad_g34_quick                 # 英小文字・数字・_ だけ。重複しないこと
  name: ネジ付ニップル（G3/4 めねじ → ワンタッチ）
  category: adapter                # 種類（下の表）
  ports:                           # 入口はちょうど1つ、出口は1つ以上
    - { id: in, direction: inlet, thread: { standard: G, gender: female, nominalSize: "3/4" } }
    - { id: out, direction: outlet, thread: { standard: hose_quick, gender: male, nominalSize: std } }
  pressure: null                   # 規格で耐圧が決まらなければ null（下の「耐圧を書く」）
  traits: []                       # rotating / barb_band / manual_valve
```

| category | 種類 | 決まり |
| --- | --- | --- |
| `faucet_connector` | 蛇口継手 | 入口は W26 |
| `adapter` | 変換継手 | 出口1つ、規格が入口と違う |
| `coupling` | ニップル・ソケット | 出口1つ、規格・呼び径が入口と同じ |
| `reducer` | 径違い継手 | 出口1つ、呼び径が入口と違う |
| `tee` | チーズ | 出口2つ |
| `diverter_valve` | 切替弁 | 出口2つ、`manual_valve` を付ける |
| `shutoff_valve` | 止水弁 | 出口1つ |
| `solenoid_valve` | 電磁弁 | 出口1つ。手持ちの自動弁を使う前提なので、提案には使わない |
| `hose_connector` | ホース接続 | 出口1つ |

使えるねじの規格と呼び径は `data/threads.yaml` にあります。

### つなぐ先（器具）を足す

`data/devices.yaml` に1件足すと、画面と MCP の選択肢に出ます。

```yaml
- id: solenoid_rc14                # 英小文字・数字・_ だけ。入力の lines[].kind に使う
  name: 工業用の電磁弁（Rc1/4 めねじ、手持ち）
  inlets:                          # 器具の受け口。どれか1つにつながればよい
    - { standard: Rc, gender: female, nominalSize: "1/4" }
  traits: [stops_flow]             # 器具が水を出し止めするなら stops_flow（その器具までは常に水圧がかかる）
  note: 利用者に見せる注意（任意）
```

### 蛇口を足す

`data/faucets.yaml` に1件足します。`identify` は、知識のない人が見分けられるように書きます。

```yaml
- id: garden_g12
  name: 先端にねじが切ってある横水栓・細め（G1/2）
  outlet: { standard: G, gender: male, nominalSize: "1/2" }   # 吐水口はおねじ
  identify: 先端のねじの山の外側の太さ（直径）が約21mm。
```

### 耐圧を書く

この道具は商品ではなく規格を扱うので、耐圧は JIS などの規格が使用圧力を定めている部品だけに書きます。規格の番号・値・出典の URL をそろえてください。商品の仕様ページの値は書きません（耐圧は商品ごとに違うため）。

```yaml
  pressure: { standard: "JIS B 0000", maxMPa: 1.0, source: "https://example.com/standard" }
```

規格で決まらない部品は `pressure: null` のままにします。耐圧は採点に使わず、画面と MCP で「商品を選ぶときにメーカーの仕様で確かめる」と案内します。

### 守ること

- 品番・価格・通販サイトのページは入れません（変わりやすく、規約の問題もあるため）
- 蛇口より上流（給水装置）の部品は入れません
- 確かめてから出してください：

```bash
npm run validate:data    # 部品データの検査
npm run test:all         # 全テスト（合格テスト A〜C を含む）
```

合格テスト（`tests/acceptance/`）の期待結果は変えないでください。変える必要があると思ったら、Issue で相談してください。
