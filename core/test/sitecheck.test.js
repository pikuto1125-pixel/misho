// 公開中のサイトから特商法表記のページを探して調べる処理と、misho check コマンド。
// 本物のサイトには接続せず、手元に立てたサーバーで、文字コード・転送・エラーまで含めて確かめる。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSite, decodeText } from '../legal/sitecheck.js';
import { disclosureReport } from '../legal/report.js';
import { checkDisclosure } from '../legal/disclosure.js';
import { VERSION } from '../src/version.js';

const ROWS = [
  ['販売業者', '山田花子'], ['運営統括責任者', '山田花子'], ['所在地', '東京都千代田区架空町1-1'], ['電話番号', '03-9999-0001'], ['メールアドレス', 'shop@hanako.example'],
  ['販売価格', '各商品のページに税込で表示'], ['商品代金以外の必要料金', 'なし'], ['お支払い方法', 'クレジットカード'], ['お支払い時期', 'ご注文時'], ['引渡時期', '決済後すぐ'],
  ['返品', '不良品は交換します。お客様都合の返品はお受けできません。'], ['動作環境', '最新のブラウザ'],
];
const table = (rows) => `<table>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</table>`;
const html = (title, body, head = '') => `<!DOCTYPE html><html><head><title>${title}</title>${head}</head><body>${body}</body></html>`;
const DISCLOSURE = html('特定商取引法に基づく表記', `<h1>特定商取引法に基づく表記</h1>${table(ROWS)}`);
const GA = '<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST000000"></script>';

// Node には日本語の文字コードへの変換が無いので、読み取り側の対応表を逆引きして作る
function encode(text, charset) {
  const decoder = new TextDecoder(charset);
  const bytes = new Map();
  for (let lead = 0x81; lead <= 0xfe; lead += 1) {
    for (let trail = 0x40; trail <= 0xfe; trail += 1) {
      const c = decoder.decode(Uint8Array.of(lead, trail));
      if (c.length === 1 && c !== '\ufffd' && !bytes.has(c)) bytes.set(c, [lead, trail]);
    }
  }
  return Uint8Array.from([...text].flatMap((c) => (c.charCodeAt(0) < 0x80 ? [c.charCodeAt(0)] : bytes.get(c))));
}

