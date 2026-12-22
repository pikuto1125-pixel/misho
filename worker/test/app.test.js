// ルーターの end-to-end（node 内・Workers runtime 非依存）：
// 購入 webhook → 注文照会 → DL → 領収書 → 法表記 まで一連の実フローを Request/Response で検証
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { MemoryStore } from '../../core/src/store.js';
import { signStripePayload } from '../../core/src/webhook.js';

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

function makeApp(overrides = {}) {
  const store = new MemoryStore();
  const files = {
    async get(fileId) {
      if (fileId !== 'pdf_main') return null;
      return { body: 'PDFBYTES', contentType: 'application/pdf', filename: 'kit.pdf' };
    },
  };
  const app = createApp({ store, config: CONFIG, secrets: SECRETS, files, ...overrides });
  return { app, store };
}

function webhookRequest(session, secret = SECRETS.stripeWebhookSecret) {
  const payload = JSON.stringify({ type: 'checkout.session.completed', data: { object: session } });
  return new Request('https://store.test/webhook/stripe', {
    method: 'POST',
    body: payload,
    headers: { 'stripe-signature': signStripePayload(payload, secret) },
  });
}

const SESSION = {
  id: 'cs_test_flow1',
  payment_status: 'paid',
  amount_total: 1500,
  currency: 'jpy',
  customer_details: { email: 'buyer@example.com' },
  metadata: { productId: 'kit' },
};

test('/thanks: webhook 先着 race → 確認中ページ(200+auto refresh) / 反映後 → ライセンス+DL 表示', async () => {
  const { app } = makeApp();

  // session_id なし → 400（買い手向け HTML で返す）
  const noId = await app.fetch(new Request('https://store.test/thanks'));
  assert.equal(noId.status, 400);

  // webhook 未着（race）→ 404 にせず確認中ページ + 自動リロード
  const racing = await app.fetch(new Request('https://store.test/thanks?session_id=cs_test_flow1'));
  assert.equal(racing.status, 200);
  const racingHtml = await racing.text();
  assert.ok(racingHtml.includes('決済を確認しています'));
  assert.ok(racingHtml.includes('http-equiv="refresh"'));

  // webhook 反映後 → ライセンスキー・DL リンク・領収書リンクを表示
  await app.fetch(webhookRequest(SESSION));
  const done = await app.fetch(new Request('https://store.test/thanks?session_id=cs_test_flow1'));
  assert.equal(done.status, 200);
  const doneHtml = await done.text();
  assert.match(doneHtml, /PACK-[A-Z0-9-]+/);
  assert.ok(doneHtml.includes('/dl/'));
  assert.ok(doneHtml.includes('/receipt?session_id=cs_test_flow1'));
  assert.ok(doneHtml.includes('ご購入ありがとうございます'));
  assert.ok(!doneHtml.includes('http-equiv="refresh"')); // 完了画面は自動リロードしない

  // XSS: 動的値は esc 済み（商品名に <script> を仕込んでも素通りしない）の構造 smoke
  assert.ok(!doneHtml.includes('<script'));
});

test('/cancel: 200 + 請求なしの明記', async () => {
  const { app } = makeApp();
  const res = await app.fetch(new Request('https://store.test/cancel'));
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.ok(body.includes('キャンセル'));
  assert.ok(body.includes('請求は発生していません'));
});

