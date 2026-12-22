// カート（複数商品まとめ買い）の worker 統合テスト。
// (A) D1Store の order_items パリティ (B) /api/checkout の productIds 受付
// (C) 複数 webhook → /api/order(products[]) / /thanks(複数DL+鍵) / /receipt(複数明細) を実経路で固める。
// 既存の単一商品テスト（app.test.js / d1store.integration.test.js）は不変で緑のまま。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './support/d1.js';
import { D1Store } from '../src/d1store.js';
import { MemoryStore } from '../../core/src/store.js';
import { createApp } from '../src/app.js';
import { signStripePayload } from '../../core/src/webhook.js';

const SECRETS = {
  stripeSecretKey: 'sk_test_dummy',
  stripeWebhookSecret: 'whsec_test_0123456789',
  downloadTokenSecret: 'dl-secret-0123456789abcdef',
};
const LEGAL = {
  brandName: '野鍛冶（Nokaji）',
  siteUrl: 'https://store.test',
  contactEmail: 'hello@store.test',
  descriptorSuffix: 'NOKAJI',
  seller: { disclosureMode: 'on_request', invoice: { qualified: false } },
  environment: ['モダンブラウザ'],
  ai: { usesExternalAI: false, generatedContent: true },
  products: { a: { name: '商品A', amountJpy: 1500 }, b: { name: '商品B', amountJpy: 2000 } },
};
const CONFIG = {
  brandName: '野鍛冶（Nokaji）',
  baseUrl: 'https://store.test',
  descriptorSuffix: 'NOKAJI',
  keyPrefix: 'PACK',
  maxDownloads: 2,
  products: {
    a: { name: '商品A', amountJpy: 1500, license: true, files: [{ id: 'a_pdf', filename: 'a.pdf' }] },
    b: { name: '商品B', amountJpy: 2000, license: true, files: [{ id: 'b_pdf', filename: 'b.pdf' }] },
  },
  legal: LEGAL,
};
function makeFiles() {
  return {
    async get(fileId) {
      if (fileId === 'a_pdf') return { body: 'ABYTES', contentType: 'application/pdf', filename: 'a.pdf' };
      if (fileId === 'b_pdf') return { body: 'BBYTES', contentType: 'application/pdf', filename: 'b.pdf' };
      return null;
    },
  };
}
function cartSession(over = {}) {
  return {
    id: over.id ?? 'cs_cart1',
    payment_status: 'paid',
    amount_total: 3500,
    currency: 'jpy',
    customer_details: { email: 'buyer@example.com' },
    metadata: { productIds: 'a,b' },
    ...over,
  };
}
function webhookRequest(session, secret = SECRETS.stripeWebhookSecret) {
  const payload = JSON.stringify({ type: 'checkout.session.completed', data: { object: session } });
  return new Request('https://store.test/webhook/stripe', {
    method: 'POST',
    body: payload,
    headers: { 'stripe-signature': signStripePayload(payload, secret) },
  });
}

// ============ A: D1Store order_items パリティ ============

test('A-orderItems: putOrderItem/getOrderItems が MemoryStore と一致（冪等・null 鍵込み）', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const dst = new D1Store(d1);
  const mem = new MemoryStore();
  const order = { id: 'ord_a', sessionId: 'cs_a', productId: 'a', email: null, amountTotal: 3500, currency: 'jpy', paidAt: 1000 };
  await dst.putOrder(order);
  await mem.putOrder(order);

  const itemA = { productId: 'a', licenseKey: 'PACK-AAAA-BBBB-CCCC-DDDD-1', issuedAt: 2000, productName: '商品A', amount: 1500 };
  assert.deepEqual(await dst.putOrderItem('ord_a', itemA), await mem.putOrderItem('ord_a', itemA));
  // 同一 productId の再投入は冪等（最初の鍵を保つ）
  const itemA2 = { productId: 'a', licenseKey: 'PACK-XXXX-YYYY-ZZZZ-WWWW-2', issuedAt: 3000 };
  assert.deepEqual(await dst.putOrderItem('ord_a', itemA2), await mem.putOrderItem('ord_a', itemA2));
  // license:false 相当（鍵 null）
  const itemB = { productId: 'b', licenseKey: null, issuedAt: 2000 };
  assert.deepEqual(await dst.putOrderItem('ord_a', itemB), await mem.putOrderItem('ord_a', itemB));
  // 一覧（挿入順）
  assert.deepEqual(await dst.getOrderItems('ord_a'), await mem.getOrderItems('ord_a'));
  assert.deepEqual((await dst.getOrderItems('ord_a')).map((i) => i.productId), ['a', 'b']);
  assert.equal((await dst.getOrderItems('nope')).length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_items').get().n, 2);
});

