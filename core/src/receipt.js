// 領収書 / 適格請求書（インボイス）データ生成
// 適格請求書の記載 6 要件（消費税法 57 条の 4 第 1 項）：
//   ①発行者の氏名又は名称 + 登録番号 ②取引年月日 ③取引内容（軽減税率対象ならその旨）
//   ④税率ごとに区分した対価の合計額 + 適用税率 ⑤税率ごとの消費税額 ⑥交付先の氏名又は名称
// 方針：
//   - JPY はゼロ小数通貨 → 全演算を整数で行う（浮動小数の丸め事故クラスを構造排除）
//   - 内税。税額 = total × 10/110 を端数処理 1 回（floor デフォルト・事業者選択で round/ceil）
//   - 免税事業者（qualified=false）→ 登録番号なしの「領収書」として出力（インボイス様式を偽装しない）

import { itemAmounts } from './products.js';

const ROUNDERS = {
  floor: Math.floor,
  round: Math.round,
  ceil: Math.ceil,
};

export function splitTaxIncluded(totalJpy, ratePercent = 10, rounding = 'floor') {
  if (!Number.isInteger(totalJpy) || totalJpy < 0) throw new Error('totalJpy must be a non-negative integer');
  const fn = ROUNDERS[rounding];
  if (!fn) throw new Error(`unknown rounding: ${rounding}`);
  const tax = fn((totalJpy * ratePercent) / (100 + ratePercent));
  return { taxable: totalJpy - tax, tax, ratePercent };
}

export function buildReceipt({ order, product, seller, now = Date.now() }) {
  if (!order || !product || !seller) throw new Error('order/product/seller required');
  return buildReceiptItems({ order, items: [product], seller, now });
}

// 明細は商品ごと、税計算は合計（order.amountTotal）から 1 回だけ行う。
// items は { name, amountJpy, taxRatePercent }。金額は合計と一致するときだけ明細に載せる。
export function buildReceiptItems({ order, items, seller, now = Date.now() }) {
  if (!order || !Array.isArray(items) || items.length === 0 || !seller) throw new Error('order/items/seller required');
  const qualified = Boolean(seller.invoice?.qualified);
  const regNo = seller.invoice?.registrationNumber ?? null;
  if (qualified && !/^T\d{13}$/.test(regNo ?? '')) {
    throw new Error('qualified=true には T+13 桁の登録番号が必要です');
  }
  const { taxable, tax, ratePercent } = splitTaxIncluded(
    order.amountTotal,
    items[0].taxRatePercent ?? 10,
    seller.invoice?.rounding ?? 'floor'
  );
  const amounts = itemAmounts(order.amountTotal, items.map((it) => it.amountJpy));
  return {
    documentType: qualified ? '領収書（適格請求書）' : '領収書',
    issuer: {
      name: seller.invoice?.issuerName ?? seller.brandName,
      registrationNumber: qualified ? regNo : null,
    },
    issuedAt: jstDate(order.paidAt ?? now), // ② 開いた日ではなく、購入した日
    recipientName: order.recipientName ?? (order.email ? `${order.email} 様` : '購入者 様'), // ⑥
    lines: items.map((it, i) => ({
      description: `${it.name}（電子データの提供）`, // ③ 軽減税率対象なし
      amountIncluded: amounts[i],
      ratePercent,
    })),
    totalsByRate: [{ ratePercent, taxable, tax, total: order.amountTotal }], // ④⑤
    totalIncluded: order.amountTotal,
    notes: qualified ? [] : ['発行者は適格請求書発行事業者ではありません（本書は適格請求書ではありません）。'],
  };
}

const jstDate = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(ms)); // YYYY-MM-DD

// 適格請求書 6 要件の機械検証。missing が空 = 要件充足。
export function validateReceipt(receipt) {
  const missing = [];
  if (!receipt.issuer?.name) missing.push('issuer_name');
  if (receipt.documentType.includes('適格') && !/^T\d{13}$/.test(receipt.issuer?.registrationNumber ?? '')) {
    missing.push('registration_number');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(receipt.issuedAt ?? '')) missing.push('issued_at');
  if (!receipt.lines?.length || receipt.lines.some((l) => !l.description)) missing.push('description');
  if (!receipt.totalsByRate?.length) {
    missing.push('totals_by_rate');
  } else {
    for (const t of receipt.totalsByRate) {
      if (!Number.isInteger(t.taxable) || !Number.isInteger(t.tax) || !Number.isFinite(t.ratePercent)) {
        missing.push('totals_by_rate_fields');
        break;
      }
      if (t.taxable + t.tax !== t.total) {
        missing.push('totals_arithmetic');
        break;
      }
    }
  }
  if (!receipt.recipientName) missing.push('recipient_name');
  return { ok: missing.length === 0, missing };
}

// 印刷用 HTML（PDF gotcha 教訓：background-clip 系装飾を使わない・印刷 CSS 同梱）
export function renderReceiptHtml(receipt) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const yen = (n) => (n == null ? '—' : `¥${n.toLocaleString('ja-JP')}`);
  const rate = receipt.totalsByRate[0];
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8">
<title>${esc(receipt.documentType)}</title>
<style>
  body { font-family: "Noto Sans JP", "Hiragino Sans", "Yu Gothic", sans-serif; max-width: 640px; margin: 2rem auto; color: #222; }
  h1 { font-size: 1.4rem; border-bottom: 2px solid #222; padding-bottom: .4rem; }
  table { width: 100%; border-collapse: collapse; margin: 1rem 0; }
  th, td { border: 1px solid #999; padding: .5rem; text-align: left; font-size: .95rem; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .meta { font-size: .9rem; color: #444; }
  @media print { body { margin: 0; } .no-print { display: none !important; } }
</style></head><body>
<h1>${esc(receipt.documentType)}</h1>
<p class="meta">取引年月日: ${esc(receipt.issuedAt)}</p>
<p>${esc(receipt.recipientName)}</p>
<table>
  <tr><th>品目</th><th class="num">金額（税込）</th></tr>
  ${receipt.lines.map((l) => `<tr><td>${esc(l.description)}</td><td class="num">${yen(l.amountIncluded)}</td></tr>`).join('')}
  <tr><td>${rate.ratePercent}% 対象（税抜）</td><td class="num">${yen(rate.taxable)}</td></tr>
  <tr><td>消費税（${rate.ratePercent}%）</td><td class="num">${yen(rate.tax)}</td></tr>
  <tr><th>合計（税込）</th><th class="num">${yen(receipt.totalIncluded)}</th></tr>
</table>
<p class="meta">発行者: ${esc(receipt.issuer.name)}${receipt.issuer.registrationNumber ? ` ／ 登録番号: ${esc(receipt.issuer.registrationNumber)}` : ''}</p>
${receipt.notes.map((n) => `<p class="meta">※ ${esc(n)}</p>`).join('')}
<button class="no-print" onclick="window.print()">印刷 / PDF 保存</button>
</body></html>`;
}