test('storefront GET /: 商品一覧 + 今すぐ購入/カート導線 + legal', async () => {
  const { app } = makeApp();
  const res = await app.fetch(new Request('https://store.test/'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  const h = await res.text();
  assert.ok(h.includes('WEBテスト解法の型キット'), '商品名が出る');
  assert.ok(h.includes('今すぐ購入'), '今すぐ購入ボタン');
  assert.ok(h.includes('カートに入れる'), 'カート追加ボタン');
  assert.ok(h.includes("buy('kit'"), '今すぐ購入 onclick');
  assert.ok(h.includes("addToCart('kit'"), 'カート追加 onclick');
  assert.ok(h.includes('/legal/tokusho'), '特商法リンク');
  assert.ok(!h.includes('<script>alert'), '商品名等は esc 済み smoke');
});

test('storefront カートパネル: カート領域 + まとめ買い導線 + 価格マップ', async () => {
  const { app } = makeApp();
  const h = await (await app.fetch(new Request('https://store.test/'))).text();
  assert.ok(h.includes('id="cart"'), 'カートパネルがある');
  assert.ok(h.includes('checkoutCart('), 'まとめて購入の導線');
  assert.match(h, /PRODUCTS\s*=/, 'JS 価格マップ（合計計算用）');
  assert.ok(h.includes('"kit"'), '価格マップに商品 id');
});

test('storefront hero: config.storefront.heroImage で hero に画像が入る', async () => {
  const { app } = makeApp({
    config: { ...CONFIG, storefront: { shopName: '山の道具店', heroImage: 'https://store.test/assets/hero.webp' } },
  });
  const h = await (await app.fetch(new Request('https://store.test/'))).text();
  assert.ok(h.includes('src="https://store.test/assets/hero.webp"'), 'hero 画像 src が入る');
  assert.ok(h.includes('class="art"'), 'hero に画像領域 .art');
  assert.ok(h.includes('山の道具店'), '見出しは shopName');
});

test('storefront /store/: basePath が checkout/legal リンクに反映される', async () => {
  const { app } = makeApp();
  const res = await app.fetch(new Request('https://store.test/store/'));
  assert.equal(res.status, 200);
  const h = await res.text();
  assert.ok(h.includes('var BASE="/store"'), 'checkout 先に /store prefix');
  assert.ok(h.includes('href="/store/legal/tokusho"'), 'legal も /store prefix');
});

test('storefront 深リンク: 各 pcard に id="p-{productId}" アンカーが出る（診断ページからの着地点）', async () => {
  const { app } = makeApp();
  const h = await (await app.fetch(new Request('https://store.test/'))).text();
  assert.ok(h.includes('id="p-kit"'), '商品 kit のアンカー id（/store/#p-kit で着地）');
});

test('storefront 計測: config.storefront.gaId があれば GA4 gtag が入る', async () => {
  const { app } = makeApp({
    config: { ...CONFIG, storefront: { shopName: '山の道具店', gaId: 'G-TESTID123' } },
  });
  const h = await (await app.fetch(new Request('https://store.test/'))).text();
  assert.ok(h.includes('googletagmanager.com/gtag/js?id=G-TESTID123'), 'gtag ローダ src に gaId');
  assert.ok(h.includes("gtag('config', 'G-TESTID123')"), 'gtag config 呼び出し');
  // 計測を入れたら、プライバシーポリシーの開示も同じ設定から必ず出る
  const privacy = await (await app.fetch(new Request('https://store.test/legal/privacy'))).text();
  assert.ok(privacy.includes('Google アナリティクス') && privacy.includes('Cookie'), '計測の開示');
});

test('storefront 計測: gaId 未設定なら gtag を挿入しない（OSS 汎用・他テナント保護）', async () => {
  const { app } = makeApp(); // storefront.gaId なし
  const h = await (await app.fetch(new Request('https://store.test/'))).text();
  assert.ok(!h.includes('googletagmanager.com/gtag'), 'gaId 無しでは gtag を出さない');
});

test('/store/thanks: DL・領収書リンクに basePath が付き、実際に解決する（本番 404 回帰）', async () => {
  // 2026-06-19 実課金テストで発覚: /store/thanks の DL(/dl/..)・領収書(/receipt?..)リンクが
  // basePath を欠落させ、/store の外（worker が受けない場所）を指して 404 になっていた回帰。
  const { app } = makeApp();
  await app.fetch(webhookRequest(SESSION));

  const done = await app.fetch(new Request('https://store.test/store/thanks?session_id=cs_test_flow1'));
  assert.equal(done.status, 200);
  const doneHtml = await done.text();
  // リンクは /store プレフィックス付きで生成される
  assert.ok(doneHtml.includes('href="/store/dl/'), 'DL リンクに /store prefix');
  assert.ok(doneHtml.includes('/store/receipt?session_id=cs_test_flow1'), '領収書リンクに /store prefix');
  assert.ok(!/href="\/dl\//.test(doneHtml), '裸の /dl/ リンクは生成されない');
  assert.ok(!/href="\/receipt\?/.test(doneHtml), '裸の /receipt リンクは生成されない');

  // 生成された両リンクが実際に worker で解決する（404 にならない）
  const dlPath = doneHtml.match(/href="(\/store\/dl\/[^"]+)"/)[1];
  const dl = await app.fetch(new Request(`https://store.test${dlPath}`));
  assert.equal(dl.status, 200, 'DL が /store 経由で 200');
  const receipt = await app.fetch(new Request('https://store.test/store/receipt?session_id=cs_test_flow1'));
  assert.equal(receipt.status, 200, '領収書が /store 経由で 200');
  assert.ok((await receipt.text()).includes('領収書'));
});

test('購入 → 照会 → DL → 領収書 → 法表記 の一連フロー', async () => {
  const { app } = makeApp();

  // 1. webhook（正署名）
  const wh = await app.fetch(webhookRequest(SESSION));
  assert.equal(wh.status, 200);
  const whBody = await wh.json();
  assert.equal(whBody.created, true);
  assert.equal(whBody.licenseKey, undefined); // webhook 応答にキーを漏らさない

  // 2. 注文照会（thanks ページが叩く）
  const order = await (await app.fetch(new Request('https://store.test/api/order?session_id=cs_test_flow1'))).json();
  assert.match(order.licenseKey, /^PACK-/);
  assert.equal(order.downloads.length, 1);
  assert.equal(order.order.amountTotal, 1500);

  // 3. DL（maxDownloads=2 → 2 回成功・3 回目 403）
  const dlPath = order.downloads[0].path;
  const dl1 = await app.fetch(new Request(`https://store.test${dlPath}`));
  assert.equal(dl1.status, 200);
  assert.equal(dl1.headers.get('content-type'), 'application/pdf');
  assert.equal(await dl1.text(), 'PDFBYTES');
  assert.equal((await app.fetch(new Request(`https://store.test${dlPath}`))).status, 200);
  const dl3 = await app.fetch(new Request(`https://store.test${dlPath}`));
  assert.equal(dl3.status, 403);
  assert.equal((await dl3.json()).reason, 'exhausted');

  // 4. 領収書（免税事業者モード）
  const receipt = await app.fetch(new Request('https://store.test/receipt?session_id=cs_test_flow1'));
  assert.equal(receipt.status, 200);
  const receiptHtml = await receipt.text();
  assert.ok(receiptHtml.includes('領収書'));
  assert.ok(receiptHtml.includes('¥1,500'));
  assert.ok(receiptHtml.includes('適格請求書ではありません'));

  // 5. 法表記 3 ページ
  for (const doc of ['tokusho', 'terms', 'privacy']) {
    const res = await app.fetch(new Request(`https://store.test/legal/${doc}`));
    assert.equal(res.status, 200, doc);
  }
  assert.ok((await (await app.fetch(new Request('https://store.test/legal/tokusho'))).text()).includes('特定商取引法'));
});

test('領収書（適格事業者モード）: worker 統合経路で登録番号入り適格請求書が出る', async () => {
  // 監査 S-1 回帰: config.legal.seller.invoice を buildReceipt が読めず常に非適格になっていた
  const qualifiedLegal = {
    ...LEGAL,
    seller: { disclosureMode: 'on_request', invoice: { qualified: true, registrationNumber: 'T1234567890123' } },
  };
  const { app } = makeApp({ config: { ...CONFIG, legal: qualifiedLegal } });
  await app.fetch(webhookRequest(SESSION));
  const res = await app.fetch(new Request('https://store.test/receipt?session_id=cs_test_flow1'));
  assert.equal(res.status, 200);
  const htmlText = await res.text();
  assert.ok(htmlText.includes('適格請求書'), '文書種別が適格請求書になること');
  assert.ok(htmlText.includes('T1234567890123'), '登録番号が記載されること');
  assert.ok(htmlText.includes('AI Hack Lab'), '発行者名（legal.brandName）が記載されること');
  assert.ok(!htmlText.includes('適格請求書ではありません'), '非適格注記が出ないこと');
});

test('不正署名 webhook は 400 で状態を変えない', async () => {
  const { app, store } = makeApp();
  const res = await app.fetch(webhookRequest(SESSION, 'whsec_wrong_secret'));
  assert.equal(res.status, 400);
  assert.equal(store.orders.size, 0);
});

test('署名なし・壊れ JSON も 400（fail-closed）', async () => {
  const { app, store } = makeApp();
  const noSig = await app.fetch(
    new Request('https://store.test/webhook/stripe', { method: 'POST', body: '{}' })
  );
  assert.equal(noSig.status, 400);
  const payload = 'not-json{{{';
  const broken = await app.fetch(
    new Request('https://store.test/webhook/stripe', {
      method: 'POST',
      body: payload,
      headers: { 'stripe-signature': signStripePayload(payload, SECRETS.stripeWebhookSecret) },
    })
  );
  assert.equal(broken.status, 400);
  assert.equal(store.orders.size, 0);
});

test('Thin 形式の通知には 400 を返す（200 を返すと、支払い済みの注文が誰にも気付かれず消える）', async () => {
  const { app, store } = makeApp();
  const payload = JSON.stringify({ object: 'v2.core.event', type: 'v1.checkout.session.completed', related_object: { id: 'cs_thin' } });
  const res = await app.fetch(
    new Request('https://store.test/webhook/stripe', {
      method: 'POST',
      body: payload,
      headers: { 'stripe-signature': signStripePayload(payload, SECRETS.stripeWebhookSecret) },
    })
  );
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /Snapshot/);
  assert.equal(store.orders.size, 0);
  assert.ok(store.events.some((e) => e.type === 'thin_event_rejected'));
});

test('checkout：支払い直前の画面に、引渡時期・返品条件・特商法表記へのリンクを渡す', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push(new URLSearchParams(init.body).get('custom_text[submit][message]'));
    return { ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/x' }) };
  };
  const { app } = makeApp({ config: { ...CONFIG, baseUrl: 'https://store.test/store' }, fetchImpl });
  for (const body of [{ productIds: ['kit'] }, { productId: 'kit' }]) {
    await app.fetch(new Request('https://store.test/store/api/checkout', { method: 'POST', body: JSON.stringify(body) }));
  }
  for (const message of sent) {
    assert.ok(message.includes('引渡時期：') && message.includes('返品・キャンセル：'));
    assert.ok(message.includes('(https://store.test/store/legal/tokusho)'));
  }
  assert.equal(sent.length, 2);
});

test('checkout：mock Stripe 成功 / 不明商品 404 / Stripe エラー 502', async () => {
  const okFetch = async () => ({ ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/cs_x' }) });
  const { app } = makeApp({ fetchImpl: okFetch });
  const res = await app.fetch(
    new Request('https://store.test/api/checkout', { method: 'POST', body: JSON.stringify({ productId: 'kit' }) })
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).url, 'https://checkout.stripe.com/c/cs_x');

  const nf = await app.fetch(
    new Request('https://store.test/api/checkout', { method: 'POST', body: JSON.stringify({ productId: 'nope' }) })
  );
  assert.equal(nf.status, 404);

  const ngFetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'bad' } }) });
  const { app: app2 } = makeApp({ fetchImpl: ngFetch });
  const ng = await app2.fetch(
    new Request('https://store.test/api/checkout', { method: 'POST', body: JSON.stringify({ productId: 'kit' }) })
  );
  assert.equal(ng.status, 502);
});

