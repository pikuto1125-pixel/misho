import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findProduct, itemAmounts } from '../src/products.js';

test('findProduct：設定にある商品だけを返す（Object 由来の名前を商品と誤認しない）', () => {
  const config = { products: { kit: { name: 'キット' } } };
  assert.equal(findProduct(config, 'kit').name, 'キット');
  for (const id of ['nope', 'constructor', 'toString', '__proto__', '', undefined, null, 1, ['kit']]) {
    assert.equal(findProduct(config, id), undefined, String(id));
  }
  assert.equal(findProduct({}, 'kit'), undefined);
  assert.equal(findProduct(undefined, 'kit'), undefined);
});

test('itemAmounts：1 商品なら支払額がそのまま内訳になる（設定価格は見ない）', () => {
  assert.deepEqual(itemAmounts(1500, [3000]), [1500]);
  assert.deepEqual(itemAmounts(980, [undefined]), [980]);
});

test('itemAmounts：複数商品は、価格の合計が支払額と一致するときだけ内訳を返す', () => {
  assert.deepEqual(itemAmounts(3500, [1500, 2000]), [1500, 2000]);
  assert.deepEqual(itemAmounts(3500, [1500, 3000]), [null, null], '後から値上げされた価格を載せない');
  assert.deepEqual(itemAmounts(3500, [1500, undefined]), [null, null], '価格が不明な商品が混ざる');
  assert.deepEqual(itemAmounts(3500, [1500, null]), [null, null]);
});
