// Stripe webhook：署名検証（fail-closed）と注文処理（冪等）
// 教訓 embed：
//   - parse 失敗を握りつぶして通すの禁止（fail-open 盲点カタログ 2026-06-05）→ 不備は全て reject
//   - 二重 webhook（Stripe は at-least-once 配送）→ session.id 冪等 + store 側 UNIQUE で原子化
//   - 途中で失敗した注文 → 500 を返して Stripe に再送させ、再送時に足りない分だけ補う
//   - 不明 product → license を発行しない（orphan として記録のみ）
import crypto from 'node:crypto';
import { generateLicenseKey } from './keygen.js';
import { findProduct, itemAmounts } from './products.js';

export function verifyStripeSignature({ payload, header, secret, toleranceSec = 300, now = Date.now() }) {
  if (typeof payload !== 'string' || typeof header !== 'string' || !secret) {
    return { ok: false, reason: 'malformed_input' };
  }
  let t = null;
  const v1s = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) return { ok: false, reason: 'malformed_header' };
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 't') t = v;
    else if (k === 'v1') v1s.push(v);
  }
  if (!t || v1s.length === 0) return { ok: false, reason: 'malformed_header' };
  const ts = Number(t);
  if (!Number.isFinite(ts)) return { ok: false, reason: 'malformed_header' };
  if (Math.abs(now / 1000 - ts) > toleranceSec) return { ok: false, reason: 'timestamp_out_of_tolerance' };

  const expected = crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  const expBuf = Buffer.from(expected);
  for (const v1 of v1s) {
    const got = Buffer.from(v1);
    if (got.length === expBuf.length && crypto.timingSafeEqual(got, expBuf)) {
      return { ok: true, timestamp: ts };
    }
  }
  return { ok: false, reason: 'signature_mismatch' };
}

// テスト・開発用：正しい署名ヘッダを作る（本番では Stripe が生成する側）
export function signStripePayload(payload, secret, now = Date.now()) {
  const t = Math.floor(now / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  return `t=${t},v1=${sig}`;
}

const PAID_EVENT_TYPES = new Set([
  'checkout.session.completed', // カード等の同期決済
  'checkout.session.async_payment_succeeded', // コンビニ・銀行振込等の非同期決済（日本では重要）
]);

export async function handleStripeEvent(event, { store, config, now = Date.now() }) {
  if (!event || typeof event !== 'object' || typeof event.type !== 'string') {
    return { handled: false, reason: 'malformed_event' };
  }
  // Stripe の Thin 形式は ID だけの通知で、支払い内容（metadata・金額）が入っていない。
  // 「対象外」に紛れて成功扱いにならないよう、区別して返す
  if (event.object === 'v2.core.event') return { handled: false, reason: 'thin_event' };
  if (!PAID_EVENT_TYPES.has(event.type)) {
    return { handled: false, reason: 'ignored_type', type: event.type };
  }
  const session = event.data?.object;
  if (!session?.id) return { handled: false, reason: 'malformed_session' };

  // completed でも未払い（コンビニ待ち等）は async_payment_succeeded を待つ
  if (event.type === 'checkout.session.completed' && session.payment_status !== 'paid') {
    await store.appendEvent({ type: 'payment_pending', sessionId: session.id });
    return { handled: true, pending: true, sessionId: session.id };
  }

  const purchase = readPurchase(session, config);

  // 再送：注文は増やさない。前回の処理が途中で失敗していても受け取れるよう、不足分だけを補う
  const existing = await store.getOrderBySession(session.id);
  if (existing) {
    if (purchase.known) await fulfil({ order: existing, purchase, store, config, now });
    return { handled: true, duplicate: true, order: existing };
  }

  // 1 つでも不明な商品が混ざれば、部分的な注文を作らない（fail-closed）。突合用に記録だけ残す
  if (!purchase.known) {
    await store.appendEvent({ type: 'orphan_session', sessionId: session.id, productIds: purchase.ids.join(',') });
    return { handled: true, orphan: true, sessionId: session.id };
  }
  if (!Number.isInteger(session.amount_total)) {
    await store.appendEvent({ type: 'invalid_amount', sessionId: session.id });
    return { handled: true, orphan: true, reason: 'invalid_amount', sessionId: session.id };
  }

  const put = await store.putOrder({
    id: `ord_${crypto.randomBytes(8).toString('hex')}`,
    sessionId: session.id,
    productId: purchase.ids[0], // カートでは先頭商品（全商品は order_items 側）
    email: session.customer_details?.email ?? null,
    amountTotal: session.amount_total, // JPY はゼロ小数通貨：常に整数（Stripe の合計を信頼する）
    currency: session.currency ?? 'jpy',
    paidAt: now,
  });
  const { order } = put;
  const license = await fulfil({ order, purchase, store, config, now });
  if (!put.inserted) {
    // 並行 webhook に負けた側：勝った側の注文を正とする
    return { handled: true, duplicate: true, order };
  }
  await store.appendEvent({ type: 'order_created', orderId: order.id, sessionId: session.id, productIds: purchase.ids.join(',') });
  return { handled: true, created: true, order, license };
}

// 何が買われたか。カートは metadata.productIds（CSV）、単独の注文は metadata.productId が正典
function readPurchase(session, config) {
  const { productId, productIds } = session.metadata ?? {};
  const cart = productIds != null;
  const ids = cart
    ? [...new Set(String(productIds).split(',').map((s) => s.trim()).filter(Boolean))]
    : [productId].filter(Boolean);
  const products = ids.map((id) => findProduct(config, id));
  return { cart, ids, products, known: ids.length > 0 && products.every(Boolean) };
}

// 鍵・明細・ダウンロード枠を揃える。store の各書き込みは「無ければ作る」なので、
// 何度呼んでも増えず、使い切ったダウンロード枠も戻らない。
async function fulfil({ order, purchase, store, config, now }) {
  const amounts = itemAmounts(order.amountTotal, purchase.products.map((p) => p.amountJpy));
  let license = null;
  for (const [i, productId] of purchase.ids.entries()) {
    const product = purchase.products[i];
    const key = product.license !== false ? generateLicenseKey(config.keyPrefix ?? 'KEY') : null;
    if (purchase.cart) {
      await store.putOrderItem(order.id, {
        productId,
        licenseKey: key,
        issuedAt: now,
        // 領収書は後から開かれる。改名・値上げの影響を受けないよう、購入時の内容を控える
        productName: product.name ?? null,
        amount: amounts[i],
      });
    } else if (key) {
      license = await store.putLicense(order.id, { key, productId, issuedAt: now });
    }
    for (const file of product.files ?? []) {
      await store.grantDownload(order.id, file.id, config.maxDownloads ?? 5);
    }
  }
  return license;
}