test('改竄トークン・存在しない注文・未知ルートの防御', async () => {
  const { app } = makeApp();
  assert.equal((await app.fetch(new Request('https://store.test/dl/AAAA.BBBB'))).status, 403);
  assert.equal((await app.fetch(new Request('https://store.test/api/order?session_id=cs_none'))).status, 404);
  assert.equal((await app.fetch(new Request('https://store.test/api/order'))).status, 400);
  assert.equal((await app.fetch(new Request('https://store.test/nope'))).status, 404);
  assert.equal((await app.fetch(new Request('https://store.test/healthz'))).status, 200);
});

test('healthz は動いている版を返す（公開後に、どの版が動いているか確かめられる）', async () => {
  const { app } = makeApp();
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(await (await app.fetch(new Request('https://store.test/healthz'))).json(), { ok: true, version });
});

test('checkout：定期課金は単独の注文だけ受け付け、subscription として Stripe に渡す', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(new URLSearchParams(init.body));
    return { ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/x' }) };
  };
  const products = { ...CONFIG.products, support: { name: '月額サポート', amountJpy: 980, subscription: true, stripePriceId: 'price_s' } };
  const legal = { ...LEGAL, subscription: { renewal: '契約は毎月自動更新されます', cancelDeadline: '次回更新日の前日まで', cancelMethod: 'メールでの連絡' } };
  const { app } = makeApp({ config: { ...CONFIG, products, legal }, fetchImpl });
  const post = (body) => app.fetch(new Request('https://store.test/api/checkout', { method: 'POST', body: JSON.stringify(body) }));

  for (const productIds of [['support'], ['kit', 'support']]) {
    const res = await post({ productIds });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'subscription_not_in_cart');
  }
  assert.equal(calls.length, 0, '買い切りとして課金しない');

  assert.equal((await post({ productId: 'support' })).status, 200);
  assert.equal(calls[0].get('mode'), 'subscription');
  assert.equal(calls[0].get('line_items[0][price]'), 'price_s');
  assert.ok(calls[0].get('custom_text[submit][message]').includes('次回更新日の前日まで'), '支払い直前の画面に解約の期限を出す');
});

