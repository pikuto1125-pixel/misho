import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCheckoutSessionParams, buildCartCheckoutSessionParams, cartProblem, lintSellerConfig, platformFeeJpy } from '../src/checkout.js';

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

test('コンビニ決済は、使える条件のときだけ付ける（定期課金と、対応金額の範囲外では付けない）', () => {
  const konbini = { ...config, enableKonbini: true };
  const types = (product) => buildCheckoutSessionParams({ product: { id: 'kit', name: 'x', ...product }, config: konbini }).payment_method_types;
  assert.deepEqual(types({ stripePriceId: 'price_s', subscription: true }), ['card']);
  assert.deepEqual(types({ amountJpy: 119 }), ['card']);
  assert.deepEqual(types({ amountJpy: 120 }), ['card', 'konbini']);
  assert.deepEqual(types({ amountJpy: 300000 }), ['card', 'konbini']);
  assert.deepEqual(types({ amountJpy: 300001 }), ['card']);
  const cart = (amounts) =>
    buildCartCheckoutSessionParams({ items: amounts.map((amountJpy, i) => ({ id: `p${i}`, name: 'x', amountJpy })), config: konbini });
  assert.deepEqual(cart([100, 100]).payment_method_types, ['card', 'konbini']);
  assert.deepEqual(cart([200000, 200000]).payment_method_types, ['card']);
});

test('定期課金の商品は Stripe の Price ID なしでは決済を作らない', () => {
  assert.throws(() => buildCheckoutSessionParams({ product: { id: 'sub', name: '月額', amountJpy: 980, subscription: true }, config }), /stripePriceId/);
});

test('カートに入れられない組み合わせを判定する', () => {
  const item = (id, over = {}) => ({ id, name: id, amountJpy: 100, ...over });
  assert.equal(cartProblem([item('a'), item('b')]), null);
  assert.equal(cartProblem([item('a'), item('s', { subscription: true })]), 'subscription_not_in_cart');
  assert.equal(cartProblem(Array.from({ length: 20 }, (_, i) => item(`p${i}`))), null);
  assert.equal(cartProblem(Array.from({ length: 21 }, (_, i) => item(`p${i}`))), 'cart_too_large');
  // Stripe の metadata は 1 値 500 文字まで。超えると商品を復元できない
  assert.equal(cartProblem(Array.from({ length: 10 }, (_, i) => item(String(i).padStart(64, 'x')))), 'cart_too_large');
  assert.throws(() => buildCartCheckoutSessionParams({ items: [item('s', { subscription: true })], config }), /subscription_not_in_cart/);
});

// ---- 出品設定 lint：「支払ったのに受け取れない」「表示が足りない」設定を起動前に止める ----

const SELLER = {
  descriptorSuffix: 'STORE',
  seller: { disclosureMode: 'full', invoice: { qualified: false } },
  products: { kit: { name: 'キット', amountJpy: 1500, files: [{ id: 'pdf_main' }] } },
};
const lintIds = (over) => lintSellerConfig({ ...SELLER, ...over }).findings.map((f) => `${f.id}:${f.severity}`);
const withProduct = (product, id = 'kit') => ({ products: { [id]: { name: 'x', amountJpy: 1500, ...product } } });

test('問題のない設定では何も指摘しない', () => {
  assert.deepEqual(lintIds({}), []);
});

test('C6：商品 ID・ファイル ID に使えない文字（区切り文字や引用符）があると major', () => {
  for (const id of ['kit,pro', "kit'pro", 'kit pro', 'キット', 'x'.repeat(65)]) {
    assert.deepEqual(lintIds(withProduct({}, id)), ['C6_ID_FORMAT:major'], id);
  }
  assert.deepEqual(lintIds(withProduct({ files: [{ id: 'a|b' }] })), ['C6_ID_FORMAT:major']);
  assert.deepEqual(lintIds(withProduct({}, 'Kit_pro-2')), []);
});

test('C7：定期課金の商品に Price ID が無いと major', () => {
  assert.deepEqual(lintIds({ ...withProduct({ subscription: true }), subscription: {} }), ['C7_SUBSCRIPTION_PRICE_ID:major']);
});

test('C8：定期課金を売るのに契約条件（更新・解約）が無いと major', () => {
  const sub = withProduct({ subscription: true, stripePriceId: 'price_s' });
  assert.deepEqual(lintIds(sub), ['C8_SUBSCRIPTION_TERMS:major']);
  assert.deepEqual(lintIds({ ...sub, subscription: { renewal: '毎月自動更新されます' } }), []);
});

test('C9：価格（amountJpy）が無い商品は、販売価格を表示できないため major', () => {
  assert.deepEqual(lintIds(withProduct({ amountJpy: undefined, stripePriceId: 'price_x' })), ['C9_PRICE_NOT_SHOWN:major']);
});

test('C10：商品のファイルが files に登録されていないと major（支払後に 404 になる）', () => {
  assert.deepEqual(lintIds({ files: {} }), ['C10_FILE_NOT_REGISTERED:major']);
  assert.deepEqual(lintIds({ files: { pdf_main: { r2Key: 'products/a.pdf' } } }), []);
});

test('C11：コンビニ決済で住所・電話を省略していると warn（Stripe がサイト上の表示を求めている）', () => {
  const onRequest = { enableKonbini: true, seller: { ...SELLER.seller, disclosureMode: 'on_request' } };
  assert.deepEqual(lintIds(onRequest), ['C11_KONBINI_DISCLOSURE:warn']);
  assert.deepEqual(lintIds({ ...onRequest, seller: { invoice: { qualified: false } } }), ['C11_KONBINI_DISCLOSURE:warn'], '未指定は on_request 扱い');
  assert.deepEqual(lintIds({ enableKonbini: true }), []);
});

test('C12：支払いの後に初めて失敗する設定値は major', () => {
  for (const bad of [{ keyPrefix: 'SAMPLE' }, { keyPrefix: 'pack' }, { maxDownloads: 0 }, { maxDownloads: '5' }, { downloadTtlMs: '86400000' }]) {
    assert.deepEqual(lintIds(bad), ['C12_SETTING_VALUE:major'], JSON.stringify(bad));
  }
  assert.deepEqual(lintIds({ seller: { ...SELLER.seller, invoice: { qualified: false, rounding: 'down' } } }), ['C12_SETTING_VALUE:major']);
  assert.deepEqual(lintIds({ keyPrefix: 'PACK', maxDownloads: 5, downloadTtlMs: 86400000 }), []);
});
