// ライセンスキー生成・検証
// 形式: PREFIX-XXXX-XXXX-XXXX-XXXX-C
//   - Crockford Base32（紛らわしい I/L/O/U を除外）
//   - 末尾 C = prefix+本体 16 文字に対する checksum 1 文字（手入力ミス即検出）
import crypto from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford Base32

export function checksumChar(s) {
  let acc = 0;
  for (const ch of s) acc = (acc * 37 + ch.charCodeAt(0)) % 32;
  return ALPHABET[acc];
}

// 接頭辞に使えるのは、本体と同じ文字だけ（見間違えやすい I / L / O / U を除く）
export const isValidKeyPrefix = (prefix) => typeof prefix === 'string' && /^[0-9A-HJKMNP-TV-Z]{2,8}$/.test(prefix);

export function generateLicenseKey(prefix = 'KEY') {
  if (!isValidKeyPrefix(prefix)) {
    throw new Error(`invalid prefix: ${prefix}（I / L / O / U を除く半角英大文字と数字 2-8 字）`);
  }
  const bytes = crypto.randomBytes(16);
  let body = '';
  for (const b of bytes) body += ALPHABET[b % 32];
  body = body.slice(0, 16);
  const groups = body.match(/.{4}/g).join('-');
  return `${prefix}-${groups}-${checksumChar(prefix + body)}`;
}

export function validateLicenseKey(key) {
  if (typeof key !== 'string') return false;
  const m = /^([0-9A-HJKMNP-TV-Z]{2,8})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z])$/.exec(key.trim().toUpperCase());
  if (!m) return false;
  const [, prefix, a, b, c, d, chk] = m;
  return checksumChar(prefix + a + b + c + d) === chk;
}

// ログ・通知用マスク（ライセンスキーは秘匿情報。全文をログに出さない）
export function maskLicenseKey(key) {
  if (typeof key !== 'string' || key.length < 8) return '****';
  const parts = key.split('-');
  if (parts.length < 3) return key.slice(0, 4) + '-****';
  return `${parts[0]}-${parts[1]}-****-****-****-*`;
}