test('checkout：大きすぎるカートは 400・設定に無い名前は 404', async () => {
  const products = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`p${i}`, { name: `商品${i}`, amountJpy: 100 }]));
  const { app } = makeApp({ config: { ...CONFIG, products }, fetchImpl: () => assert.fail('Stripe を呼ばない') });
  const post = (body) => app.fetch(new Request('https://store.test/api/checkout', { method: 'POST', body: JSON.stringify(body) }));
  const big = await post({ productIds: Object.keys(products) });
  assert.equal(big.status, 400);
  assert.equal((await big.json()).error, 'cart_too_large');
  for (const body of [{ productId: 'constructor' }, { productIds: ['constructor'] }, {}, null]) {
    assert.equal((await post(body)).status, 404, JSON.stringify(body));
  }
});

test('/thanks：セッションが無いとき、送っていないメールを案内しない', async () => {
  const { app } = makeApp();
  const body = await (await app.fetch(new Request('https://store.test/thanks'))).text();
  assert.ok(!body.includes('購入完了メール'));
  assert.ok(body.includes('contact@store.test'));
});

test('admin API：token 未設定なら 404・誤 token 401・正 token でサマリと注文一覧', async () => {
  // token 未設定 → ルート自体が存在しない扱い（安全側デフォルト）
  const { app: noAdmin } = makeApp();
  assert.equal((await noAdmin.fetch(new Request('https://store.test/api/admin/summary'))).status, 404);

  const { app } = makeApp({ secrets: { ...SECRETS, adminToken: 'tok_admin_1' } });
  await app.fetch(webhookRequest(SESSION));
  await app.fetch(webhookRequest({ ...SESSION, id: 'cs_test_flow2' }));

  const wrong = await app.fetch(
    new Request('https://store.test/api/admin/summary', { headers: { authorization: 'Bearer tok_wrong_x' } })
  );
  assert.equal(wrong.status, 401);

  const summary = await (
    await app.fetch(new Request('https://store.test/api/admin/summary', { headers: { authorization: 'Bearer tok_admin_1' } }))
  ).json();
  assert.equal(summary.orderCount, 2);
  assert.equal(summary.revenue, 3000);
  assert.equal(summary.byProduct.kit.count, 2);

  const orders = await (
    await app.fetch(new Request('https://store.test/api/admin/orders?limit=1', { headers: { authorization: 'Bearer tok_admin_1' } }))
  ).json();
  assert.equal(orders.orders.length, 1);
  assert.equal(orders.orders[0].amountTotal, 1500);
});

