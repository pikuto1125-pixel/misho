# Working on Misho

Misho is a small store for selling digital products in Japan: Stripe Checkout, licence keys, downloads, receipts, and legal pages that are checked by machine. Real money and legal pages depend on it, so correctness comes before speed.

## Commands

```sh
npm test         # all unit and integration tests, no install needed (Node.js 22.13+)
npm run check    # check worker/config.json, or the example config if there is none
npm run smoke    # a full purchase in the Workers runtime, with local D1 and R2
```

Run `npm test` before you finish. Run `npm run smoke` as well if you changed `core/` or `worker/`.

## Layout

- `core/src/`: checkout parameters, webhook handling, licence keys, download tokens, receipts. Pure functions, no Cloudflare APIs.
- `core/legal/`: document templates, the checklist, and the config they read.
- `worker/src/app.js`: routes. Everything outside is passed in, so tests use an in-memory store.
- `worker/src/storefront.js`: the product page. `worker/src/d1store.js`: the database adapter.
- `worker/migrations/`: the database schema.
- `mcp/`: the MCP server. `skills/misho-setup/`: the setup guide agents follow for a seller.

## Rules

- Add no dependencies.
- Reproduce a bug with a failing test before you fix it.
- Fail closed. If a payment, signature, product or amount can't be confirmed, record it and give nothing away.
- Webhooks arrive more than once and can stop halfway. Every step after a payment must be safe to repeat.
- Amounts are integers in yen. Never use floating point for money.
- Catch a bad setting when the store starts, not after a customer has paid. Add a check in `lintSellerConfig`.
- A compliance check needs a named source and a mutation test. Never weaken one to get a green build.
- `MemoryStore` and `D1Store` must behave the same. Change both.
- Never edit a migration that has been released.
- Escape every configured value that goes into HTML.
- Comments and customer-facing text are in Japanese. When you change behaviour, update both READMEs and the changelog.

## Leave alone

- `worker/config.json`, `worker/wrangler.toml` and `worker/.dev.vars` belong to the person running a store. Don't overwrite, print or commit them.
- Don't call Stripe or deploy unless you were asked to.
- Don't write that Misho guarantees approval or replaces legal advice.
