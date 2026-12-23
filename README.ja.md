# 実生（みしょう / Misho）

[![CI](https://github.com/pikuto1125-pixel/misho/actions/workflows/ci.yml/badge.svg)](https://github.com/pikuto1125-pixel/misho/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md)

**接ぎ木でなく、種から。**

[野鍛冶 — Nokaji](https://nokaji.jp/)（個人の仕事道具を打つ工房）の道具のひとつ。

実生（みしょう）とは、接ぎ木ではなく種から自力で育った木のこと。
誰かの台木（プラットフォーム）に接がれて手数料を払い続けるのではなく、
自分の種から、自分の根で育つ商売を。

実生は、日本の個人開発者が**自分の Stripe アカウントで**デジタル商品を直販するための、小さな店です。
商品ページ・カート・決済・ライセンスキー・ダウンロード・領収書と、日本で必要な法表記がそろっています。
Cloudflare Workers で動き、実行時の依存パッケージはありません。

![見本の店の画面。商品・カート・購入の流れ](docs/storefront.png)

## なぜ作ったか

「作る」は AI で一人でもできるようになりました。残った壁は「売る」です。

- **法律で決まった表記が要る。** 特定商取引法は、通信販売の事業者に、事業者名・価格・引渡時期・返品条件などの表示を義務づけています。支払い直前の画面にも表示が必要です。[Stripe もこのページを必須にしています](https://support.stripe.com/questions/how-to-create-and-display-a-commerce-disclosure-page?locale=ja-JP)。
- **自宅の住所を載せたくない。** 氏名・住所・電話番号は、「請求があれば遅滞なく開示する」措置をとり、そう表示すれば省略できます。実生はこの形を既定にしています。
- **領収書にも決まりがある。** インボイスの登録事業者は適格請求書を出し、未登録なら、それらしく見える書類を出してはいけません。

どれも「足りているか、いないか」で確かめられます。だから実生は、これらをテストと同じように機械で検査し、足りない間は店を開けません。

## いまあるページを調べる

実生で店を作っていなくても使えます。サイトのアドレスを渡すと、特商法表記のページを探して読み、特定商取引法と Stripe が求めている項目のうち、書かれていないものを挙げます。

```sh
npx github:pikuto1125-pixel/misho check https://example.com
```

Node.js 22.13 以上と Git が必要です。結果はこのように出ます。

```text
特定商取引法に基づく表記
https://example.com/law

❌ 見つからない 1 件
  電話番号（特定商取引法・Stripe）
    見つかりません
    書くこと: 連絡のつく番号。「請求があれば遅滞なく開示します」と書いて省略もできます

⚠️ 確認が必要 2 件
  販売価格（特定商取引法・Stripe）
    税込かどうかが書かれていません
  返品・キャンセル（特定商取引法・Stripe）
    商品に不備があった場合の扱いが読み取れません（Stripe は、商品に不備がある場合とない場合を分けて書くよう求めています）

✅ 書いてある 10 件
  …
```

- **実際によくある書き方を読み取ります。** 表・定義リスト・見出し・「項目名：内容」の行に対応しています。項目名の言い回しは、公開されている 400 以上の特商法ページで調整しました。
- **店のサービスで作ったページも読み取ります。** BASE・STORES・Shopify・カラーミーショップの、公開中の店 30 件で試しました。BASE は電話番号を画像で表示するので、番号が出ているかは目で確かめるよう促します。BASE と STORES の店では、Stripe だけが求める項目を外します。ほかの店で外したいときは `--no-stripe` を付けてください。
- **ファイルも調べられます。** 保存した HTML や、ブラウザでコピーした文章のファイルを渡してください（`-` で標準入力）。JavaScript で表示するページは、この方法で調べます。
- **CI に組み込めます。** 終了コードは、見つからない項目が無ければ 0、あれば 1、調べられなければ 2 です。`--json` で詳細を出します。
- **読むだけです。** 指定したアドレスと、そこからリンクされたページを数回開くだけで、結果はどこにも送りません。
- **見ているのは「書いてあるか」です。** 内容が事実か、条件が適法かは判断しません。機械で決めきれないものは、「見つからない」ではなく「確認が必要」と出します。

読み取りが間違っていたら、[教えてください](https://github.com/pikuto1125-pixel/misho/issues/new?template=checker_misread.yml)。1 件ずつテストにします。

## できること

| | |
|---|---|
| **商品ページ** | 設定ファイル 1 つで動く商品ページとカート。独自ドメインでも、既存サイトの `/store` 配下でも |
| **決済** | Stripe の決済画面（Checkout）。カードと、任意でコンビニ決済。買い切りと定期課金。カード情報はこのコードを通りません |
| **受け渡し** | 打ち間違いに気づけるチェック文字つきのライセンスキーと、期限・回数つきのダウンロードリンク |
| **領収書** | 購入日の日付で発行。登録事業者なら適格請求書の形式 |
| **法表記** | 特定商取引法に基づく表記・利用規約・プライバシーポリシーを生成。引渡時期や返品条件は支払い直前の画面にも表示 |
| **機械チェック** | 文書 21 項目・設定 12 項目。重大な不備があると店が起動しません |
| **AI エージェント向け** | 売上・注文・法対応（自分の店も、ほかのページも）を確認できる MCP サーバーと、対話で進めるセットアップ手順 |

## 試す

Node.js 22.13 以上が必要です。アカウント登録もインストールも要りません。

```sh
git clone https://github.com/pikuto1125-pixel/misho.git
cd misho
npm test         # 単体テストと結合テスト
npm run check    # 見本の店の設定を検査
npm run smoke    # 手元の Workers 実行環境で、購入の流れを通す（wrangler を取得します）
```

`npm run smoke` は、本物の Workers 実行環境を手元の DB とファイル置き場で起動し、署名つきの支払い通知を送って、ライセンスキー・ダウンロード・領収書まで通します。Stripe には接続しません。

検査が働くところを見るには、`worker/config.example.json` を写して価格を `1500.5`、`keyPrefix` を `SAMPLE` に変え、`npm run check -- 写したファイル` を実行してください。

## 店をつくる

Stripe と Cloudflare のアカウントが必要です。同じ手順の詳しい版が [skills/misho-setup/SKILL.md](skills/misho-setup/SKILL.md) にあります。

**1. 店の設定を書く。** `worker/config.example.json` を `worker/config.json` に写し、商品と事業者の情報を入れて、`npm run check` が合格するまで直します（このファイルは Git に含まれません）。

**2. 公開する。**

```sh
cd worker
cp wrangler.toml.example wrangler.toml
npx wrangler d1 create misho                      # 表示された database_id を wrangler.toml に書く
npx wrangler r2 bucket create misho-files
npx wrangler d1 migrations apply misho --remote   # 表を作る
npx wrangler r2 object put misho-files/products/guide.pdf --file=guide.pdf --remote
npx wrangler deploy
npx wrangler secret put DOWNLOAD_TOKEN_SECRET     # 16 文字以上のランダムな文字列
npx wrangler secret put STRIPE_SECRET_KEY         # 最初はテスト用のキー
npx wrangler secret put ADMIN_TOKEN               # 任意。MCP サーバー用
```

**3. Stripe とつなぐ。** Stripe のダッシュボードで、`https://<店の URL>/webhook/stripe` への Webhook を追加します。イベントは `checkout.session.completed` と `checkout.session.async_payment_succeeded`。ペイロードの形式は **Snapshot（スナップショット）** を選びます。Thin 形式には何が買われたかが入っていないため、実生は受け付けません。最後に、表示された署名シークレットを登録します。

```sh
npx wrangler secret put STRIPE_WEBHOOK_SECRET
```

これを登録するまで決済は始まりません（代金だけ受け取り、商品を渡せない状態を防ぐためです）。

**4. 自分で買ってみる。** テストカード `4242 4242 4242 4242` で購入し、ライセンスキー・ダウンロード・領収書・法表記 3 ページを確かめてから、本番のキーに切り替えます。

すでに動いている店の更新手順は [CHANGELOG.md](CHANGELOG.md) にあります。

## AI エージェントと使う

Codex・Claude Code などでこのリポジトリを開き、「`skills/misho-setup/SKILL.md` に沿って店を作りたい」と頼んでください。専門用語ではなく、商売の言葉で質問が来ます。

店が動き始めたら、MCP サーバーをつなぐと「今月の売上は？」「法表記は足りてる？」と聞けます。

<details>
<summary>Codex：<code>~/.codex/config.toml</code></summary>

```toml
[mcp_servers.misho]
command = "node"
args = ["/path/to/misho/mcp/src/server.js"]
env_vars = ["MISHO_ADMIN_TOKEN"]   # シェルの環境変数から渡す

[mcp_servers.misho.env]
MISHO_BASE_URL = "https://your-store.example.com"
MISHO_CONFIG = "/path/to/misho/worker/config.json"
```

</details>

<details>
<summary>Claude Code</summary>

```sh
claude mcp add \
  --env MISHO_BASE_URL=https://your-store.example.com \
  --env MISHO_ADMIN_TOKEN=your-admin-token \
  --env MISHO_CONFIG=/path/to/misho/worker/config.json \
  --transport stdio misho -- node /path/to/misho/mcp/src/server.js
```

</details>

## 機械チェックの中身

自分の店に対する検査です。文書の検査項目には、それぞれ「その記載をわざと消すと必ず検出される」ことを確かめるテストがあります。テストの無い項目があると、ビルドが失敗します。

| 項目 | 見ているもの | 出典 |
|---|---|---|
| T1–T6、P1–P5、K1–K3 | 利用規約・プライバシーポリシー・特商法表記の不足 | Stripe の審査に落ちた開発者が、自分の文書を見直した[公開記録](https://zero-webcreate.com/legal-guide/) |
| K4–K8 | デジタル商品の販売で必要な、法律上の表示事項 | [消費者庁 特定商取引法ガイド](https://www.no-trouble.caa.go.jp/what/mailorder/) |
| K9 | 運営統括責任者 | [Stripe の案内](https://support.stripe.com/questions/how-to-create-and-display-a-commerce-disclosure-page?locale=ja-JP) |
| P6 | Google アナリティクスを使うときの開示 | [Google アナリティクス利用規約](https://marketingplatform.google.com/about/analytics/terms/jp/) |
| C1–C12 | 支払いの後で初めて失敗する設定と、異議申立てやアカウント凍結の危険を上げる設定 | [Stripe の公式資料](https://docs.stripe.com/)とこのコード |

[いまあるページの検査](#いまあるページを調べる)は、この表のうち消費者庁のガイド・Stripe の案内・Google アナリティクス利用規約をもとにしています。同じ内容をいろいろな書き方のページにして、1 項目ずつ消すテストで確かめています。

「審査に必ず通る」とは言いません。本プロジェクトは法的助言を提供しません。

## できないこと

- **メールは送りません。** ライセンスキーとダウンロードは、支払い後に表示されるページで渡します。
- **期限の切れたダウンロードは、実生からは再発行できません。** 期限は購入から 24 時間です（`downloadTtlMs` で変更できます）。
- **定期課金は、最初の支払いだけを記録します。** 更新と解約は Stripe 側で扱い、実生には残りません。
- **返金や異議申立てがあっても、** ライセンスキーとダウンロードは止まりません。
- **カード明細の表記は、検査するだけで設定はしません。** Stripe のダッシュボードにも同じ表記を入れてください。
- **売上の集計は、1,000 件の注文まで**です。

## いまの状態

作者自身の店 [nokaji.jp/store](https://nokaji.jp/store/) で使っています。まだ若いプロジェクトで、設定の書き方は変わることがあります。更新の手順は CHANGELOG に書きます。

設計と判断は一人の人間が行い、コードは AI エージェントが書いています。だから、機械で確かめられることを重視しています。変更のたびに、3 つの Node.js でのテストと、Workers 実行環境での購入の流れを CI が通します。

## 参加する

いちばん助かるのは、Stripe の審査で実際に何を直すよう言われたかの情報です。[Issue](https://github.com/pikuto1125-pixel/misho/issues/new/choose) に日本語で書いてもらえれば、次の人のための検査項目になります。コードの変更は [CONTRIBUTING.md](CONTRIBUTING.md)、脆弱性の報告は [SECURITY.md](SECURITY.md) を見てください。

## ライセンス

[MIT](LICENSE)
