// 署名付きダウンロードトークン（stateless・期限付き）
// 形式: base64url(orderId|fileId|expiresAtMs) + "." + HMAC-SHA256(base64url)
// ダウンロード回数制限は store 側（D1）で管理し、トークン自体は短命に保つ。
import crypto from 'node:crypto';

function hmac(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

export function signDownloadToken({ orderId, fileId, expiresAt }, secret) {
  if (!orderId || !fileId || !Number.isFinite(expiresAt)) throw new Error('invalid token fields');
  if (!secret || secret.length < 16) throw new Error('secret too short (>=16 chars)');
  if (String(orderId).includes('|') || String(fileId).includes('|')) throw new Error('fields must not contain "|"');
  const payload = `${orderId}|${fileId}|${expiresAt}`;
  return `${Buffer.from(payload).toString('base64url')}.${hmac(payload, secret)}`;
}

export function verifyDownloadToken(token, secret, now = Date.now()) {
  // fail-closed：形式不備・署名不一致・期限切れ、すべて ok:false
  if (typeof token !== 'string' || token.length > 1024) return { ok: false, reason: 'format' };
  const i = token.lastIndexOf('.');
  if (i <= 0) return { ok: false, reason: 'format' };
  const p64 = token.slice(0, i);
  const sig = token.slice(i + 1);
  let payload;
  try {
    payload = Buffer.from(p64, 'base64url').toString();
  } catch {
    return { ok: false, reason: 'format' };
  }
  const expect = hmac(payload, secret);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expect);
  if (sigBuf.length !== expBuf.length) return { ok: false, reason: 'signature' };
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return { ok: false, reason: 'signature' };
  const parts = payload.split('|');
  if (parts.length !== 3) return { ok: false, reason: 'format' };
  const [orderId, fileId, expStr] = parts;
  const expiresAt = Number(expStr);
  if (!Number.isFinite(expiresAt)) return { ok: false, reason: 'format' };
  if (now > expiresAt) return { ok: false, reason: 'expired' };
  return { ok: true, orderId, fileId, expiresAt };
}
