import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signDownloadToken, verifyDownloadToken } from '../src/token.js';

const SECRET = 'test-secret-0123456789abcdef';
const fields = { orderId: 'ord_abc', fileId: 'file_main', expiresAt: Date.now() + 60_000 };

test('署名 → 検証 roundtrip', () => {
  const token = signDownloadToken(fields, SECRET);
  const v = verifyDownloadToken(token, SECRET);
  assert.equal(v.ok, true);
  assert.equal(v.orderId, fields.orderId);
  assert.equal(v.fileId, fields.fileId);
  assert.equal(v.expiresAt, fields.expiresAt);
});

test('期限切れは expired', () => {
  const token = signDownloadToken({ ...fields, expiresAt: Date.now() - 1000 }, SECRET);
  assert.equal(verifyDownloadToken(token, SECRET).reason, 'expired');
});

test('署名改竄は signature（fail-closed）：どの 1 文字を変えても通らない', () => {
  const token = signDownloadToken(fields, SECRET);
  for (let i = token.lastIndexOf('.') + 1; i < token.length; i++) {
    const tampered = token.slice(0, i) + (token[i] === 'A' ? 'B' : 'A') + token.slice(i + 1);
    assert.equal(verifyDownloadToken(tampered, SECRET).reason, 'signature', `${i} 文字目`);
  }
});

test('別 secret は signature', () => {
  const token = signDownloadToken(fields, SECRET);
  assert.equal(verifyDownloadToken(token, 'another-secret-0123456789').reason, 'signature');
});

test('payload 改竄（orderId すり替え）を検出する', () => {
  const token = signDownloadToken(fields, SECRET);
  const [, sig] = [token.slice(0, token.lastIndexOf('.')), token.slice(token.lastIndexOf('.') + 1)];
  const forged = Buffer.from(`ord_evil|${fields.fileId}|${fields.expiresAt}`).toString('base64url') + '.' + sig;
  assert.equal(verifyDownloadToken(forged, SECRET).ok, false);
});

test('不正形式は format（fail-closed）', () => {
  for (const bad of ['', 'no-dot', '.', 'a.b.c.d', null, undefined, 123, 'x'.repeat(2000)]) {
    assert.equal(verifyDownloadToken(bad, SECRET).ok, false, `input: ${String(bad).slice(0, 20)}`);
  }
});

test('区切り文字を含むフィールド・短い secret は sign 時に拒否', () => {
  assert.throws(() => signDownloadToken({ ...fields, orderId: 'a|b' }, SECRET));
  assert.throws(() => signDownloadToken(fields, 'short'));
});
