# Contributing

Issues and pull requests are welcome in Japanese or English. 日本語で大丈夫です。

## Share what a review told you

If Stripe asked you to change something on your site, please [open a review feedback issue](https://github.com/pikuto1125-pixel/misho/issues/new?template=review_feedback.yml). You don't need to write code. Leave out your name, address and account ID.

## Tell us about a page the checker misread

If `misho check` says something is missing when it's there, or misses a gap, [open a misread report](https://github.com/pikuto1125-pixel/misho/issues/new?template=checker_misread.yml). The wording of the label and how the page is laid out are enough; you don't have to name the site.

## Change the code

You need Node.js 22.13 or later. There is nothing to install.

```sh
npm test         # fast; run it often
npm run check    # the example config must stay free of findings
npm run smoke    # a purchase in the Workers runtime; run it when core/ or worker/ changes
```

Some things to know before you start:

- **No runtime dependencies.** The store handles payments, so it stays small enough to read. Please don't add packages.
- **For a bug, write the failing test first.** Then fix it.
- **Don't loosen a check to make something pass.** If a check is wrong, say why in the pull request and cite the source.
- **Comments and customer-facing text are in Japanese.** Documentation is in English and Japanese; if you can only write one, the maintainer will add the other.

### Add a compliance check

1. Add it to `core/legal/checklist.js`. Name the law, guideline or Stripe page it comes from in the header comment.
2. Make the generator in `core/legal/templates.js` produce the required wording.
3. Add a mutation to `core/test/legal.test.js` that removes the wording. The tests fail if a check has no mutation.
4. Add the source to the table in both READMEs.

### Change the page checker

The items are in `core/legal/disclosure.js`. Reproduce the misread in `core/test/disclosure.test.js` first, with an invented page. Pages laid out by a shop service such as BASE go in `core/test/shops.test.js`. Items are "missing" only when that is certain, and "needs a look" when a person has to decide.

### Change the database

Add a new numbered file to `worker/migrations/`. Never edit one that has been released, and only add to the schema: stores are upgraded while they are open. `worker/test/migrations.test.js` checks that existing orders survive.

## Use an AI agent

That is how most of this project is written. Point it at [AGENTS.md](AGENTS.md), read what it wrote, and say in the pull request what you checked yourself.

## Legal note

Misho generates documents and checks them for missing items. It doesn't give legal advice, and contributions shouldn't promise that a store will pass a review.
