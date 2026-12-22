import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitTaxIncluded, buildReceipt, buildReceiptItems, validateReceipt, renderReceiptHtml } from '../src/receipt.js';

const seller = {
  brandName: 'AI Hack Lab',
  invoice: { qualified: true, registrationNumber: 'T1234567890123', issuerName: 'AI Hack Lab', rounding: 'floor' },
};
const exemptSeller = { brandName: 'AI Hack Lab', invoice: { qualified: false } };
const product = { name: 'WEBテスト解法の型キット', taxRatePercent: 10 };
const order = { amountTotal: 1500, email: 'buyer@example.com' };

test('内税分解：¥1,500 → 税 136 / 税抜 1,364（floor）', () => {
  assert.deepEqual(splitTaxIncluded(1500, 10, 'floor'), { taxable: 1364, tax: 136, ratePercent: 10 });
});

test('端数処理は事業者選択（floor/round/ceil）で、合計は常に一致', () => {
  assert.equal(splitTaxIncluded(1500, 10, 'round').tax, 136);
  assert.equal(splitTaxIncluded(1500, 10, 'ceil').tax, 137);
  for (const rounding of ['floor', 'round', 'ceil']) {
    const { taxable, tax } = splitTaxIncluded(1500, 10, rounding);
    assert.equal(taxable + tax, 1500);
  }
});

test('全金額プロパティ検査：1〜3000 円で 合計一致・税非負・整数（許容誤差ゼロ）', () => {
  for (let total = 1; total <= 3000; total++) {
    const { taxable, tax } = splitTaxIncluded(total, 10, 'floor');
    assert.equal(taxable + tax, total);
    assert.ok(tax >= 0 && Number.isInteger(tax) && Number.isInteger(taxable));
  }
});

test('非整数・負値・不明 rounding は拒否', () => {
  assert.throws(() => splitTaxIncluded(1500.5));
  assert.throws(() => splitTaxIncluded(-1));
  assert.throws(() => splitTaxIncluded(1500, 10, 'banker'));
});

test('適格請求書：6 要件を満たし validateReceipt が通る', () => {
  const r = buildReceipt({ order, product, seller });
  assert.equal(r.documentType, '領収書（適格請求書）');
  assert.equal(r.issuer.registrationNumber, 'T1234567890123');
  assert.match(r.issuedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(validateReceipt(r), { ok: true, missing: [] });
});

test('免税事業者：登録番号なしの通常領収書 + 非適格の注記（様式偽装しない）', () => {
  const r = buildReceipt({ order, product, seller: exemptSeller });
  assert.equal(r.documentType, '領収書');
  assert.equal(r.issuer.registrationNumber, null);
  assert.ok(r.notes.some((n) => n.includes('適格請求書ではありません')));
  assert.equal(validateReceipt(r).ok, true);
});

test('qualified=true で登録番号不正は build 時に拒否', () => {
  const bad = { brandName: 'X', invoice: { qualified: true, registrationNumber: '1234567890123' } };
  assert.throws(() => buildReceipt({ order, product, seller: bad }), /T\+13/);
});

test('validateReceipt は各要件の欠落を個別検出する（負変異）', () => {
  const base = buildReceipt({ order, product, seller });
  const mutations = [
    [(r) => (r.issuer.name = ''), 'issuer_name'],
    [(r) => (r.issuer.registrationNumber = 'T12'), 'registration_number'],
    [(r) => (r.issuedAt = '2026/06/12'), 'issued_at'],
    [(r) => (r.lines = []), 'description'],
    [(r) => (r.totalsByRate = []), 'totals_by_rate'],
    [(r) => (r.totalsByRate[0].tax = r.totalsByRate[0].tax + 1), 'totals_arithmetic'],
    [(r) => (r.recipientName = ''), 'recipient_name'],
  ];
  for (const [mutate, expected] of mutations) {
    const r = structuredClone(base);
    mutate(r);
    const v = validateReceipt(r);
    assert.equal(v.ok, false, expected);
    assert.ok(v.missing.includes(expected), `expected ${expected}, got ${v.missing}`);
  }
});

test('HTML 出力：エスケープ・登録番号表示・税内訳を含む', () => {
  const r = buildReceipt({
    order: { ...order, recipientName: '<script>alert(1)</script> 様' },
    product: { ...product, name: 'キット<b>太字</b>' },
    seller,
  });
  const html = renderReceiptHtml(r);
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('T1234567890123'));
  assert.ok(html.includes('¥1,364'));
  assert.ok(html.includes('¥136'));
  assert.ok(!/background-clip/.test(html)); // PDF 印刷で文字が消える既知地雷の不使用を固定
});

test('取引年月日は購入日で固定される（後日開いても変わらない・日本時間）', () => {
  const paidAt = Date.UTC(2026, 5, 18, 15, 30); // 日本時間では 2026-06-19 00:30
  const opened = Date.UTC(2026, 5, 29);
  const single = buildReceipt({ order: { ...order, paidAt }, product, seller, now: opened });
  const cart = buildReceiptItems({ order: { ...order, paidAt }, items: [{ name: 'A', amountJpy: 1500 }], seller, now: opened });
  assert.equal(single.issuedAt, '2026-06-19');
  assert.equal(cart.issuedAt, '2026-06-19');
  assert.ok(renderReceiptHtml(single).includes('取引年月日: 2026-06-19'));
});

test('複数商品の明細：合計と一致するときだけ商品ごとの金額を載せる', () => {
  const o = { amountTotal: 3500, email: 'buyer@example.com' };
  const match = buildReceiptItems({ order: o, items: [{ name: 'A', amountJpy: 1500 }, { name: 'B', amountJpy: 2000 }], seller });
  assert.deepEqual(match.lines.map((l) => l.amountIncluded), [1500, 2000]);

  const mismatch = buildReceiptItems({ order: o, items: [{ name: 'A', amountJpy: 1500 }, { name: 'B', amountJpy: 9900 }], seller });
  assert.deepEqual(mismatch.lines.map((l) => l.amountIncluded), [null, null]);
  assert.equal(validateReceipt(mismatch).ok, true, '税率ごとの合計があれば適格請求書の要件は満たす');
  const html = renderReceiptHtml(mismatch);
  assert.ok(html.includes('¥3,500'));
  assert.ok(!html.includes('9,900'));
});
