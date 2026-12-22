// D1Store 統合テスト — 実 SQLite エンジンに対するアダプタ検証（本番キー切替前の最終ゲート）
//
// なぜ必要か：app.test.js は MemoryStore（インメモリ fake）で router を検証している。
// 本番（index.js）は D1Store（Cloudflare D1 アダプタ）を注入する。D1Store は
// 「MemoryStore と同一 interface」を主張するが、実 SQL に対する挙動は未検証だった。
// 本ファイルは node:sqlite（Node 標準・依存ゼロ・実 SQLite エンジン）で D1 の最小 interface を
// 再現し（support/d1.js）、(A) MemoryStore とのパリティ (B) 本番経路のフル E2E (C) DB レベルの冪等防御
// (D) 条件付き減算の RMW race 防御 を実 SQL で実証する。
//
// 忠実性の範囲：D1 も SQLite ベースのため prepare/bind/run/first/all と meta.changes、
// UNIQUE 制約・INSERT OR IGNORE・条件付き UPDATE の挙動はエンジン同一。本番 workerd D1 特有の
// 型強制やエラー文言の微差は対象外（それは本番テストキー環境のフル E2E で別途実証済み）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './support/d1.js';
import { D1Store } from '../src/d1store.js';
import { MemoryStore } from '../../core/src/store.js';
import { createApp } from '../src/app.js';
import { signStripePayload } from '../../core/src/webhook.js';

// ---- app.test.js と同等のフィクスチャ（テスト独立性のためローカル定義）----
const SECRETS = {
  stripeSecretKey: 'sk_test_dummy',
  stripeWebhookSecret: 'whsec_test_0123456789',
  downloadTokenSecret: 'dl-secret-0123456789abcdef',
};
const LEGAL = {
  brandName: 'AI Hack Lab',
  siteUrl: 'https://store.test',
  contactEmail: 'contact@store.test',
  descriptorSuffix: 'AIHACKLAB',
  seller: { disclosureMode: 'on_request', invoice: { qualified: false } },
  environment: ['モダンブラウザ'],
  ai: { usesExternalAI: false, generatedContent: true },
  products: { kit: { name: 'WEBテスト解法の型キット', amountJpy: 1500 } },
};
const CONFIG = {
  brandName: 'AI Hack Lab',
  baseUrl: 'https://store.test',
  descriptorSuffix: 'AIHACKLAB',
  keyPrefix: 'PACK',
  maxDownloads: 2,
  products: {
    kit: { name: 'WEBテスト解法の型キット', amountJpy: 1500, license: true, files: [{ id: 'pdf_main', filename: 'kit.pdf' }] },
  },
  legal: LEGAL,
};
const SESSION = {
  id: 'cs_int_flow1',
  payment_status: 'paid',
  amount_total: 1500,
  currency: 'jpy',
  customer_details: { email: 'buyer@example.com' },
  metadata: { productId: 'kit' },
};
function webhookRequest(session, secret = SECRETS.stripeWebhookSecret) {
  const payload = JSON.stringify({ type: 'checkout.session.completed', data: { object: session } });
  return new Request('https://store.test/webhook/stripe', {
    method: 'POST',
    body: payload,
    headers: { 'stripe-signature': signStripePayload(payload, secret) },
  });
}
function makeFiles() {
  return {
    async get(fileId) {
      if (fileId !== 'pdf_main') return null;
      return { body: 'PDFBYTES', contentType: 'application/pdf', filename: 'kit.pdf' };
    },
  };
}
// #toOrder と同じフィールドだけ持つ注文（余剰プロパティを入れない＝両 store で deepEqual 可能）
const ORDER_A = { id: 'ord_a', sessionId: 'cs_a', productId: 'kit', email: 'a@example.com', amountTotal: 1500, currency: 'jpy', paidAt: 1000 };

// ============ Part A: D1Store ↔ MemoryStore パリティ ============

