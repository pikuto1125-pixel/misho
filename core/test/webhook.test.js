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

// ---- 途中で失敗した注文の復旧 ----
// 注文の保存後に DB が一時的に失敗すると webhook は 500 を返し、Stripe が同じイベントを再送する。
// 再送を「処理済み」とだけ扱うと、支払い済みなのに鍵やダウンロード枠が無い注文が残る。

// 指定メソッドの最初の n 回だけ失敗する store
function flakyStore(method, failures = 1) {
  const store = new MemoryStore();
  const real = store[method].bind(store);
  let left = failures;
  store[method] = async (...args) => {
    if (left > 0) {
      left -= 1;
      throw new Error(`transient failure in ${method}`);
    }
    return real(...args);
  };
  return store;
}

for (const method of ['putLicense', 'grantDownload']) {
  test(`再送で復旧：単一商品の ${method} が一度失敗しても、再送後は鍵もダウンロード枠も揃う`, async () => {
    const store = flakyStore(method);
    const event = makeEvent('checkout.session.completed', makeSession({ id: 'cs_flaky_single' }));
    await assert.rejects(handleStripeEvent(event, { store, config: CONFIG }), /transient failure/);

    const retry = await handleStripeEvent(event, { store, config: CONFIG });
    assert.equal(retry.duplicate, true);
    assert.equal(store.orders.size, 1);
    assert.equal(validateLicenseKey((await store.getLicenseByOrder(retry.order.id)).key), true);
    assert.equal((await store.consumeDownload(retry.order.id, 'pdf_main')).ok, true);
  });
}

for (const method of ['putOrderItem', 'grantDownload']) {
  test(`再送で復旧：カートの ${method} が一度失敗しても、再送後は全商品が揃う`, async () => {
    const store = flakyStore(method);
    const session = makeSession({ id: 'cs_flaky_cart', metadata: { productIds: 'kit_websuite,kit_nolicense' } });
    const event = makeEvent('checkout.session.completed', session);
    await assert.rejects(handleStripeEvent(event, { store, config: CONFIG }), /transient failure/);

    const retry = await handleStripeEvent(event, { store, config: CONFIG });
    const items = await store.getOrderItems(retry.order.id);
    assert.deepEqual(items.map((i) => i.productId), ['kit_websuite', 'kit_nolicense']);
    assert.equal((await store.consumeDownload(retry.order.id, 'pdf_main')).ok, true);
    assert.equal((await store.consumeDownload(retry.order.id, 'pdf_sub')).ok, true);
  });
}

test('再送では、使い切ったダウンロード枠も発行済みの鍵も変わらない', async () => {
  const store = new MemoryStore();
  const event = makeEvent('checkout.session.completed', makeSession({ id: 'cs_no_refill' }));
  const first = await handleStripeEvent(event, { store, config: { ...CONFIG, maxDownloads: 1 } });
  assert.equal((await store.consumeDownload(first.order.id, 'pdf_main')).ok, true);

  await handleStripeEvent(event, { store, config: { ...CONFIG, maxDownloads: 1 } });
  assert.equal((await store.consumeDownload(first.order.id, 'pdf_main')).reason, 'exhausted');
  assert.deepEqual(await store.getLicenseByOrder(first.order.id), first.license);
});

test('並行 webhook に負けた側も、勝った側の注文の不足分を補う', async () => {
  const store = new MemoryStore();
  const session = makeSession({ id: 'cs_race' });
  const winner = { id: 'ord_winner', sessionId: session.id, productId: 'kit_websuite', email: null, amountTotal: 1500, currency: 'jpy', paidAt: 1 };
  store.getOrderBySession = async () => null; // 事前確認の時点では、まだ見えていない
  store.putOrder = async () => ({ inserted: false, order: winner });
  const r = await handleStripeEvent(makeEvent('checkout.session.completed', session), { store, config: CONFIG });
  assert.equal(r.duplicate, true);
  assert.equal(r.order.id, 'ord_winner');
  assert.equal((await store.consumeDownload('ord_winner', 'pdf_main')).ok, true);
});

test('商品を設定から消した後の再送は、既存の注文を壊さない', async () => {
  const store = new MemoryStore();
  const event = makeEvent('checkout.session.completed', makeSession({ id: 'cs_removed_product' }));
  await handleStripeEvent(event, { store, config: CONFIG });
  const r = await handleStripeEvent(event, { store, config: { ...CONFIG, products: {} } });
  assert.equal(r.duplicate, true);
  assert.equal(r.orphan, undefined);
});

test('購入時の商品名と金額を注文明細に控える', async () => {
  const store = new MemoryStore();
  const config = {
    ...CONFIG,
    products: { a: { name: '商品A', amountJpy: 1500 }, b: { name: '商品B', amountJpy: 2000 } },
  };
  const paid = (over) => makeEvent('checkout.session.completed', makeSession(over));
  const r = await handleStripeEvent(paid({ metadata: { productIds: 'a,b' }, amount_total: 3500 }), { store, config });
  assert.deepEqual(
    (await store.getOrderItems(r.order.id)).map(({ productName, amount }) => [productName, amount]),
    [['商品A', 1500], ['商品B', 2000]]
  );
  // 支払額と設定価格の合計が合わないときは、推測の内訳を残さない
  const odd = await handleStripeEvent(paid({ metadata: { productIds: 'a,b' }, amount_total: 3000 }), { store, config });
  assert.deepEqual((await store.getOrderItems(odd.order.id)).map((i) => i.amount), [null, null]);
});

test('Thin 形式の通知は、対象外のイベントと区別して報告する（支払い内容が入っていない）', async () => {
  const thin = {
    id: 'evt_thin',
    object: 'v2.core.event',
    type: 'v1.checkout.session.completed',
    related_object: { id: 'cs_thin', type: 'checkout.session', url: '/v1/checkout/sessions/cs_thin' },
  };
  assert.deepEqual(await handleStripeEvent(thin, { store: new MemoryStore(), config: CONFIG }), { handled: false, reason: 'thin_event' });
});
