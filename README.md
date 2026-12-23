# Misho (実生)

[![CI](https://github.com/pikuto1125-pixel/misho/actions/workflows/ci.yml/badge.svg)](https://github.com/pikuto1125-pixel/misho/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[日本語](README.ja.md)

**Sell your own digital products in Japan from your own Stripe account, with the legally required pages generated and checked by machine before the store can open.**

Misho is a small store for one-person businesses. It gives you a product page with a cart, Stripe Checkout, licence keys, expiring download links, receipts, and the legal pages a seller in Japan has to publish. It runs on Cloudflare Workers and has no runtime dependencies.

![The example store: a product card, a cart and the steps of a purchase](docs/storefront.png)

## Why it exists

AI coding tools have made it realistic for one person to build something worth paying for. Selling it in Japan is still where it gets stuck:

- **The law requires a disclosure page.** Under the Act on Specified Commercial Transactions (特定商取引法), an online seller has to publish who they are, what things cost, when delivery happens and how refunds work. Part of it must also appear on the last screen before payment. [Stripe requires the page too](https://support.stripe.com/questions/how-to-create-and-display-a-commerce-disclosure-page).
- **That page can put your home address on the internet.** The law lets a seller leave out their name, address and phone number if they disclose them promptly on request. Misho uses that form by default.
- **Receipts have rules.** A seller registered under the invoice system (インボイス制度) issues qualified invoices. A seller who isn't registered must not hand out something that looks like one.

These requirements can be checked the way tests are checked. Misho does that, and refuses to start while something required is missing.

## Check a page you already have

You don't need a Misho store for this. Give the checker any site that sells in Japan; it finds the 特定商取引法 page, reads it, and lists what the law or Stripe asks for that isn't there:

```sh
npx github:pikuto1125-pixel/misho check https://example.com
```

You need Node.js 22.13 or later and Git. The report is in Japanese. This one says that the phone number is missing, that the price doesn't say whether it includes tax, and that the page doesn't say what happens when a product is defective:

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

- **It reads the layouts people really use:** tables, definition lists, headings, and plain `label: value` lines. The wording it recognises was tuned on more than 400 public disclosure pages.
- **It works on shop services too.** It was tried on 30 live shops on BASE, STORES, Shopify and Color Me Shop. BASE draws the phone number as an image, so the checker asks you to look at it yourself. On BASE and STORES it leaves out what only Stripe asks for; elsewhere, `--no-stripe` does the same.
- **It can read a file instead of a site.** Pass a saved HTML page or text you copied from the browser, or `-` for standard input. Pages drawn by JavaScript have to be checked this way.
- **It fits into CI.** The exit code is 0 when nothing is missing, 1 when something is, and 2 when the page couldn't be checked. `--json` prints the details.
- **It only reads.** It opens the address you give and at most a few pages linked from it, and sends nothing anywhere else.
- **It checks what is written, not whether it is true or lawful.** Anything a machine can't settle is marked "needs a look" instead of "missing".

If it misreads your page, [tell us](https://github.com/pikuto1125-pixel/misho/issues/new?template=checker_misread.yml). Each report becomes a test.

## What you get

| | |
|---|---|
| **Storefront** | A product page and cart driven by one config file, on its own domain or under `/store` on a site you already have |
| **Payments** | Stripe-hosted Checkout with cards and, optionally, convenience-store (konbini) payments. One-time purchases and subscriptions. Card details never reach this code |
| **Delivery** | Licence keys with a check character, and signed download links that expire and have a per-file limit |
| **Receipts** | Dated on the day of purchase, in qualified-invoice format if you are registered |
| **Legal pages** | The 特定商取引法 disclosure, terms of service and privacy policy, plus the delivery and refund terms on the payment screen |
| **Checks** | 21 checks on the documents and 12 on the configuration. Serious problems stop the store from starting |
| **Agent tools** | An MCP server for sales, orders and compliance checks (your own store or any page), and a setup guide written for coding agents |

Everything a customer sees is in Japanese.

## Try it

You need Node.js 22.13 or later. There are no accounts to create and nothing to install:

```sh
git clone https://github.com/pikuto1125-pixel/misho.git
cd misho
npm test         # unit and integration tests
npm run check    # check the example store's configuration
npm run smoke    # run a purchase in the local Workers runtime (downloads wrangler)
```

`npm run smoke` starts the real Workers runtime with a local database and file storage, sends it a signed payment notification, and follows the order to the licence key, the download and the receipt. It never contacts Stripe.

To see a check fail, copy `worker/config.example.json`, set a price to `1500.5` and `keyPrefix` to `SAMPLE`, and run `npm run check -- your-copy.json`.

## Set up a store

You need a Stripe account and a Cloudflare account. [skills/misho-setup/SKILL.md](skills/misho-setup/SKILL.md) covers the same steps in more detail, in Japanese.

**1. Describe the store.** Copy `worker/config.example.json` to `worker/config.json`, fill in your products and seller details, and run `npm run check` until it passes. The file is ignored by Git.

**2. Deploy.**

```sh
cd worker
cp wrangler.toml.example wrangler.toml
npx wrangler d1 create misho                      # copy the database_id into wrangler.toml
npx wrangler r2 bucket create misho-files
npx wrangler d1 migrations apply misho --remote   # create the tables
npx wrangler r2 object put misho-files/products/guide.pdf --file=guide.pdf --remote
npx wrangler deploy
npx wrangler secret put DOWNLOAD_TOKEN_SECRET     # random, at least 16 characters
npx wrangler secret put STRIPE_SECRET_KEY         # start with a test key
npx wrangler secret put ADMIN_TOKEN               # optional, for the MCP server
```

**3. Connect Stripe.** In the Stripe Dashboard, add a webhook endpoint for `https://<your store>/webhook/stripe` with the events `checkout.session.completed` and `checkout.session.async_payment_succeeded`. Choose the **Snapshot** payload format: Thin events don't say what was bought, so Misho rejects them. Then save the signing secret:

```sh
npx wrangler secret put STRIPE_WEBHOOK_SECRET
```

Checkout stays closed until this is set, so nobody can pay for an order the store can't record.

**4. Buy something yourself** with the test card `4242 4242 4242 4242`. Check the licence key, the download, the receipt and the three legal pages before you switch to live keys.

To upgrade an existing store, follow the steps in the [changelog](CHANGELOG.md).

## Use it with a coding agent

Open the repository in Codex, Claude Code or another agent and ask it to follow `skills/misho-setup/SKILL.md`. The guide is written so that the agent asks you about your business, not about infrastructure.

Once the store is running, the MCP server answers questions such as "How much did we sell this month?" and "Are the legal pages still complete?"

<details>
<summary>Codex: <code>~/.codex/config.toml</code></summary>

```toml
[mcp_servers.misho]
command = "node"
args = ["/path/to/misho/mcp/src/server.js"]
env_vars = ["MISHO_ADMIN_TOKEN"]   # forwarded from your shell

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

## How the checks work

These are the checks on a Misho store. Every document check has a test that removes the wording it looks for and confirms that the gap is caught. A check without such a test fails the build.

| Checks | What they cover | Where they come from |
|---|---|---|
| T1–T6, P1–P5, K1–K3 | Gaps in the terms, privacy policy and disclosure page | [A published account](https://zero-webcreate.com/legal-guide/) by a developer who failed Stripe's review and then audited their own pages |
| K4–K8 | Items the law requires from a seller of digital goods | [Consumer Affairs Agency guide](https://www.no-trouble.caa.go.jp/what/mailorder/) |
| K9 | The person responsible for operations | [Stripe's guide to the disclosure page](https://support.stripe.com/questions/how-to-create-and-display-a-commerce-disclosure-page) |
| P6 | Disclosure of Google Analytics, when it is switched on | [Google Analytics terms](https://marketingplatform.google.com/about/analytics/terms/us/) |
| C1–C12 | Settings that would fail only after a customer has paid, and settings that raise the risk of disputes or a frozen account | [Stripe documentation](https://docs.stripe.com/) and this code |

The [page checker](#check-a-page-you-already-have) uses the Consumer Affairs Agency guide, Stripe's guide and the Google Analytics terms from this table. Its tests write the same page in many layouts and remove one item at a time.

Passing the checks is not legal advice, and it doesn't guarantee that Stripe will approve an account.

## What it doesn't do

- **It sends no email.** Buyers get their licence key and downloads on the page they land on after paying.
- **Expired downloads can't be reissued** from Misho. Links last 24 hours from purchase unless you change `downloadTtlMs`.
- **Subscriptions stop at the first payment.** Renewals and cancellations are handled in Stripe and aren't recorded here.
- **Refunds and disputes don't revoke** a licence key or a download.
- **The card statement name is checked, not set.** Enter the same name in the Stripe Dashboard.
- **The sales summary reads up to 1,000 orders.**

## Project status

Misho runs the maintainer's own store at [nokaji.jp/store](https://nokaji.jp/store/). It is young, and the config format may still change; the changelog says how to upgrade.

One person designs and directs the project, and AI coding agents write the code. That is why it relies on checks a machine can run: CI runs the tests on three Node.js versions and a complete purchase in the Workers runtime for every change.

## Contributing

The most useful thing you can bring is what a real Stripe review asked you to change. [Open an issue](https://github.com/pikuto1125-pixel/misho/issues/new/choose) in Japanese or English and it can become a check for the next person. See [CONTRIBUTING.md](CONTRIBUTING.md) for code changes and [SECURITY.md](SECURITY.md) for security problems.

## License

[MIT](LICENSE)