test('起動時コンプライアンス gate：不備のある legal 設定ではアプリが構築できない', () => {
  const badLegal = { ...LEGAL, descriptorSuffix: undefined };
  assert.throws(
    () =>
      createApp({
        store: new MemoryStore(),
        config: { ...CONFIG, descriptorSuffix: undefined, legal: badLegal },
        secrets: SECRETS,
        files: { get: async () => null },
      }),
    /compliance gate failed/
  );
});

test('起動時 gate：実際に売る商品の設定を検査する（legal 側の写しだけを見ない）', () => {
  const build = (products) => () =>
    createApp({ store: new MemoryStore(), config: { ...CONFIG, products }, secrets: SECRETS, files: { get: async () => null } });
  assert.throws(build({ kit: { name: 'キット', amountJpy: 1500.5 } }), /C4_JPY_NOT_INTEGER/);
  assert.throws(build({ 'kit,pro': { name: 'キット', amountJpy: 1500 } }), /C6_ID_FORMAT/);
  assert.throws(
    () => createApp({ store: new MemoryStore(), config: { ...CONFIG, keyPrefix: 'SAMPLE' }, secrets: SECRETS, files: {} }),
    /C12_SETTING_VALUE/,
    '鍵の接頭辞・回数・期限も、支払いの前に検査する'
  );
  assert.throws(build({ sub: { name: '月額', amountJpy: 980, subscription: true, stripePriceId: 'price_s' } }), /C8_SUBSCRIPTION_TERMS/);
});