test('A-orders: putOrder/getOrder/getOrderBySession が MemoryStore と一致（session_id UNIQUE 冪等込み）', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const dst = new D1Store(d1);
  const mem = new MemoryStore();

  // 新規挿入
  assert.deepEqual(await dst.putOrder(ORDER_A), await mem.putOrder(ORDER_A));
  // 二重挿入（id を変えても session_id 衝突）→ INSERT OR IGNORE で inserted:false・既存注文を返す
  const dup = { ...ORDER_A, id: 'ord_DIFFERENT' };
  assert.deepEqual(await dst.putOrder(dup), await mem.putOrder(dup));
  // 取得系
  assert.deepEqual(await dst.getOrder('ord_a'), await mem.getOrder('ord_a'));
  assert.deepEqual(await dst.getOrderBySession('cs_a'), await mem.getOrderBySession('cs_a'));
  // 存在しない → 両方 null
  assert.equal(await dst.getOrder('nope'), null);
  assert.equal(await dst.getOrderBySession('nope'), null);
  // DB に行は1つだけ（二重発行が物理的に起きていない）
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
});

test('A-license: putLicense/getLicenseByOrder が一致（order_id PK 冪等）', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const dst = new D1Store(d1);
  const mem = new MemoryStore();
  await dst.putOrder(ORDER_A);
  await mem.putOrder(ORDER_A);

  const lic = { key: 'PACK-AAAA-BBBB', productId: 'kit', issuedAt: 2000 };
  assert.deepEqual(await dst.putLicense('ord_a', lic), await mem.putLicense('ord_a', lic));
  // 二重発行を試みても最初のキーが保たれる（冪等）
  const lic2 = { key: 'PACK-XXXX-YYYY', productId: 'kit', issuedAt: 3000 };
  assert.deepEqual(await dst.putLicense('ord_a', lic2), await mem.putLicense('ord_a', lic2));
  assert.deepEqual(await dst.getLicenseByOrder('ord_a'), await mem.getLicenseByOrder('ord_a'));
  assert.equal(await dst.getLicenseByOrder('nope'), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM licenses').get().n, 1);
});

test('A-downloads: grant/consume/exhausted/no_grant が一致（条件付き減算）', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const dst = new D1Store(d1);
  const mem = new MemoryStore();
  await dst.putOrder(ORDER_A);
  await mem.putOrder(ORDER_A);

  // grant（max=2）・再 grant は冪等（remaining を増やさない）
  assert.deepEqual(await dst.grantDownload('ord_a', 'pdf_main', 2), await mem.grantDownload('ord_a', 'pdf_main', 2));
  assert.deepEqual(await dst.grantDownload('ord_a', 'pdf_main', 2), await mem.grantDownload('ord_a', 'pdf_main', 2));
  // consume 2 回成功（remaining 1 → 0）
  assert.deepEqual(await dst.consumeDownload('ord_a', 'pdf_main'), await mem.consumeDownload('ord_a', 'pdf_main'));
  assert.deepEqual(await dst.consumeDownload('ord_a', 'pdf_main'), await mem.consumeDownload('ord_a', 'pdf_main'));
  // 3 回目は exhausted（DB の remaining は 0 で止まり負にならない）
  assert.deepEqual(await dst.consumeDownload('ord_a', 'pdf_main'), await mem.consumeDownload('ord_a', 'pdf_main'));
  assert.equal(db.prepare('SELECT remaining FROM downloads WHERE order_id=?1 AND file_id=?2').get('ord_a', 'pdf_main').remaining, 0);
  // grant のない file → no_grant
  assert.deepEqual(await dst.consumeDownload('ord_a', 'other'), await mem.consumeDownload('ord_a', 'other'));
});

test('A-restore: restoreDownload は D1 が {ok} のみ返す（remaining/reason 無し）= app では戻り値未使用の latent 差', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const dst = new D1Store(d1);
  const mem = new MemoryStore();
  await dst.putOrder(ORDER_A);
  await mem.putOrder(ORDER_A);
  await dst.grantDownload('ord_a', 'pdf_main', 2);
  await mem.grantDownload('ord_a', 'pdf_main', 2);
  await dst.consumeDownload('ord_a', 'pdf_main');
  await mem.consumeDownload('ord_a', 'pdf_main');

  // ok の真偽は一致するが、D1 は remaining/reason を返さない（app.js routeDownload L246 は戻り値を破棄するので本番影響なし）
  const dRestore = await dst.restoreDownload('ord_a', 'pdf_main');
  const mRestore = await mem.restoreDownload('ord_a', 'pdf_main');
  assert.equal(dRestore.ok, mRestore.ok); // 両方 true
  assert.equal(dRestore.remaining, undefined); // D1 は remaining を返さない（既知差・明示）
  assert.equal(mRestore.remaining, 2);
  // 副作用（remaining が戻る）は両 store で同じ
  assert.equal(db.prepare('SELECT remaining FROM downloads WHERE order_id=?1 AND file_id=?2').get('ord_a', 'pdf_main').remaining, 2);
  // grant のない file への restore：D1 は {ok:false}、Memory は {ok:false, reason:'no_grant'}（ok の真偽は一致）
  const dNo = await dst.restoreDownload('ord_a', 'nope');
  const mNo = await mem.restoreDownload('ord_a', 'nope');
  assert.equal(dNo.ok, false);
  assert.equal(mNo.ok, false);
});

