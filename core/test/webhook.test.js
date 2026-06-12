import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyStripeSignature, signStripePayload, handleStripeEvent } from '../src/webhook.js';
import { MemoryStore } from '../src/store.js';
import { validateLicenseKey } from '../src/keygen.js';

const SECRET = 'whsec_test_0123456789';

const CONFIG = {
  keyPrefix: 'PACK',
  maxDownloads: 5,
  products: {
    kit_websuite: { name: 'WEBテスト解法の型キット', files: [{ id: 'pdf_main' }], license: true },
    kit_nolicense: { name: 'ライセンス不要商品', files: [{ id: 'pdf_sub' }], license: false },
  },
};

function makeSession(over = {}) {
  return {
    id: over.id ?? `cs_test_${Math.random().toString(36).slice(2)}`,
    payment_status: 'paid',
    amount_total: 1500,
    currency: 'jpy',
    customer_details: { email: 'buyer@example.com' },
    metadata: { productId: 'kit_websuite' },
    ...over,
  };
}

function makeEvent(type, session) {
  return { id: `evt_${Math.random().toString(36).slice(2)}`, type, data: { object: session } };
}

// ---- 署名検証 ----

test('正しい署名は ok', () => {
  const payload = JSON.stringify({ hello: 'world' });
  const header = signStripePayload(payload, SECRET);
  assert.equal(verifyStripeSignature({ payload, header, secret: SECRET }).ok, true);
});

test('payload 改竄は signature_mismatch', () => {
  const payload = '{"a":1}';
  const header = signStripePayload(payload, SECRET);
  const r = verifyStripeSignature({ payload: '{"a":2}', header, secret: SECRET });
  assert.deepEqual([r.ok, r.reason], [false, 'signature_mismatch']);
});

test('別 secret は signature_mismatch', () => {
  const payload = '{}';
  const header = signStripePayload(payload, 'whsec_other_9876543210');
  assert.equal(verifyStripeSignature({ payload, header, secret: SECRET }).ok, false);
});

test('古い timestamp は許容外（リプレイ防止）', () => {
  const payload = '{}';
  const old = Date.now() - 10 * 60 * 1000;
  const header = signStripePayload(payload, SECRET, old);
  const r = verifyStripeSignature({ payload, header, secret: SECRET });
  assert.deepEqual([r.ok, r.reason], [false, 'timestamp_out_of_tolerance']);
});

test('不正ヘッダは全て reject（fail-closed・parse fail-open 禁止）', () => {
  for (const header of ['', 'v1=abc', 't=abc', 't=,v1=', 'garbage', 't=123;v1=zzz']) {
    const r = verifyStripeSignature({ payload: '{}', header, secret: SECRET });
    assert.equal(r.ok, false, `header: ${header}`);
  }
  assert.equal(verifyStripeSignature({ payload: null, header: 't=1,v1=a', secret: SECRET }).ok, false);
});

test('複数 v1 のうち 1 つが合致すれば ok（Stripe のローテーション仕様）', () => {
  const payload = '{"x":1}';
  const valid = signStripePayload(payload, SECRET); // t=..,v1=correct
  const header = `${valid},v1=deadbeef`;
  assert.equal(verifyStripeSignature({ payload, header, secret: SECRET }).ok, true);
});

// ---- イベント処理 ----

test('happy path：注文 + 検証可能なライセンス + DL grant', async () => {
  const store = new MemoryStore();
  const r = await handleStripeEvent(makeEvent('checkout.session.completed', makeSession()), { store, config: CONFIG });
  assert.equal(r.created, true);
  assert.equal(r.order.amountTotal, 1500);
  assert.equal(validateLicenseKey(r.license.key), true);
  assert.deepEqual(await store.getLicenseByOrder(r.order.id), r.license);
  const dl = await store.consumeDownload(r.order.id, 'pdf_main');
  assert.equal(dl.ok, true);
});

test('同一 session の二重 webhook は冪等（注文 1・ライセンス 1）', async () => {
  const store = new MemoryStore();
  const session = makeSession({ id: 'cs_dup_1' });
  const r1 = await handleStripeEvent(makeEvent('checkout.session.completed', session), { store, config: CONFIG });
  const r2 = await handleStripeEvent(makeEvent('checkout.session.completed', session), { store, config: CONFIG });
  assert.equal(r1.created, true);
  assert.equal(r2.duplicate, true);
  assert.equal(r2.order.id, r1.order.id);
  assert.equal(store.orders.size, 1);
  assert.equal(store.licensesByOrder.size, 1);
});

test('コンビニ決済：completed(未払い) は pending、async_payment_succeeded で確定', async () => {
  const store = new MemoryStore();
  const session = makeSession({ id: 'cs_konbini_1', payment_status: 'unpaid' });
  const r1 = await handleStripeEvent(makeEvent('checkout.session.completed', session), { store, config: CONFIG });
  assert.equal(r1.pending, true);
  assert.equal(store.orders.size, 0);
  const paid = { ...session, payment_status: 'paid' };
  const r2 = await handleStripeEvent(makeEvent('checkout.session.async_payment_succeeded', paid), { store, config: CONFIG });
  assert.equal(r2.created, true);
  assert.equal(store.orders.size, 1);
});

test('対象外イベント型は無視し、状態を変えない', async () => {
  const store = new MemoryStore();
  const r = await handleStripeEvent(makeEvent('invoice.paid', makeSession()), { store, config: CONFIG });
  assert.equal(r.handled, false);
  assert.equal(store.orders.size, 0);
});

test('不明 product にはライセンスを発行しない（orphan 記録のみ・fail-closed）', async () => {
  const store = new MemoryStore();
  const session = makeSession({ metadata: { productId: 'nope' } });
  const r = await handleStripeEvent(makeEvent('checkout.session.completed', session), { store, config: CONFIG });
  assert.equal(r.orphan, true);
  assert.equal(store.orders.size, 0);
  assert.equal(store.events.some((e) => e.type === 'orphan_session'), true);
});

test('metadata 欠落も orphan（暗黙の既定商品に流さない）', async () => {
  const store = new MemoryStore();
  const session = makeSession({ metadata: undefined });
  const r = await handleStripeEvent(makeEvent('checkout.session.completed', session), { store, config: CONFIG });
  assert.equal(r.orphan, true);
});

test('非整数 amount_total は拒否（JPY ゼロ小数通貨ガード）', async () => {
  const store = new MemoryStore();
  const session = makeSession({ amount_total: 1500.5 });
  const r = await handleStripeEvent(makeEvent('checkout.session.completed', session), { store, config: CONFIG });
  assert.equal(r.orphan, true);
  assert.equal(store.orders.size, 0);
});

test('license:false 商品は注文のみ作成', async () => {
  const store = new MemoryStore();
  const session = makeSession({ metadata: { productId: 'kit_nolicense' } });
  const r = await handleStripeEvent(makeEvent('checkout.session.completed', session), { store, config: CONFIG });
  assert.equal(r.created, true);
  assert.equal(r.license, null);
});

test('壊れたイベントは handled:false（fail-closed）', async () => {
  const store = new MemoryStore();
  for (const bad of [null, {}, { type: 'checkout.session.completed' }, { type: 'checkout.session.completed', data: {} }]) {
    const r = await handleStripeEvent(bad, { store, config: CONFIG });
    assert.equal(r.handled, false);
  }
  assert.equal(store.orders.size, 0);
});
