// カート（複数商品まとめ買い）コアの TDD。
// 既存の単一商品パス（checkout.test.js / webhook.test.js）は不変で緑のまま、
// ここでは「1セッション N 商品」の符号化（checkout）と復号（webhook）を固める。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCartCheckoutSessionParams } from '../src/checkout.js';
import { handleStripeEvent } from '../src/webhook.js';
import { MemoryStore } from '../src/store.js';
import { validateLicenseKey } from '../src/keygen.js';

const config = {
  baseUrl: 'https://nokaji.jp/store',
  keyPrefix: 'PACK',
  maxDownloads: 5,
  products: {
    a: { name: '商品A', amountJpy: 1500, files: [{ id: 'a_pdf' }], license: true },
    b: { name: '商品B', amountJpy: 2000, files: [{ id: 'b_pdf' }], license: true },
    c: { name: '商品C', amountJpy: 1500, files: [{ id: 'c_pdf' }], license: true },
  },
};

// ---- checkout: カート → 1 セッションに N line_items ----

test('カート checkout: 複数商品で N line_items・metadata.productIds(CSV)・先頭 productId(後方互換)', () => {
  const p = buildCartCheckoutSessionParams({
    items: [{ id: 'a', name: '商品A', amountJpy: 1500 }, { id: 'b', name: '商品B', amountJpy: 2000 }],
    config,
  });
  assert.equal(p.mode, 'payment');
  assert.equal(p.locale, 'ja');
  assert.equal(p.line_items.length, 2);
  assert.equal(p.line_items[0].price_data.unit_amount, 1500);
  assert.equal(p.line_items[1].price_data.unit_amount, 2000);
  assert.equal(p.metadata.productIds, 'a,b');
  assert.equal(p.metadata.productId, 'a');
  assert.ok(p.success_url.includes('{CHECKOUT_SESSION_ID}'));
});

test('カート checkout: 単品でも line_items 1・CSV 1件（直接購入と等価）', () => {
  const p = buildCartCheckoutSessionParams({ items: [{ id: 'a', name: '商品A', amountJpy: 1500 }], config });
  assert.equal(p.line_items.length, 1);
  assert.equal(p.metadata.productIds, 'a');
  assert.equal(p.metadata.productId, 'a');
});

test('カート checkout: 空 items は拒否', () => {
  assert.throws(() => buildCartCheckoutSessionParams({ items: [], config }));
});

test('カート checkout: stripePriceId 商品も混在可', () => {
  const p = buildCartCheckoutSessionParams({
    items: [{ id: 'a', name: '商品A', amountJpy: 1500 }, { id: 'x', stripePriceId: 'price_x' }],
    config,
  });
  assert.deepEqual(p.line_items[1], { price: 'price_x', quantity: 1 });
  assert.equal(p.metadata.productIds, 'a,x');
});

test('カート checkout: 非整数 JPY は拒否', () => {
  assert.throws(() => buildCartCheckoutSessionParams({ items: [{ id: 'a', name: 'A', amountJpy: 1500.5 }], config }));
});

// ---- webhook: 複数 productIds → 1 注文・商品ごと license・file 毎 grant ----

function makeSession(over = {}) {
  return {
    id: over.id ?? `cs_${Math.random().toString(36).slice(2)}`,
    payment_status: 'paid',
    amount_total: 3500,
    currency: 'jpy',
    customer_details: { email: 'b@example.com' },
    metadata: { productIds: 'a,b' },
    ...over,
  };
}
const ev = (type, session) => ({ id: `evt_${Math.random().toString(36).slice(2)}`, type, data: { object: session } });

test('webhook multi: 1 注文・商品ごとに検証可能な license・file 毎に DL grant', async () => {
  const store = new MemoryStore();
  const r = await handleStripeEvent(ev('checkout.session.completed', makeSession()), { store, config });
  assert.equal(r.created, true);
  assert.equal(r.order.amountTotal, 3500);
  const items = await store.getOrderItems(r.order.id);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((i) => i.productId).sort(), ['a', 'b']);
  for (const it of items) assert.equal(validateLicenseKey(it.licenseKey), true);
  assert.equal((await store.consumeDownload(r.order.id, 'a_pdf')).ok, true);
  assert.equal((await store.consumeDownload(r.order.id, 'b_pdf')).ok, true);
});

test('webhook multi: 二重配送は冪等（注文 1・items 重複なし）', async () => {
  const store = new MemoryStore();
  const s = makeSession({ id: 'cs_dup_multi' });
  const r1 = await handleStripeEvent(ev('checkout.session.completed', s), { store, config });
  const r2 = await handleStripeEvent(ev('checkout.session.completed', s), { store, config });
  assert.equal(r1.created, true);
  assert.equal(r2.duplicate, true);
  assert.equal(store.orders.size, 1);
  assert.equal((await store.getOrderItems(r1.order.id)).length, 2);
});

test('webhook multi: productIds に未知 id が混入したら全体 orphan（fail-closed）', async () => {
  const store = new MemoryStore();
  const r = await handleStripeEvent(
    ev('checkout.session.completed', makeSession({ metadata: { productIds: 'a,zzz' } })),
    { store, config }
  );
  assert.equal(r.orphan, true);
  assert.equal(store.orders.size, 0);
});

test('webhook multi: 重複 id は 1 件に正規化', async () => {
  const store = new MemoryStore();
  const r = await handleStripeEvent(
    ev('checkout.session.completed', makeSession({ metadata: { productIds: 'a,a' }, amount_total: 1500 })),
    { store, config }
  );
  assert.equal(r.created, true);
  assert.equal((await store.getOrderItems(r.order.id)).length, 1);
});

test('webhook multi: license:false 商品は鍵なしで item 記録', async () => {
  const store = new MemoryStore();
  const cfg = {
    ...config,
    products: { ...config.products, d: { name: '商品D', amountJpy: 500, files: [{ id: 'd_pdf' }], license: false } },
  };
  const r = await handleStripeEvent(
    ev('checkout.session.completed', makeSession({ metadata: { productIds: 'a,d' }, amount_total: 2000 })),
    { store, config: cfg }
  );
  assert.equal(r.created, true);
  const items = await store.getOrderItems(r.order.id);
  assert.equal(items.find((i) => i.productId === 'd').licenseKey, null);
  assert.equal(validateLicenseKey(items.find((i) => i.productId === 'a').licenseKey), true);
});

test('webhook multi: 非整数 amount_total は拒否（JPY ゼロ小数ガード）', async () => {
  const store = new MemoryStore();
  const r = await handleStripeEvent(
    ev('checkout.session.completed', makeSession({ amount_total: 3500.5 })),
    { store, config }
  );
  assert.equal(r.orphan, true);
  assert.equal(store.orders.size, 0);
});
