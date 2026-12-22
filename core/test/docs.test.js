// 説明書きとコードの食い違いを防ぐ（検査を足したのに README の数が古いまま、リンク切れ、など）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { CHECK_IDS } from '../legal/checklist.js';
import { VERSION } from '../src/version.js';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('README の検査項目の数が、コードと一致する', () => {
  const configChecks = new Set(read('core/src/checkout.js').match(/'C\d+_[A-Z_]+'/g));
  assert.ok(read('README.md').includes(`${CHECK_IDS.length} checks on the documents and ${configChecks.size} on the configuration`));
  assert.ok(read('README.ja.md').includes(`文書 ${CHECK_IDS.length} 項目・設定 ${configChecks.size} 項目`));
});

test('CHANGELOG に、いまの版の項目がある', () => {
  assert.match(read('CHANGELOG.md'), new RegExp(`^## ${VERSION.replaceAll('.', '\\.')} `, 'm'));
});

test('説明書きの中の相対リンクが、すべて実在する', () => {
  for (const file of ['README.md', 'README.ja.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md']) {
    for (const [, target] of read(file).matchAll(/\]\((?!https?:|#)([^)#]+)[^)]*\)/g)) {
      assert.ok(existsSync(new URL(`../../${target}`, import.meta.url)), `${file} → ${target}`);
    }
  }
});
