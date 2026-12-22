// Stripe webhook：署名検証（fail-closed）と注文処理（冪等）
// 教訓 embed：
//   - parse 失敗を握りつぶして通すの禁止（fail-open 盲点カタログ 2026-06-05）→ 不備は全て reject
//   - 二重 webhook（Stripe は at-least-once 配送）→ session.id 冪等 + store 側 UNIQUE で原子化
//   - 不明 product → license を発行しない（orphan として記録のみ）
import crypto from 'node:crypto';
import { generateLicenseKey } from './keygen.js';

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

  // 冪等：既存注文があれば何も増やさない
  const existing = await store.getOrderBySession(session.id);
  if (existing) {
    return { handled: true, duplicate: true, order: existing };
  }

  // カート（複数商品）：metadata.productIds(CSV) が正典。無ければ従来の単一 productId 経路へ（後方互換）。
  if (session.metadata?.productIds != null) {
    return await handleMultiOrder({ session, store, config, now });
  }

  const productId = session.metadata?.productId ?? null;
  const product = productId ? config.products?.[productId] : undefined;
  if (!product) {
    // 不明商品に license を発行しない（fail-closed）。突合用に記録だけ残す
    await store.appendEvent({ type: 'orphan_session', sessionId: session.id, productId });
    return { handled: true, orphan: true, sessionId: session.id };
  }
  if (!Number.isInteger(session.amount_total)) {
    await store.appendEvent({ type: 'invalid_amount', sessionId: session.id });
    return { handled: true, orphan: true, reason: 'invalid_amount', sessionId: session.id };
  }

  const order = {
    id: `ord_${crypto.randomBytes(8).toString('hex')}`,
    sessionId: session.id,
    productId,
    email: session.customer_details?.email ?? null,
    amountTotal: session.amount_total, // JPY はゼロ小数通貨：常に整数
    currency: session.currency ?? 'jpy',
    paidAt: now,
  };
  const put = await store.putOrder(order);
  if (!put.inserted) {
    // 並行 webhook に負けた側：勝った側の注文を正とする
    return { handled: true, duplicate: true, order: put.order };
  }

  let license = null;
  if (product.license !== false) {
    license = await store.putLicense(order.id, {
      key: generateLicenseKey(config.keyPrefix ?? 'KEY'),
      productId,
      issuedAt: now,
    });
  }
  for (const file of product.files ?? []) {
    await store.grantDownload(order.id, file.id, config.maxDownloads ?? 5);
  }
  await store.appendEvent({ type: 'order_created', orderId: order.id, sessionId: session.id, productId });
  return { handled: true, created: true, order, license };
}

// カート（複数商品まとめ買い）の確定処理。単一経路と同じ不変条件を保つ：
//   - session_id UNIQUE（putOrder）で二重注文を原子的に防ぐ
//   - 未知 product が 1 つでも混ざれば「全体」orphan（部分注文を作らない fail-closed）
//   - 商品ごとに license（license:false は鍵なし）・file 毎に DL grant。order_items は冪等
async function handleMultiOrder({ session, store, config, now }) {
  const ids = [...new Set(String(session.metadata.productIds).split(',').map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0) {
    await store.appendEvent({ type: 'orphan_session', sessionId: session.id, reason: 'empty_product_ids' });
    return { handled: true, orphan: true, sessionId: session.id };
  }
  const resolved = ids.map((id) => [id, config.products?.[id]]);
  if (resolved.some(([, p]) => !p)) {
    // 1 つでも不明なら部分注文を作らず全体を orphan（突合用に記録）
    await store.appendEvent({ type: 'orphan_session', sessionId: session.id, productIds: ids.join(',') });
    return { handled: true, orphan: true, sessionId: session.id };
  }
  if (!Number.isInteger(session.amount_total)) {
    await store.appendEvent({ type: 'invalid_amount', sessionId: session.id });
    return { handled: true, orphan: true, reason: 'invalid_amount', sessionId: session.id };
  }

  const order = {
    id: `ord_${crypto.randomBytes(8).toString('hex')}`,
    sessionId: session.id,
    productId: ids[0], // 代表（orders.product_id 単一カラム互換・全商品は order_items 側）
    email: session.customer_details?.email ?? null,
    amountTotal: session.amount_total, // JPY ゼロ小数：常に整数（Stripe 合計を信頼）
    currency: session.currency ?? 'jpy',
    paidAt: now,
  };
  const put = await store.putOrder(order);
  if (!put.inserted) {
    // 並行 webhook に負けた側：勝った側の注文を正とする
    return { handled: true, duplicate: true, order: put.order };
  }

  for (const [id, product] of resolved) {
    const licenseKey = product.license !== false ? generateLicenseKey(config.keyPrefix ?? 'KEY') : null;
    await store.putOrderItem(order.id, { productId: id, licenseKey, issuedAt: now });
    for (const file of product.files ?? []) {
      await store.grantDownload(order.id, file.id, config.maxDownloads ?? 5);
    }
  }
  await store.appendEvent({ type: 'order_created', orderId: order.id, sessionId: session.id, productIds: ids.join(',') });
  return { handled: true, created: true, order };
}
