# Security

## Report a problem

Please report it privately through [GitHub's private vulnerability reporting](https://github.com/pikuto1125-pixel/misho/security/advisories/new). Don't open a public issue. 日本語でも書けます。

Include what an attacker could do, the steps to reproduce it, and the version (`/healthz` shows it). Please don't include real API keys or customer data, and don't test against a store that isn't yours.

One person maintains this project, so a reply can take a few days.

## Supported versions

Fixes go into the latest release.

## What matters most

- Getting a licence key or a download without paying
- Forging or replaying a payment notification
- Reading someone else's order, email address or licence key
- Reaching the admin API without its token
- Running script in a customer's browser through a store's configuration or an order

Card details are entered on Stripe's own page and never reach Misho. Report problems with Stripe itself to [Stripe's own program](https://hackerone.com/stripe).
