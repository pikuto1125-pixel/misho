// 貼り付けて調べるページ（check/）。ブラウザを使わずに、出す内容と「どこにも送らない」という約束を確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { look, SAMPLE } from '../../check/view.js';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const ids = (items) => items.map((i) => i.id);

test('見本は、未記入が 1 つ・確認が 2 つになる', () => {
  const r = look(SAMPLE);
  assert.deepEqual([ids(r.missing), ids(r.review), r.message], [['PHONE'], ['PRICE', 'RETURNS'], '']);
});

test('直した見本は、書きもれなしになる', () => {
  const fixed = SAMPLE.replace('1,500円', '1,500円（税込）').replace('返品はお受けできません', '返品はお受けできません。ファイルが壊れていた場合は送り直します').concat('\n電話番号\t請求があれば遅滞なく開示します');
  assert.deepEqual([look(fixed).missing, look(fixed).review, look(fixed).message], [[], [], '書きもれは見つかりませんでした。']);
});

test('調べられないときは、何をすればよいかを出し、未記入とは言わない', () => {
  for (const [text, message] of [['', /次のことを書きます/], ['  \n', /次のことを書きます/], ['https://example.com/law', /文章を貼り付けて/], ['example.com', /文章を貼り付けて/], ['こんにちは。今日の天気です。', /ほとんど見つかりません/]]) {
    const r = look(text);
    assert.match(r.message, message, text);
    assert.deepEqual([r.missing, r.review], [[], []]);
    assert.ok(r.rows.length > 10 && r.rows.every((row) => row.how && !row.status));
  }
});

test('HTML と文章の両方を受け取ったら、よく読み取れたほうを使う', () => {
  const html = `<table>${SAMPLE.split('\n').slice(1).map((l) => `<tr><td>${l.replace('\t', '</td><td>')}</td></tr>`).join('')}</table>`;
  const flat = SAMPLE.replaceAll('\t', '').replaceAll('\n', '');
  assert.deepEqual(ids(look(flat, html).missing), ['PHONE']);
  assert.deepEqual(ids(look(SAMPLE, '<p>空の HTML</p>').missing), ['PHONE']);
});

test('Stripe を使っていないと選ぶと、Stripe だけが求める項目が消える。BASE の店のページでは、選ばなくても消える', () => {
  const rows = (r) => ids(r.rows);
  assert.ok(rows(look('')).includes('EMAIL') && look('').stripe);
  const guide = look('', '', { stripe: false });
  assert.deepEqual([guide.stripe, rows(guide).includes('EMAIL'), rows(guide).includes('RESPONSIBLE_PERSON')], [false, false, true]); // 責任者の氏名は、法人なら法律でも必要
  const off = look(SAMPLE, '', { stripe: false });
  assert.deepEqual([rows(off).includes('EMAIL'), ids(off.review), off.note], [false, ['PRICE'], '']);
  const shop = `${SAMPLE}\n事業者の連絡先\n営業時間・ショップ情報など\n`;
  assert.deepEqual([look(shop).stripe, rows(look(shop)).includes('EMAIL')], [false, false]);
  assert.match(look(shop).note, /BASE の店/);
  assert.deepEqual([look(shop, '', { stripe: true }).note, rows(look(shop, '', { stripe: true })).includes('EMAIL')], ['', true]);
});

test('ページは、外部のファイルを読み込まず、通信もしない', () => {
  const html = read('check/index.html');
  const policy = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  for (const rule of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "script-src 'self'", "style-src 'self'"]) assert.ok(policy.includes(rule), rule);
  assert.deepEqual([...html.matchAll(/<(?:script|link|img|iframe)[^>]+(?:src|href)="([^"]+)"/g)].map((m) => m[1]), ['icon.svg', 'style.css', 'app.js']);
  assert.doesNotMatch(read('check/style.css'), /url\(|@import/);
  for (const file of ['check/app.js', 'check/view.js', 'core/legal/disclosure.js', 'core/legal/pagetext.js']) assert.doesNotMatch(read(file), /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|from 'node:|localStorage|document\.cookie/, file);
});