test('A-listOrders: paid_at DESC / limit / sinceMs が一致', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const dst = new D1Store(d1);
  const mem = new MemoryStore();
  const orders = [
    { id: 'ord_1', sessionId: 'cs_1', productId: 'kit', email: null, amountTotal: 1500, currency: 'jpy', paidAt: 1000 },
    { id: 'ord_2', sessionId: 'cs_2', productId: 'kit', email: 'b@x.com', amountTotal: 1500, currency: 'jpy', paidAt: 3000 },
    { id: 'ord_3', sessionId: 'cs_3', productId: 'kit', email: 'c@x.com', amountTotal: 1500, currency: 'jpy', paidAt: 2000 },
  ];
  for (const o of orders) {
    await dst.putOrder(o);
    await mem.putOrder(o);
  }
  assert.deepEqual(await dst.listOrders(), await mem.listOrders()); // DESC: 3000,2000,1000
  assert.deepEqual(await dst.listOrders({ limit: 2 }), await mem.listOrders({ limit: 2 }));
  assert.deepEqual(await dst.listOrders({ sinceMs: 2000 }), await mem.listOrders({ sinceMs: 2000 }));
  // email NULL が null として復元される（先頭=最新 paidAt 3000）
  const list = await dst.listOrders();
  assert.equal(list[2].email, null);
  assert.equal(list[0].id, 'ord_2');
});

test('A-appendEvent: 実 SQL に INSERT され events が増える', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const dst = new D1Store(d1);
  await dst.appendEvent({ type: 'order_created', orderId: 'ord_a' });
  await dst.appendEvent({ type: 'app_error', message: 'boom' });
  const rows = db.prepare('SELECT type, payload FROM events ORDER BY id').all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].type, 'order_created');
  assert.equal(JSON.parse(rows[1].payload).message, 'boom');
});

// ============ Part B: 本番経路フル E2E（createApp + D1Store） ============

test('B-e2e: webhook → 注文照会 → DL×2 → 403 → 領収書 を D1Store 注入の本番経路で通す', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const app = createApp({ store: new D1Store(d1), config: CONFIG, secrets: SECRETS, files: makeFiles() });

  // 1. webhook（正署名）→ created・キーは応答に漏らさない
  const wh = await app.fetch(webhookRequest(SESSION));
  assert.equal(wh.status, 200);
  const whBody = await wh.json();
  assert.equal(whBody.created, true);
  assert.equal(whBody.licenseKey, undefined);

  // 2. 注文照会
  const order = await (await app.fetch(new Request('https://store.test/api/order?session_id=cs_int_flow1'))).json();
  assert.match(order.licenseKey, /^PACK-/);
  assert.equal(order.downloads.length, 1);
  assert.equal(order.order.amountTotal, 1500);

  // 3. DL（maxDownloads=2 → 2 回成功・3 回目 403 exhausted）
  const dlPath = order.downloads[0].path;
  const dl1 = await app.fetch(new Request(`https://store.test${dlPath}`));
  assert.equal(dl1.status, 200);
  assert.equal(await dl1.text(), 'PDFBYTES');
  assert.equal((await app.fetch(new Request(`https://store.test${dlPath}`))).status, 200);
  const dl3 = await app.fetch(new Request(`https://store.test${dlPath}`));
  assert.equal(dl3.status, 403);
  assert.equal((await dl3.json()).reason, 'exhausted');

  // 4. 領収書（免税事業者モード）
  const receipt = await app.fetch(new Request('https://store.test/receipt?session_id=cs_int_flow1'));
  assert.equal(receipt.status, 200);
  const receiptHtml = await receipt.text();
  assert.ok(receiptHtml.includes('¥1,500'));
  assert.ok(receiptHtml.includes('適格請求書ではありません'));
});