test('秘密鍵が足りない間は売らない（起動を拒否する・決済を始めさせない）', async () => {
  const build = (secrets) => makeApp({ secrets: { ...SECRETS, ...secrets }, fetchImpl: () => assert.fail('Stripe を呼ばない') });
  assert.throws(() => build({ downloadTokenSecret: 'short' }), /at least 16/);
  for (const missing of [{ stripeWebhookSecret: undefined }, { stripeSecretKey: undefined }]) {
    const { app } = build(missing);
    const res = await app.fetch(new Request('https://store.test/api/checkout', { method: 'POST', body: JSON.stringify({ productId: 'kit' }) }));
    assert.equal(res.status, 503);
    assert.equal((await app.fetch(new Request('https://store.test/legal/tokusho'))).status, 200, '審査に要る法表記は表示できる');
  }
});

test('起動時 gate（B-1 回帰）：商品があるのに legal 設定が無い config はアプリを構築できない（fail-open 封じ）', () => {
  const { legal, ...noLegal } = CONFIG; // legal を外す（products は残す）
  assert.throws(
    () =>
      createApp({
        store: new MemoryStore(),
        config: noLegal,
        secrets: SECRETS,
        files: { get: async () => null },
      }),
    /config\.legal required/
  );
  // 売る商品が無ければ legal 無しでも構築可（特商法の表示義務が生じない）
  assert.doesNotThrow(() =>
    createApp({
      store: new MemoryStore(),
      config: { ...noLegal, products: {} },
      secrets: SECRETS,
      files: { get: async () => null },
    })
  );
});

