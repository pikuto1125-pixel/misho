import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateLicenseKey, validateLicenseKey, maskLicenseKey, checksumChar } from '../src/keygen.js';

test('生成キーは規定形式で、自己検証に通る', () => {
  const key = generateLicenseKey('PACK');
  assert.match(key, /^PACK-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]$/);
  assert.equal(validateLicenseKey(key), true);
});

test('1 文字改竄でチェックサム不一致を検出する', () => {
  const key = generateLicenseKey('PACK');
  const i = 6; // 本体先頭
  const ch = key[i] === 'A' ? 'B' : 'A';
  const tampered = key.slice(0, i) + ch + key.slice(i + 1);
  assert.equal(validateLicenseKey(tampered), false);
});

test('小文字・前後空白の入力は正規化して受理する', () => {
  const key = generateLicenseKey('KEY');
  assert.equal(validateLicenseKey(`  ${key.toLowerCase()}  `), true);
});

test('1000 本生成して重複なし', () => {
  const seen = new Set();
  for (let i = 0; i < 1000; i++) seen.add(generateLicenseKey('KEY'));
  assert.equal(seen.size, 1000);
});

test('紛らわしい文字を含む prefix は拒否する（I/L/O/U 除外）', () => {
  assert.throws(() => generateLicenseKey('RAIL')); // I,L を含む
  assert.throws(() => generateLicenseKey('LOO'));
  assert.throws(() => generateLicenseKey('X')); // 短すぎ
});

test('マスクは末尾グループを隠す（ログ安全）', () => {
  const key = generateLicenseKey('PACK');
  const masked = maskLicenseKey(key);
  assert.match(masked, /^PACK-[0-9A-HJKMNP-TV-Z]{4}-\*\*\*\*-\*\*\*\*-\*\*\*\*-\*$/);
  assert.notEqual(masked, key);
});

test('checksumChar は決定的', () => {
  assert.equal(checksumChar('ABC123'), checksumChar('ABC123'));
});
