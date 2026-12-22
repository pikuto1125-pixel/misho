// 配布している見本の設定が、そのまま動くこと（手順どおりに始めた人が最初につまずかない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { MemoryStore } from '../../core/src/store.js';
import { complianceReport } from '../../core/legal/report.js';

const EXAMPLE = fileURLToPath(new URL('../config.example.json', import.meta.url));
const CHECK = fileURLToPath(new URL('../../scripts/check-config.mjs', import.meta.url));
const example = () => JSON.parse(readFileSync(EXAMPLE, 'utf8'));

test('見本の設定は指摘ゼロで、そのまま店が起動する', () => {
  const { ok, text } = complianceReport(example());
  assert.ok(ok);
  assert.ok(text.includes('major 0 / minor 0 / warn 0'), text);
  const secrets = { stripeSecretKey: 'sk_test_x', stripeWebhookSecret: 'whsec_x', downloadTokenSecret: 'x'.repeat(16) };
  assert.doesNotThrow(() => createApp({ store: new MemoryStore(), config: example(), secrets, files: {} }));
});

test('npm run check：合格なら終了コード 0、不備・読めない設定なら 1', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'misho-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.match(execFileSync(process.execPath, [CHECK, EXAMPLE], { encoding: 'utf8' }), /合格/);

  const config = example();
  delete config.legal.contactEmail;
  config.keyPrefix = 'SAMPLE';
  const cases = [
    [JSON.stringify(config), /contactEmail/],
    [JSON.stringify({ ...example(), keyPrefix: 'SAMPLE' }), /C12_SETTING_VALUE/],
    [JSON.stringify({ ...example(), legal: undefined }), /config\.legal/],
    ['{', /設定を読めません/],
  ];
  for (const [i, [body, expected]] of cases.entries()) {
    const path = join(dir, `${i}.json`);
    writeFileSync(path, body);
    const r = spawnSync(process.execPath, [CHECK, path], { encoding: 'utf8' });
    assert.equal(r.status, 1, String(i));
    assert.match(r.stdout + r.stderr, expected);
  }
});