test('DL：配信失敗（ファイル不在・ストレージ例外）では残回数を消費しない', async () => {
  let mode = 'missing'; // missing → throw → ok と遷移させて全失敗経路を踏む
  const files = {
    async get(fileId) {
      if (fileId !== 'pdf_main') return null;
      if (mode === 'missing') return null;
      if (mode === 'throw') throw new Error('r2 temporary failure');
      return { body: 'PDFBYTES', contentType: 'application/pdf', filename: 'kit.pdf' };
    },
  };
  const { app } = makeApp({ files });
  const session = { ...SESSION, id: 'cs_test_restore1' };
  assert.equal((await app.fetch(webhookRequest(session))).status, 200);
  const order = await (await app.fetch(new Request('https://store.test/api/order?session_id=cs_test_restore1'))).json();
  const dl = new Request('https://store.test' + order.downloads[0].path);

  // ファイル不在で何度失敗しても枠は減らない（maxDownloads=2 のまま）
  for (let i = 0; i < 3; i++) assert.equal((await app.fetch(dl.clone())).status, 404);
  // ストレージ例外でも同様
  mode = 'throw';
  for (let i = 0; i < 3; i++) assert.equal((await app.fetch(dl.clone())).status, 404);

  // 復旧後はフル回数（2 回）DL でき、3 回目で枠切れ
  mode = 'ok';
  assert.equal((await app.fetch(dl.clone())).status, 200);
  assert.equal((await app.fetch(dl.clone())).status, 200);
  const exhausted = await app.fetch(dl.clone());
  assert.equal(exhausted.status, 403);
  assert.equal((await exhausted.json()).reason, 'exhausted');
});

test('S-3: DL 期限は購入時刻アンカー（/thanks 再表示で延命しない）+ S-2: 期限後はキー伏字', async () => {
  // 可変クロックを注入：購入時 T0 → TTL 内 → TTL 超過 を 1 つの app で再現
  const T0 = 1_750_000_000_000;
  let clock = T0;
  const { app } = makeApp({ now: () => clock });
  const session = { ...SESSION, id: 'cs_test_expiry1' };
  // 署名タイムスタンプも偽クロックに合わせる（署名検証 tolerance 300s があるため）
  const payload = JSON.stringify({ type: 'checkout.session.completed', data: { object: session } });
  const whReq = new Request('https://store.test/webhook/stripe', {
    method: 'POST',
    body: payload,
    headers: { 'stripe-signature': signStripePayload(payload, SECRETS.stripeWebhookSecret, T0) },
  });
  assert.equal((await app.fetch(whReq)).status, 200);

  // TTL 内：フルキー + DL リンクあり・expiresAt は purchase + TTL（now 起点でない）
  clock = T0 + 60_000;
  const fresh = await (await app.fetch(new Request('https://store.test/api/order?session_id=cs_test_expiry1'))).json();
  assert.equal(fresh.expired, false);
  assert.equal(fresh.licenseKeyMasked, false);
  assert.ok(!fresh.licenseKey.includes('*'));
  assert.equal(fresh.downloads.length, 1);
  assert.equal(fresh.expiresAt, T0 + 24 * 3600 * 1000); // default TTL・purchase アンカー
  const dlPath = fresh.downloads[0].path;

  // TTL 内の再表示でも expiresAt は動かない（延命しない）
  clock = T0 + 2 * 3600 * 1000;
  const again = await (await app.fetch(new Request('https://store.test/api/order?session_id=cs_test_expiry1'))).json();
  assert.equal(again.expiresAt, fresh.expiresAt);

  // TTL 超過：/api/order はキー伏字 + DL リンクなし
  clock = T0 + 25 * 3600 * 1000;
  const stale = await (await app.fetch(new Request('https://store.test/api/order?session_id=cs_test_expiry1'))).json();
  assert.equal(stale.expired, true);
  assert.equal(stale.licenseKeyMasked, true);
  assert.ok(stale.licenseKey.includes('*'));
  assert.ok(stale.licenseKey.length >= 8); // 先頭/末尾は照合用に残る
  assert.equal(stale.downloads.length, 0);

  // /thanks も期限切れページ（フルキーを出さない・refresh ループにしない）
  const thanksRes = await app.fetch(new Request('https://store.test/thanks?session_id=cs_test_expiry1'));
  assert.equal(thanksRes.status, 200);
  const thanksHtml = await thanksRes.text();
  assert.ok(thanksHtml.includes('期限'));
  assert.ok(!thanksHtml.includes(fresh.licenseKey)); // フルキー全文は出ない
  assert.ok(!thanksHtml.includes('/dl/'));

  // 期限内に署名された旧トークンも、検証層で期限切れ拒否される
  const dlRes = await app.fetch(new Request('https://store.test' + dlPath));
  assert.equal(dlRes.status, 403);
  assert.equal((await dlRes.json()).reason, 'expired');
});
