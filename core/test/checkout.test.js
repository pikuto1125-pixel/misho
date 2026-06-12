import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCheckoutSessionParams, platformFeeJpy } from '../src/checkout.js';

const config = { baseUrl: 'https://ai-hack-lab.com/store', enableKonbini: false };

test('platformFeeJpy：2% の整数計算・端数は売り手有利の floor', () => {
  assert.equal(platformFeeJpy(1500, 2), 30);
  assert.equal(platformFeeJpy(1501, 2), 30); // 30.02 → 30
  assert.equal(platformFeeJpy(99, 2), 1); // 1.98 → 1
  assert.equal(platformFeeJpy(49, 2), 0); // 0.98 → 0（少額は手数料ゼロ）
  for (let amount = 1; amount <= 2000; amount++) {
    const fee = platformFeeJpy(amount, 2);
    assert.ok(Number.isInteger(fee) && fee >= 0 && fee <= amount * 0.02);
  }
});

test('platformFeeJpy：設定事故ガード（桁間違い・非整数）', () => {
  assert.throws(() => platformFeeJpy(1500, 20)); // 2% のつもりの 20%
  assert.throws(() => platformFeeJpy(1500, -1));
  assert.throws(() => platformFeeJpy(1500.5, 2));
  assert.throws(() => platformFeeJpy(0, 2));
});

test('hosted（connect あり）：買い切りは application_fee_amount・サブスクは application_fee_percent', () => {
  const oneTime = buildCheckoutSessionParams({
    product: { id: 'kit', name: 'キット', amountJpy: 1500 },
    config,
    connect: { accountId: 'acct_123', feePercent: 2 },
  });
  assert.deepEqual(oneTime.payment_intent_data, { application_fee_amount: 30 });

  const sub = buildCheckoutSessionParams({
    product: { id: 'sub', name: '月額', stripePriceId: 'price_s', subscription: true },
    config,
    connect: { accountId: 'acct_123' },
  });
  assert.deepEqual(sub.subscription_data, { application_fee_percent: 2 });
});

test('self-host（connect なし）：手数料フィールドが一切付かない', () => {
  const p = buildCheckoutSessionParams({ product: { id: 'kit', name: 'キット', amountJpy: 1500 }, config });
  assert.equal(p.payment_intent_data, undefined);
  assert.equal(p.subscription_data, undefined);
});

test('hosted で stripePriceId のみの買い切りは拒否（手数料額が計算不能）', () => {
  assert.throws(() =>
    buildCheckoutSessionParams({
      product: { id: 'kit', stripePriceId: 'price_x' },
      config,
      connect: { accountId: 'acct_123' },
    })
  );
});

test('買い切り：price_data・JPY 整数・metadata.productId・日本語ロケール', () => {
  const p = buildCheckoutSessionParams({
    product: { id: 'kit', name: 'WEBテスト解法の型キット', amountJpy: 1500 },
    config,
  });
  assert.equal(p.mode, 'payment');
  assert.equal(p.locale, 'ja');
  assert.equal(p.line_items[0].price_data.currency, 'jpy');
  assert.equal(p.line_items[0].price_data.unit_amount, 1500);
  assert.equal(p.metadata.productId, 'kit');
  assert.ok(p.success_url.includes('{CHECKOUT_SESSION_ID}'));
  assert.deepEqual(p.payment_method_types, ['card']);
});

test('Stripe Price ID 指定時はそれを使う', () => {
  const p = buildCheckoutSessionParams({ product: { id: 'kit', stripePriceId: 'price_123' }, config });
  assert.deepEqual(p.line_items, [{ price: 'price_123', quantity: 1 }]);
});

test('サブスク商品は mode=subscription', () => {
  const p = buildCheckoutSessionParams({
    product: { id: 'sub', name: '月額サポート', stripePriceId: 'price_sub', subscription: true },
    config,
  });
  assert.equal(p.mode, 'subscription');
});

test('コンビニ決済 opt-in（日本の非同期決済）', () => {
  const p = buildCheckoutSessionParams({
    product: { id: 'kit', name: 'キット', amountJpy: 1500 },
    config: { ...config, enableKonbini: true },
  });
  assert.deepEqual(p.payment_method_types, ['card', 'konbini']);
});

test('非整数 JPY・必須欠落は拒否', () => {
  assert.throws(() => buildCheckoutSessionParams({ product: { id: 'kit', name: 'x', amountJpy: 1500.5 }, config }));
  assert.throws(() => buildCheckoutSessionParams({ product: { id: 'kit', name: 'x', amountJpy: 0 }, config }));
  assert.throws(() => buildCheckoutSessionParams({ product: { name: 'x', amountJpy: 100 }, config }));
  assert.throws(() => buildCheckoutSessionParams({ product: { id: 'kit', name: 'x', amountJpy: 100 }, config: {} }));
});
