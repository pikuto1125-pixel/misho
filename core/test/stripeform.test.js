import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripeFormEncode, stripeCreateCheckoutSession } from '../src/stripeform.js';
import { buildCheckoutSessionParams } from '../src/checkout.js';

test('ネスト構造を Stripe bracket 記法に変換する', () => {
  const params = buildCheckoutSessionParams({
    product: { id: 'kit', name: 'キット', amountJpy: 1500 },
    config: { baseUrl: 'https://x.test' },
  });
  const form = stripeFormEncode(params);
  assert.equal(form.get('mode'), 'payment');
  assert.equal(form.get('line_items[0][price_data][currency]'), 'jpy');
  assert.equal(form.get('line_items[0][price_data][unit_amount]'), '1500');
  assert.equal(form.get('line_items[0][price_data][product_data][name]'), 'キット');
  assert.equal(form.get('line_items[0][quantity]'), '1');
  assert.equal(form.get('metadata[productId]'), 'kit');
  assert.equal(form.get('payment_method_types[0]'), 'card');
});

test('null/undefined は送らない・配列スカラーは index 付き', () => {
  const form = stripeFormEncode({ a: null, b: undefined, c: ['x', 'y'], d: 0, e: false });
  assert.equal(form.has('a'), false);
  assert.equal(form.has('b'), false);
  assert.equal(form.get('c[0]'), 'x');
  assert.equal(form.get('c[1]'), 'y');
  assert.equal(form.get('d'), '0');
  assert.equal(form.get('e'), 'false');
});

test('stripeCreateCheckoutSession：成功と API エラーの両系', async () => {
  const okFetch = async (url, init) => {
    assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions');
    assert.match(init.headers.Authorization, /^Bearer sk_test_/);
    assert.ok(init.body.includes('mode=payment'));
    return { ok: true, json: async () => ({ id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' }) };
  };
  const ok = await stripeCreateCheckoutSession({
    params: { mode: 'payment' },
    secretKey: 'sk_test_xxx',
    fetchImpl: okFetch,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.session.url, 'https://checkout.stripe.com/c/cs_1');

  const ngFetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'No such price' } }) });
  const ng = await stripeCreateCheckoutSession({ params: {}, secretKey: 'sk', fetchImpl: ngFetch });
  assert.deepEqual([ng.ok, ng.status, ng.error], [false, 400, 'No such price']);
});