const PAGES = {
  '/tokusho.html': DISCLOSURE,
  '/': html('花子の店', '<a href="/about">店について</a><a href="tokusho.html#top"><span>特定商取引法</span>に基づく表記</a>'),
  '/by-address': html('Hanako', '<a href="/tokusho.html">Legal notice</a>'),
  // ご利用案内のページ：項目名は揃って見えるが、本物の表記は別にある
  '/guide': html('ご利用案内', `${table(ROWS.filter(([k]) => ['お支払い方法', '販売価格', '返品', '引渡時期'].includes(k)))}<a href="/tokusho.html">特定商取引法に基づく表記</a>`),
  // 1 つ目のリンク先は見出しの無い表記、2 つ目は法律の解説
  '/two-links': html('花子の店', '<a href="/untitled">特商法</a><a href="/privacy-old">特定商取引法の解説</a>'),
  '/untitled': html('会社案内', table(ROWS)),
  // BASE の店：どのページにも、特商法表記へのリンクがある
  '/base-shop': html('特定商取引法に基づく表記', `${ROWS.map(([k, v]) => `<h3>${k === '電話番号' ? '事業者の連絡先' : k}</h3><p>${v}</p>`).join('')}<h3>営業時間・ショップ情報など</h3><p>不定休</p><a href="/tokusho.html">特定商取引法に基づく表記</a>`),
  '/anchor': html('花子の店', '<a href="#law">特定商取引法に基づく表記</a><p>準備中です</p>'),
  '/no-link': html('花子の店', '<a href="/about">店について</a><p>ようこそ</p>'),
  '/script-only': html('花子の店', '<div id="root"></div><script src="/app.js"></script>'),
  '/to-script-only': html('花子の店', '<a href="/script-only">特定商取引法に基づく表記</a>'),
  '/ga': html('花子の店', '<a href="/tokusho.html">特定商取引法に基づく表記</a><a href="/privacy">プライバシーポリシー</a>', GA),
  '/ga-silent': html('花子の店', '<a href="/tokusho.html">特定商取引法に基づく表記</a><a href="/privacy-old">プライバシーポリシー</a>', GA),
  '/ga-no-link': html('花子の店', '<a href="/tokusho.html">特定商取引法に基づく表記</a>', GA),
  '/privacy': html('プライバシーポリシー', '<p>当サイトは Google アナリティクスを利用しています。</p>'),
  '/privacy-old': html('プライバシーポリシー', '<p>個人情報を適切に取り扱います。</p>'),
};
let server;
let base;
let requests;
before(async () => {
  server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const send = (type, body, status = 200, headers = {}) => res.writeHead(status, { ...(type && { 'content-type': type }), ...headers }).end(body);
    if (req.url === '/moved') return send('', '', 302, { location: '/tokusho.html' });
    if (req.url === '/sjis-header') return send('text/html; charset=Shift_JIS', encode(DISCLOSURE, 'shift_jis'));
    if (req.url === '/sjis-meta') return send('text/html', encode(DISCLOSURE.replace('<head>', '<head><meta http-equiv="Content-Type" content="text/html; charset=shift_jis">'), 'shift_jis'));
    if (req.url === '/eucjp-undeclared') return send('text/html', encode(DISCLOSURE, 'euc-jp'));
    if (req.url === '/refused') return send('text/html', 'Forbidden', 403);
    if (req.url === '/image') return send('image/png', 'x');
    if (PAGES[req.url]) return send('text/html; charset=utf-8', PAGES[req.url]);
    return send('text/html', 'not found', 404);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
const site = (path) => {
  requests = [];
  return checkSite(base + path);
};
const flagged = (r) => r.items.filter((i) => ['missing', 'review'].includes(i.status)).map((i) => i.id);

test('特商法表記のページを直接指定すると、そのページだけを読んで調べる', async () => {
  const r = await site('/tokusho.html');
  assert.deepEqual([r.ok, flagged(r), r.url, r.from], [true, [], `${base}/tokusho.html`, null]);
  assert.deepEqual(requests, ['GET /tokusho.html']);
});

test('トップページを指定すると、リンクをたどって探す', async () => {
  for (const path of ['/', '/by-address', '/guide']) {
    const r = await site(path);
    assert.deepEqual([r.ok, r.url, r.from], [true, `${base}/tokusho.html`, base + path], path);
    assert.equal(requests.length, 2);
  }
});

test('リンクが複数あるときは、いちばん項目が揃っているページを選ぶ', async () => {
  const r = await site('/two-links');
  assert.equal(r.url, `${base}/untitled`);
  assert.deepEqual(flagged(r), ['TITLE']);
});

test('BASE の店の表記を直接指定すると、リンクをたどらずに、そのページだけを読む', async () => {
  const r = await site('/base-shop');
  assert.deepEqual([r.host, r.url, requests], ['BASE', `${base}/base-shop`, ['GET /base-shop']]);
});

test('Stripe だけが求める項目を外して調べる', async () => {
  assert.deepEqual(flagged(await site('/untitled')), ['TITLE']);
  assert.deepEqual(flagged(await checkSite(`${base}/untitled`, { stripe: false })), []);
  const [on, off] = [await run(['check', `${base}/untitled`]), await run(['check', `${base}/untitled`, '--no-stripe'])];
  assert.match(on.stdout, /確認が必要 1 件/);
  assert.doesNotMatch(off.stdout, /確認が必要/);
});

test('転送と、日本語の文字コードに対応する', async () => {
  assert.equal((await site('/moved')).url, `${base}/tokusho.html`);
  for (const path of ['/sjis-header', '/sjis-meta', '/eucjp-undeclared']) assert.deepEqual(flagged(await site(path)), [], path);
  // PowerShell が保存したファイル（UTF-16）と、存在しない文字コード名
  const utf16 = Uint8Array.from([0xff, 0xfe, ...[...DISCLOSURE].flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8])]);
  assert.match(decodeText(utf16), /販売業者/);
  assert.equal(decodeText(new TextEncoder().encode('日本語'), 'text/html; charset=unknown-9'), '日本語');
});