// ============ B: /api/checkout productIds 受付 ============

test('B-checkout: productIds で複数商品の checkout（mock Stripe）→ url / 未知混入は 404 / 空は 400', async () => {
  const okFetch = async () => ({ ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/cs_cart' }) });
  const app = createApp({ store: new MemoryStore(), config: CONFIG, secrets: SECRETS, files: makeFiles(), fetchImpl: okFetch });

  const ok = await app.fetch(new Request('https://store.test/api/checkout', { method: 'POST', body: JSON.stringify({ productIds: ['a', 'b'] }) }));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).url, 'https://checkout.stripe.com/c/cs_cart');

  const nf = await app.fetch(new Request('https://store.test/api/checkout', { method: 'POST', body: JSON.stringify({ productIds: ['a', 'nope'] }) }));
  assert.equal(nf.status, 404);

  const empty = await app.fetch(new Request('https://store.test/api/checkout', { method: 'POST', body: JSON.stringify({ productIds: [] }) }));
  assert.equal(empty.status, 400);

  // 後方互換：単一 productId は従来通り 200
  const single = await app.fetch(new Request('https://store.test/api/checkout', { method: 'POST', body: JSON.stringify({ productId: 'a' }) }));
  assert.equal(single.status, 200);
});

// ============ C: 複数 webhook → 注文/thanks/受領書（D1 本番経路）============

test('C-cart-e2e: webhook(productIds) → /api/order(products[]) → /thanks 複数DL+鍵 → /receipt 複数明細', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const app = createApp({ store: new D1Store(d1), config: CONFIG, secrets: SECRETS, files: makeFiles() });

  const wh = await (await app.fetch(webhookRequest(cartSession()))).json();
  assert.equal(wh.created, true);
  assert.equal(wh.licenseKey, undefined); // 鍵を webhook 応答に漏らさない

  // /api/order：products[] が 2 件・商品ごとに鍵と DL
  const order = await (await app.fetch(new Request('https://store.test/api/order?session_id=cs_cart1'))).json();
  assert.equal(order.order.amountTotal, 3500);
  assert.equal(order.products.length, 2);
  const byId = Object.fromEntries(order.products.map((p) => [p.productId, p]));
  assert.match(byId.a.licenseKey, /^PACK-/);
  assert.match(byId.b.licenseKey, /^PACK-/);
  assert.equal(byId.a.downloads.length, 1);
  assert.equal(byId.b.downloads.length, 1);

  // /store/thanks：両商品名・2 つの DL リンク（basePath 付き）・両鍵
  const thanks = await (await app.fetch(new Request('https://store.test/store/thanks?session_id=cs_cart1'))).text();
  assert.ok(thanks.includes('商品A') && thanks.includes('商品B'), '両商品名');
  assert.equal((thanks.match(/\/store\/dl\//g) || []).length, 2, 'DL リンク 2 本');
  assert.ok(thanks.includes(byId.a.licenseKey) && thanks.includes(byId.b.licenseKey), '両鍵');
  assert.ok(!thanks.includes('<script'), 'esc smoke');

  // 実 DL が両方 200
  const aPath = byId.a.downloads[0].path;
  const bPath = byId.b.downloads[0].path;
  assert.equal((await app.fetch(new Request(`https://store.test${aPath}`))).status, 200);
  assert.equal((await app.fetch(new Request(`https://store.test${bPath}`))).status, 200);

  // /store/receipt：複数明細・合計 ¥3,500
  const receipt = await (await app.fetch(new Request('https://store.test/store/receipt?session_id=cs_cart1'))).text();
  assert.ok(receipt.includes('商品A') && receipt.includes('商品B'), '両明細');
  assert.ok(receipt.includes('¥3,500'), '合計');
});

test('C-cart-idempotent: 同一 session の二重 webhook で order_items は重複しない', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const app = createApp({ store: new D1Store(d1), config: CONFIG, secrets: SECRETS, files: makeFiles() });
  await app.fetch(webhookRequest(cartSession({ id: 'cs_cart_dup' })));
  const second = await (await app.fetch(webhookRequest(cartSession({ id: 'cs_cart_dup' })))).json();
  assert.equal(second.duplicate, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE session_id=?1').get('cs_cart_dup').n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE order_id=(SELECT id FROM orders WHERE session_id=?1)').get('cs_cart_dup').n, 2);
});

