# Changelog

Versions follow [Semantic Versioning](https://semver.org/). Until 1.0, a minor version may change the config format; the upgrade steps are listed here.

## 0.3.0 (2026-12-23)

The checks can now be used without a Misho store. Nothing changes for an existing store, and there is nothing to do when upgrading from 0.2.0.

### Added

- `misho check <url>`: finds a site's 特定商取引法 disclosure page, reads it, and lists the items the law or Stripe asks for that are missing or need a look. Run it with `npx github:pikuto1125-pixel/misho check https://example.com`. It also reads saved HTML, copied text and standard input, and `--json` prints the details.
- A page in `check/` that does the same for text pasted into a browser, with nothing to install. The text never leaves the browser.
- A check that a site using Google Analytics says so in its privacy policy.
- `misho_check_page`, the same check in the MCP server, for an address or pasted text.
- The checker reads the pages of shops on BASE, STORES, Shopify and Color Me Shop. What only Stripe asks for is left out for shops on BASE and STORES, and can be left out for any other shop: `--no-stripe` on the command line, `stripe: false` in the MCP tool, a checkbox on the page.
- An issue form for pages the checker misreads.

## 0.2.0 (2026-12-23)

The first version with a storefront. It also fixes several cases where a customer could pay and not receive the order, or where a store could publish something untrue about itself.

### Upgrading from 0.1.0

1. If your disclosure page shows your name, address and phone number, make sure `legal.seller.disclosureMode` is set to `"full"`. Leaving it out used to mean `full` and now means `on_request`.
2. Run `npm run check -- worker/config.json` and fix every `major` finding. A store with products no longer starts without `legal`.
3. Update the database **before** you deploy. This is safe on a database created from the old `schema.sql`, and safe to repeat:

   ```sh
   cd worker
   npx wrangler d1 migrations apply <your database> --remote
   ```

4. Deploy, then open `/healthz`. It should report `"version":"0.2.0"`.
5. Make a test purchase, and look at the text above the pay button.

`worker/schema.sql` is gone; `worker/migrations/` replaces it. `legal.products`, `legal.brandName`, `legal.siteUrl` and `legal.descriptorSuffix` are no longer needed, because the store's own settings are used.

### Added

- A storefront at `/` with a cart, working on its own domain or under `/store` on an existing site. Its text, logo, links and images come from `storefront` in the config.
- Orders with several products. Each product gets its own licence key and downloads.
- `disclosureMode: "platform_substitute"`, which shows a platform's or virtual office's address and phone number in place of the seller's.
- Delivery and refund terms on the Stripe payment screen, as the Act on Specified Commercial Transactions requires for the last screen before an order.
- A disclosure of Google Analytics in the privacy policy whenever `storefront.gaId` is set, and a check for it.
- A check for the person responsible for operations, which Stripe asks for on the disclosure page. Set `legal.seller.responsiblePerson` to show it.
- Checks for settings that would only fail after a customer has paid: product and file IDs, licence key prefix, download limits, unregistered files, and subscriptions without a Stripe price or cancellation terms.
- `npm run check` for checking a config from the command line, and `npm run smoke` for a full purchase in the Workers runtime.
- Continuous integration, an English README, and contribution and security guides.

### Changed

- Leaving out `disclosureMode` now means `on_request` instead of `full`.
- `/healthz` reports the running version.
- Checkout answers `503` until both the Stripe key and the webhook secret are set.
- Convenience-store payments appear on the disclosure page when they are enabled, and are left out of a checkout they can't be used for (subscriptions, and totals outside ¥120–¥300,000).
- Development needs Node.js 22.13 or later.

### Fixed

- A store with products but no legal settings could sell without a disclosure page.
- If the database failed halfway through recording a paid order, Stripe's retry was treated as a duplicate and the customer never got the licence key or the download. A retry now fills in whatever is missing.
- Thin webhook events were accepted and ignored, so a paid order could disappear without an error. They are now rejected with an explanation.
- Receipts showed the day they were opened, not the day of purchase.
- Receipts and sales summaries followed later changes to a product's name and price. They now use what was recorded at purchase.

## 0.1.0 (2026-06-13)

First public version: Stripe Checkout, licence keys, signed download links, receipts, generated legal pages with a compliance gate, an MCP server and a setup guide.