test('調べられなかったときは、理由を示して失敗する（問題なしとは言わない）', async () => {
  await assert.rejects(site('/no-link'), /ページが見つかりません/);
  await assert.rejects(site('/anchor'), /ページが見つかりません/); // 同じページの中へのリンクは、もう一度読みに行かない
  assert.equal(requests.length, 1);
  await assert.rejects(site('/script-only'), /JavaScript で表示するページは読めません/);
  await assert.rejects(site('/to-script-only'), /JavaScript で表示するページは読めません/);
  await assert.rejects(site('/missing'), /HTTP 404）$/);
  await assert.rejects(site('/refused'), /HTTP 403）\n自動でのアクセスを断られました。ブラウザで/);
  await assert.rejects(site('/image'), /HTML のページではありません/);
  await assert.rejects(checkSite('http://127.0.0.1:1/'), /ページを開けません/);
  const timeout = () => Promise.reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }));
  await assert.rejects(checkSite('https://slow.example/', { fetchImpl: timeout }), /応答がありません/);
});

test('Google アナリティクスを使っているのに、プライバシーポリシーに記載が無ければ確認を促す', async () => {
  const analytics = async (path) => (await site(path)).items.find((i) => i.id === 'ANALYTICS');
  assert.equal((await analytics('/ga')).status, 'ok');
  assert.match((await analytics('/ga-silent')).note, /記載が見つかりません/);
  assert.match((await analytics('/ga-no-link')).note, /リンクが見つかりません/);
  assert.equal(await analytics('/'), undefined);
});

test('報告には、見つからない項目と、その項目を誰が求めているかが載る', () => {
  const report = (rows) => disclosureReport({ ...checkDisclosure(html('特定商取引法に基づく表記', table(rows))), url: 'https://hanako.example/law' });
  const text = report(ROWS.filter(([k]) => k !== '電話番号' && k !== '運営統括責任者'));
  assert.match(text, /❌ 見つからない 1 件\n {2}電話番号（特定商取引法・Stripe）\n/);
  assert.match(text, /⚠️ 確認が必要 1 件\n {2}運営統括責任者（Stripe）\n/);
  assert.match(text, /https:\/\/hanako\.example\/law/);
  assert.match(text, /適法かは判断していません/);
  assert.doesNotMatch(report(ROWS), /❌|⚠️/);
});

// ---- コマンド ----

const dir = mkdtempSync(join(tmpdir(), 'misho-check-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const bin = fileURLToPath(new URL('../../bin/misho.mjs', import.meta.url));
const run = (args, stdin = '') =>
  new Promise((resolve) => {
    requests = [];
    const child = execFile(process.execPath, [bin, ...args], (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
    child.stdin.end(stdin);
  });
const file = (name, content) => {
  writeFileSync(join(dir, name), content);
  return join(dir, name);
};

test('misho check: 終了コードは 0=見つからない項目なし / 1=あり / 2=調べられなかった', async () => {
  const good = file('good.html', DISCLOSURE);
  const bad = file('bad.txt', `特定商取引法に基づく表記\n${ROWS.slice(1).map((r) => r.join('\t')).join('\n')}`);
  assert.equal((await run(['check', good])).code, 0);
  const missing = await run(['check', bad]);
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /❌ 見つからない 1 件\n {2}販売業者の氏名・名称/);
  assert.equal((await run(['check', `${base}/`])).code, 0);
  for (const args of [['check', `${base}/no-link`], ['check', join(dir, 'nothing.html')], ['check'], ['chekc', good], ['check', good, '--jsno']]) {
    const r = await run(args);
    assert.equal(r.code, 2, args.join(' '));
    assert.equal(r.stdout, '');
    assert.notEqual(r.stderr, '');
  }
});

test('misho check: 標準入力・JSON 出力・店の設定ファイルに対応する', async () => {
  const piped = await run(['check', '-', '--json'], DISCLOSURE);
  assert.equal(piped.code, 0);
  assert.equal(JSON.parse(piped.stdout).items.find((i) => i.id === 'NAME').status, 'ok');
  const example = fileURLToPath(new URL('../../worker/config.example.json', import.meta.url));
  assert.match((await run(['check', example])).stdout, /コンプライアンスチェック合格/);
  const broken = file('config.json', JSON.stringify({ products: {} }));
  assert.equal((await run(['check', broken])).code, 1);
});

test('misho: 使い方とバージョンを表示する', async () => {
  assert.equal((await run(['--version'])).stdout.trim(), VERSION);
  for (const args of [[], ['--help']]) assert.match((await run(args)).stdout, /misho check <URL>/);
});