// ============ D: 領収書と売上集計は、購入時の控えを使う ============

const ADMIN = { headers: { authorization: 'Bearer tok_admin_1' } };

test('D-snapshot: 購入後に値段・名前・取扱いを変えても、領収書と商品別の売上は購入時のまま', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  let clock = Date.UTC(2026, 5, 19, 3);
  const config = structuredClone(CONFIG);
  const app = createApp({ store: new D1Store(d1), config, secrets: { ...SECRETS, adminToken: 'tok_admin_1' }, files: makeFiles(), now: () => clock });
  const payload = JSON.stringify({ type: 'checkout.session.completed', data: { object: cartSession({ id: 'cs_snap' }) } });
  await app.fetch(new Request('https://store.test/webhook/stripe', {
    method: 'POST',
    body: payload,
    headers: { 'stripe-signature': signStripePayload(payload, SECRETS.stripeWebhookSecret, clock) },
  }));

  clock += 10 * 24 * 3600 * 1000;
  config.products.a.name = '改名した商品';
  config.products.a.amountJpy = 9900;
  delete config.products.b;

  const receipt = await (await app.fetch(new Request('https://store.test/receipt?session_id=cs_snap'))).text();
  for (const s of ['2026-06-19', '商品A', '商品B', '¥1,500', '¥2,000', '¥3,500']) assert.ok(receipt.includes(s), s);
  for (const s of ['2026-06-29', '改名した商品', '9,900']) assert.ok(!receipt.includes(s), s);

  const summary = await (await app.fetch(new Request('https://store.test/api/admin/summary', ADMIN))).json();
  assert.equal(summary.revenue, 3500);
  assert.equal(summary.byProduct.a.revenue, 1500);
  assert.equal(summary.byProduct.b.revenue, 2000);
});

test('D-legacy: 控えが無い過去の注文は、合計と一致するときだけ商品ごとの金額を出す', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const config = structuredClone(CONFIG);
  const app = createApp({ store: new D1Store(d1), config, secrets: SECRETS, files: makeFiles() });
  db.exec(`INSERT INTO orders VALUES ('ord_old','cs_old','a',NULL,3500,'jpy',1781838000000);
           INSERT INTO order_items (order_id, product_id, license_key, issued_at) VALUES ('ord_old','a',NULL,1), ('ord_old','b',NULL,1);`);
  const open = async () => (await app.fetch(new Request('https://store.test/receipt?session_id=cs_old'))).text();
  assert.ok((await open()).includes('¥2,000'));
  config.products.b.amountJpy = 9900;
  const after = await open();
  assert.ok(!after.includes('9,900'));
  assert.ok(after.includes('¥3,500'));
});
