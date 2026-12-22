// 本物の Workers 実行環境（workerd）とローカルの D1 / R2 で店を起動し、
// 「支払い通知 → 鍵の発行 → ダウンロード → 領収書」までを通す。Stripe には接続しない。
//   npm run smoke
// 手元の worker/config.json や .dev.vars には触れない（一時フォルダに写して動かす）。
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { signStripePayload } from '../core/src/webhook.js';
import { VERSION } from '../core/src/version.js';

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const WEBHOOK_SECRET = 'whsec_smoke_0123456789';
const ADMIN_TOKEN = 'smoke-admin-token';
const FILE_BODY = 'smoke test file';
const windows = process.platform === 'win32';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'misho-smoke-'));
const worker = join(dir, 'worker');
const state = join(dir, 'state');
cpSync(join(root, 'core'), join(dir, 'core'), { recursive: true });
for (const name of ['src', 'migrations']) cpSync(join(root, 'worker', name), join(worker, name), { recursive: true });
cpSync(join(root, 'worker/config.example.json'), join(worker, 'config.json'));
cpSync(join(root, 'worker/wrangler.toml.example'), join(worker, 'wrangler.toml'));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
writeFileSync(join(dir, 'guide.pdf'), FILE_BODY);
writeFileSync(
  join(worker, '.dev.vars'),
  [`STRIPE_SECRET_KEY=sk_test_smoke`, `STRIPE_WEBHOOK_SECRET=${WEBHOOK_SECRET}`, `DOWNLOAD_TOKEN_SECRET=smoke-download-secret`, `ADMIN_TOKEN=${ADMIN_TOKEN}`].join('\n')
);

const options = { cwd: worker, shell: windows, env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' } };
const wrangler = (...args) => ['--yes', 'wrangler@4', ...args, '--persist-to', state];
function run(...args) {
  const r = spawnSync('npx', wrangler(...args), { ...options, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`wrangler ${args.join(' ')} が失敗\n${r.stdout}\n${r.stderr}`);
}

const config = JSON.parse(readFileSync(join(worker, 'config.json'), 'utf8'));
const [[productId, product]] = Object.entries(config.products);
const session = {
  id: 'cs_smoke',
  payment_status: 'paid',
  amount_total: product.amountJpy,
  currency: 'jpy',
  customer_details: { email: 'buyer@example.com' },
  metadata: { productIds: productId, productId },
};
const get = (path, headers = {}) => fetch(BASE + path, { headers });
function notify(secret) {
  const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: session } });
  return fetch(`${BASE}/webhook/stripe`, { method: 'POST', body, headers: { 'stripe-signature': signStripePayload(body, secret) } });
}

async function waitUntilReady(child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error('wrangler dev が終了しました');
    try {
      if ((await get('/healthz')).ok) return;
    } catch {
      // まだ起動していない
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('起動を待てませんでした');
}

async function check(label, fn) {
  await fn();
  console.log(`✔ ${label}`);
}

let child;
let log = '';
try {
  run('d1', 'migrations', 'apply', 'misho', '--local');
  run('r2', 'object', 'put', `misho-files/${Object.values(config.files)[0].r2Key}`, `--file=${join(dir, 'guide.pdf')}`, '--local');
  child = spawn('npx', wrangler('dev', '--port', String(PORT), '--ip', '127.0.0.1'), { ...options, detached: !windows });
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  await waitUntilReady(child);

  await check('起動して版を返す', async () => assert.deepEqual(await (await get('/healthz')).json(), { ok: true, version: VERSION }));
  await check('商品ページと法表記 3 ページを表示する', async () => {
    assert.ok((await (await get('/')).text()).includes(product.name));
    for (const doc of ['tokusho', 'terms', 'privacy']) assert.equal((await get(`/legal/${doc}`)).status, 200, doc);
  });
  await check('署名の合わない支払い通知を拒否する', async () => assert.equal((await notify('whsec_wrong_0123456789')).status, 400));
  await check('支払い通知で注文を作り、再送では増やさない', async () => {
    assert.equal((await (await notify(WEBHOOK_SECRET)).json()).created, true);
    assert.equal((await (await notify(WEBHOOK_SECRET)).json()).duplicate, true);
  });
  await check('鍵とファイルを渡す', async () => {
    const order = await (await get('/api/order?session_id=cs_smoke')).json();
    assert.match(order.licenseKey, new RegExp(`^${config.keyPrefix}-`));
    assert.equal(await (await get(order.downloads[0].path)).text(), FILE_BODY);
    assert.ok((await (await get('/thanks?session_id=cs_smoke')).text()).includes(order.licenseKey));
  });
  await check('領収書を表示する', async () => {
    const receipt = await (await get('/receipt?session_id=cs_smoke')).text();
    assert.ok(receipt.includes(product.name) && receipt.includes(`¥${product.amountJpy.toLocaleString('ja-JP')}`));
  });
  await check('管理 API は正しいトークンだけに応答する', async () => {
    assert.equal((await get('/api/admin/summary', { authorization: 'Bearer wrong' })).status, 401);
    const summary = await (await get('/api/admin/summary', { authorization: `Bearer ${ADMIN_TOKEN}` })).json();
    assert.deepEqual([summary.orderCount, summary.revenue], [1, product.amountJpy]);
  });
  console.log('すべて通りました');
} catch (err) {
  console.error(err, `\n--- wrangler dev の出力 ---\n${log}`);
  process.exitCode = 1;
} finally {
  if (child?.pid && child.exitCode === null) {
    if (windows) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
    else process.kill(-child.pid, 'SIGTERM');
  }
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