// ============ Part C: 冪等性 DB レベル最終防御 ============

test('C-idempotency: 同一 session の webhook を 2 回受けても orders/licenses は各 1 行（二重発行なし）', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const app = createApp({ store: new D1Store(d1), config: CONFIG, secrets: SECRETS, files: makeFiles() });

  const first = await (await app.fetch(webhookRequest(SESSION))).json();
  assert.equal(first.created, true);
  const second = await (await app.fetch(webhookRequest(SESSION))).json();
  assert.equal(second.duplicate, true); // 2 回目は既存注文を正とする
  assert.equal(second.created, undefined);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE session_id=?1').get('cs_int_flow1').n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM licenses').get().n, 1);
  // 2 回目の照会でも同じライセンスキー（新規発行されていない）
  const o1 = await (await app.fetch(new Request('https://store.test/api/order?session_id=cs_int_flow1'))).json();
  const o2 = await (await app.fetch(new Request('https://store.test/api/order?session_id=cs_int_flow1'))).json();
  assert.equal(o1.licenseKey, o2.licenseKey);
});

test('C-db-guard: putOrder を直接 2 回（アプリ層 check を経ず）でも INSERT OR IGNORE が DB で弾く', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const dst = new D1Store(d1);
  // getOrderBySession を経ずに putOrder を連続実行＝並行 webhook がアプリ層 check をすり抜けた状況の再現
  const r1 = await dst.putOrder(ORDER_A);
  const r2 = await dst.putOrder({ ...ORDER_A, id: 'ord_race_loser' });
  assert.equal(r1.inserted, true);
  assert.equal(r2.inserted, false); // DB の UNIQUE が最終防御
  assert.equal(r2.order.id, 'ord_a'); // 勝った側の注文を返す
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
});

// ============ Part D: 条件付き減算の RMW race 防御（DB 不変条件） ============

test('D-rmw: remaining=1 への consume 連打で成功は 1 回のみ・DB の remaining は負にならない', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  const dst = new D1Store(d1);
  await dst.putOrder(ORDER_A);
  await dst.grantDownload('ord_a', 'pdf_main', 1); // 残 1

  const results = [];
  for (let i = 0; i < 5; i++) results.push(await dst.consumeDownload('ord_a', 'pdf_main'));
  assert.equal(results.filter((r) => r.ok).length, 1); // 成功は 1 回だけ
  assert.equal(results[0].ok, true);
  assert.equal(results[0].remaining, 0);
  for (let i = 1; i < 5; i++) assert.equal(results[i].reason, 'exhausted');
  // UPDATE ... WHERE remaining > 0 により remaining は 0 で底打ち（負にならない）
  assert.equal(db.prepare('SELECT remaining FROM downloads WHERE order_id=?1 AND file_id=?2').get('ord_a', 'pdf_main').remaining, 0);
});

// ============ Part E: 途中で失敗した注文の復旧（Stripe の再送） ============

test('E-recovery: 支払い後に D1 が一度失敗しても、Stripe の再送で鍵とダウンロードが揃う', async (t) => {
  const { db, d1 } = makeD1();
  t.after(() => db.close());
  let failed = false;
  const flaky = {
    prepare(sql) {
      if (!failed && sql.includes('INTO downloads')) {
        failed = true;
        throw new Error('D1_ERROR: transient');
      }
      return d1.prepare(sql);
    },
  };
  const app = createApp({ store: new D1Store(flaky), config: CONFIG, secrets: SECRETS, files: makeFiles() });

  const session = { ...SESSION, id: 'cs_recover', metadata: { productIds: 'kit', productId: 'kit' } };
  assert.equal((await app.fetch(webhookRequest(session))).status, 500, '失敗は 500 で返し、Stripe に再送させる');
  const retry = await app.fetch(webhookRequest(session));
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).duplicate, true);

  const order = await (await app.fetch(new Request('https://store.test/api/order?session_id=cs_recover'))).json();
  assert.match(order.licenseKey, /^PACK-/);
  assert.equal((await app.fetch(new Request(`https://store.test${order.downloads[0].path}`))).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
});
