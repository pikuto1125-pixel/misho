// HTTP ルーター（runtime 非依存・DI 設計）
// 本番は Cloudflare Workers（index.js が D1/R2 を注入）、テストは MemoryStore + Map を注入。
// 起動時 gate：コンプライアンス機械チェックの major が残っていれば、構築自体を拒否する
// （「不備のある法表記・売れない設定のまま店を開けない」を構造で保証）。
import { verifyStripeSignature, handleStripeEvent } from '../../core/src/webhook.js';
import { buildCheckoutSessionParams, buildCartCheckoutSessionParams, cartProblem } from '../../core/src/checkout.js';
import { stripeCreateCheckoutSession } from '../../core/src/stripeform.js';
import { signDownloadToken, verifyDownloadToken } from '../../core/src/token.js';
import { buildReceipt, buildReceiptItems, renderReceiptHtml } from '../../core/src/receipt.js';
import { findProduct, itemAmounts } from '../../core/src/products.js';
import { VERSION } from '../../core/src/version.js';
import { confirmationText, generateLegalDocs } from '../../core/legal/templates.js';
import { runComplianceChecklist } from '../../core/legal/checklist.js';
import { legalConfigFrom } from '../../core/legal/config.js';
import { renderStorefront } from './storefront.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const html = (body, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

const DEFAULT_DOWNLOAD_TTL_MS = 24 * 60 * 60 * 1000;

// Bearer トークンの定数時間比較（Workers / node 両対応のため crypto 非依存）
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function createApp({ store, config, secrets, files, fetchImpl = fetch, now = () => Date.now() }) {
  // 短い秘密鍵は、購入後の画面でダウンロードリンクを作る時に初めて失敗する。ここで止める
  if (!secrets?.downloadTokenSecret) throw new Error('secrets.downloadTokenSecret required');
  if (secrets.downloadTokenSecret.length < 16) throw new Error('secrets.downloadTokenSecret must be at least 16 characters');

  // 公開ブロック gate：商品を売るなら legal 文書は必須・major 0 でなければアプリを起動させない。
  // legal を書き忘れた／消した config が「特商法ページ無しで販売可能」になる fail-open を構造で塞ぐ
  // （特商法表記の不掲示は Stripe 禁止業種＝凍結トリガであり、本プロジェクトの凍結回避 moat を裏口で無効化するため）。
  const hasSellableProducts = config.products && Object.keys(config.products).length > 0;
  const legalConfig = legalConfigFrom(config);
  let legalDocs = null;
  if (legalConfig) {
    legalDocs = generateLegalDocs(legalConfig);
    const check = runComplianceChecklist(legalDocs, legalConfig);
    if (!check.ok) {
      const majors = [...check.failures, ...check.configFindings].filter((f) => f.severity === 'major');
      throw new Error(`compliance gate failed: ${majors.map((f) => f.id).join(', ')}`);
    }
  } else if (hasSellableProducts) {
    throw new Error('config.legal required: 販売商品があるのに特商法/利用規約/プライバシーポリシー設定がありません（特商法表記の不掲示は Stripe 禁止業種・凍結リスク・fail-open 封じ）');
  }

  // 支払い直前の画面に出す販売条件（特商法の最終確認画面の表示）
  const notice = (subscription = false) =>
    legalConfig ? confirmationText(legalConfig, { subscription, legalUrl: `${config.baseUrl}/legal/tokusho` }) : undefined;

  async function routeCheckout(request) {
    // 支払い通知を検証できない間は売らない（代金だけ受け取り、商品を渡せない状態を作らない）
    if (!secrets.stripeSecretKey || !secrets.stripeWebhookSecret) return json({ error: 'store_not_ready' }, 503);
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'invalid_json' }, 400);
    }
    // カート：productIds（複数）が来たら 1 セッションにまとめる。無ければ従来の単一 productId。
    if (body?.productIds !== undefined) {
      const ids = Array.isArray(body.productIds) ? [...new Set(body.productIds.filter((x) => typeof x === 'string'))] : [];
      if (ids.length === 0) return json({ error: 'empty_cart' }, 400);
      const items = [];
      for (const id of ids) {
        const p = findProduct(config, id);
        if (!p) return json({ error: 'unknown_product', productId: id }, 404); // 1 つでも未知なら作らない
        items.push({ ...p, id });
      }
      const problem = cartProblem(items);
      if (problem) return json({ error: problem }, 400);
      const params = buildCartCheckoutSessionParams({ items, config, notice: notice() });
      const r = await stripeCreateCheckoutSession({ params, secretKey: secrets.stripeSecretKey, fetchImpl });
      if (!r.ok) return json({ error: 'stripe_error', detail: r.error }, 502);
      return json({ url: r.session.url });
    }

    const product = findProduct(config, body?.productId);
    if (!product) return json({ error: 'unknown_product' }, 404);
    const params = buildCheckoutSessionParams({
      product: { ...product, id: body.productId },
      config,
      notice: notice(product.subscription),
    });
    const r = await stripeCreateCheckoutSession({ params, secretKey: secrets.stripeSecretKey, fetchImpl });
    if (!r.ok) return json({ error: 'stripe_error', detail: r.error }, 502);
    return json({ url: r.session.url });
  }

  async function routeWebhook(request) {
    const payload = await request.text();
    const header = request.headers.get('stripe-signature') ?? '';
    const v = verifyStripeSignature({ payload, header, secret: secrets.stripeWebhookSecret, now: now() });
    if (!v.ok) return json({ error: 'invalid_signature', reason: v.reason }, 400);
    let event;
    try {
      event = JSON.parse(payload);
    } catch {
      return json({ error: 'invalid_payload' }, 400);
    }
    const result = await handleStripeEvent(event, { store, config, now: now() });
    if (result.reason === 'thin_event') {
      // 失敗として返し、Stripe の画面と通知メールで気付けるようにする
      await store.appendEvent({ type: 'thin_event_rejected' });
      return json({ error: 'thin_event_unsupported', message: 'Stripe の送信先（Webhook）を Snapshot 形式で作り直してください' }, 400);
    }
    return json({ received: true, ...summarize(result) });
  }

  function summarize(result) {
    const { order, license, ...rest } = result;
    return { ...rest, orderId: order?.id ?? null }; // ライセンスキー等の秘匿値は webhook 応答に含めない
  }

  // ライセンスキーの伏字（期限後の session_id 漏洩で全文が見えないように・S-2）
  function maskLicenseKey(key) {
    const s = String(key);
    if (s.length <= 8) return s.slice(0, 2) + '*'.repeat(Math.max(s.length - 4, 1)) + s.slice(-2);
    return s.slice(0, 4) + s.slice(4, -4).replace(/[^-]/g, '*') + s.slice(-4);
  }

  async function buildOrderView(sessionId, basePath = '') {
    const order = await store.getOrderBySession(sessionId);
    if (!order) return null;
    // 期限は「購入時刻 + TTL」に固定（S-3: now() 起点だと /thanks 再表示のたびに延命し UI 表記と乖離する）
    const expiresAt = order.paidAt + (config.downloadTtlMs ?? DEFAULT_DOWNLOAD_TTL_MS);
    const expired = now() > expiresAt;

    // 商品の決定：order_items（カート/新規）があればそれ、無ければ legacy 単一（orders.product_id + licenses）。
    const items = (await store.getOrderItems?.(order.id)) ?? [];
    let entries;
    if (items.length > 0) {
      entries = items.map((it) => ({ productId: it.productId, licenseKey: it.licenseKey ?? null, name: it.productName }));
    } else {
      const license = await store.getLicenseByOrder(order.id);
      entries = [{ productId: order.productId, licenseKey: license?.key ?? null }];
    }

    const products = entries.map((e) => {
      const product = findProduct(config, e.productId) ?? {};
      const downloads = expired
        ? []
        : (product.files ?? []).map((f) => ({
            fileId: f.id,
            filename: f.filename ?? f.id,
            path: `${basePath}/dl/${signDownloadToken({ orderId: order.id, fileId: f.id, expiresAt }, secrets.downloadTokenSecret)}`,
          }));
      const fullKey = e.licenseKey;
      return {
        productId: e.productId,
        productName: e.name ?? product.name ?? e.productId,
        licenseKey: fullKey == null ? null : expired ? maskLicenseKey(fullKey) : fullKey,
        licenseKeyMasked: expired && fullKey != null,
        downloads,
      };
    });

    const first = products[0];
    return {
      order: { id: order.id, productId: order.productId, amountTotal: order.amountTotal, currency: order.currency },
      products,
      // 後方互換（単一商品の既存 JSON / HTML 形）：top-level = 先頭商品
      productName: first.productName,
      licenseKey: first.licenseKey,
      licenseKeyMasked: first.licenseKeyMasked,
      downloads: first.downloads,
      expiresAt,
      expired,
      receiptPath: `${basePath}/receipt?session_id=${encodeURIComponent(sessionId)}`,
    };
  }

  async function routeOrder(url, basePath = '') {
    const sessionId = url.searchParams.get('session_id');
    if (!sessionId) return json({ error: 'session_id_required' }, 400);
    const view = await buildOrderView(sessionId, basePath);
    if (!view) return json({ error: 'not_found' }, 404);
    return json(view);
  }

  // ---- 購入者向け HTML（Stripe success_url / cancel_url の着地点）----
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const page = (title, body, extraHead = '') => `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">${extraHead}
<title>${esc(title)}</title><style>
body{font-family:system-ui,sans-serif;max-width:560px;margin:3rem auto;padding:0 1rem;color:#222;line-height:1.8}
h1{font-size:1.3rem}.key{font-size:1.05rem;background:#f5f5f5;border:1px solid #ddd;border-radius:6px;padding:.6rem .8rem;font-family:ui-monospace,monospace;user-select:all}
a.btn{display:inline-block;background:#2b6cb0;color:#fff;text-decoration:none;border-radius:6px;padding:.6rem 1.1rem;margin:.3rem 0}
.note{color:#666;font-size:.85rem}</style></head><body>${body}</body></html>`;

  const contact = config.legal?.contactEmail ? `<p class="note">お困りの際: ${esc(config.legal.contactEmail)}</p>` : '';

  async function routeThanks(url, basePath = '') {
    const sessionId = url.searchParams.get('session_id');
    if (!sessionId) {
      return html(page('エラー', `<h1>注文を特定できません</h1><p class="note">決済後に表示されたページを、ブラウザの履歴から開き直してください。</p>${contact}`), 400);
    }
    const view = await buildOrderView(sessionId, basePath);
    if (!view) {
      // Stripe の redirect が webhook より先に着く race → 自動リロードで吸収（404 にしない）
      return html(page('決済を確認しています', '<h1>決済を確認しています…</h1><p>このページは数秒ごとに自動更新されます。そのままお待ちください。</p>', '<meta http-equiv="refresh" content="3">'));
    }
    const ttlH = Math.round((config.downloadTtlMs ?? DEFAULT_DOWNLOAD_TTL_MS) / 3600000);
    if (view.expired) {
      const blocks = view.products
        .map((p) => `<p>${esc(p.productName)}</p>
${p.licenseKey ? `<p>ライセンスキー（一部伏字）:</p><div class="key">${esc(p.licenseKey)}</div>` : ''}`)
        .join('');
      const body = `<h1>ダウンロード期限が過ぎています</h1>
${blocks}
<p class="note">ダウンロードリンクの有効期限（購入から約 ${ttlH} 時間）が過ぎました。再発行が必要な場合はご連絡ください。</p>
<p><a href="${esc(view.receiptPath)}">領収書を表示</a></p>
${contact}`;
      return html(page('ダウンロード期限切れ', body));
    }
    const blocks = view.products
      .map((p) => {
        const dlLinks = p.downloads.map((d) => `<p><a class="btn" href="${esc(d.path)}">📥 ${esc(d.filename)}</a></p>`).join('');
        return `<section class="item"><p class="pname">${esc(p.productName)}</p>
${p.licenseKey ? `<p>ライセンスキー（保管してください）:</p><div class="key">${esc(p.licenseKey)}</div>` : ''}
${dlLinks}</section>`;
      })
      .join('');
    const body = `<h1>ご購入ありがとうございます</h1>
${blocks}
<p class="note">ダウンロードは ${Number(config.maxDownloads ?? 5)} 回まで・有効期限は購入から約 ${ttlH} 時間です。</p>
<p><a href="${esc(view.receiptPath)}">領収書を表示</a></p>
${contact}`;
    return html(page('ご購入ありがとうございます', body));
  }

  function routeCancel() {
    return html(page('決済はキャンセルされました', `<h1>決済はキャンセルされました</h1><p>請求は発生していません。このページは閉じて構いません。</p>`));
  }

  async function routeDownload(token) {
    const v = verifyDownloadToken(token, secrets.downloadTokenSecret, now());
    if (!v.ok) return json({ error: 'invalid_token', reason: v.reason }, 403);
    const consumed = await store.consumeDownload(v.orderId, v.fileId);
    if (!consumed.ok) return json({ error: 'download_unavailable', reason: consumed.reason }, 403);
    let file = null;
    try {
      file = await files.get(v.fileId);
    } catch {
      file = null; // ストレージ一時障害も「配信できなかった」として枠を返す
    }
    if (!file) {
      await store.restoreDownload(v.orderId, v.fileId); // 配信失敗で購入者の枠を消費させない
      return json({ error: 'file_not_found' }, 404);
    }
    return new Response(file.body, {
      headers: {
        'content-type': file.contentType ?? 'application/octet-stream',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename ?? v.fileId)}`,
        'cache-control': 'no-store',
      },
    });
  }

  async function routeReceipt(url) {
    const sessionId = url.searchParams.get('session_id');
    if (!sessionId) return json({ error: 'session_id_required' }, 400);
    const order = await store.getOrderBySession(sessionId);
    if (!order) return json({ error: 'not_found' }, 404);
    // buildReceipt の seller は { brandName, invoice } 形。brandName は config.legal 直下・
    // invoice は config.legal.seller 配下に分かれているため、ここで合成して渡す
    const seller = { brandName: config.legal?.brandName ?? config.brandName ?? 'STORE', ...(config.legal?.seller ?? {}) };
    const items = (await store.getOrderItems?.(order.id)) ?? [];
    if (items.length > 0) {
      // カート：商品ごとに明細。購入時の控えを使い、控えが無い過去の注文だけ設定の値で補う
      const lineItems = items.map((it) => {
        const p = findProduct(config, it.productId);
        return { name: it.productName ?? p?.name ?? it.productId, amountJpy: it.amount ?? p?.amountJpy };
      });
      return html(renderReceiptHtml(buildReceiptItems({ order, items: lineItems, seller, now: now() })));
    }
    const product = findProduct(config, order.productId) ?? { name: order.productId };
    return html(renderReceiptHtml(buildReceipt({ order, product, seller, now: now() })));
  }

  // ---- 管理 API（MCP の土台）。adminToken 未設定なら存在ごと無効（安全側デフォルト）----
  function adminAuth(request) {
    if (!secrets.adminToken) return { ok: false, status: 404 };
    const got = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!safeEqual(got, secrets.adminToken)) return { ok: false, status: 401 };
    return { ok: true };
  }

  async function routeAdminSummary(url) {
    const sinceMs = Number(url.searchParams.get('since_ms') ?? 0) || 0;
    const orders = await store.listOrders({ limit: 1000, sinceMs });
    const byProduct = {};
    let revenue = 0;
    for (const o of orders) {
      revenue += o.amountTotal; // 注文総額（カートは 1 注文の合計）
      const saved = (await store.getOrderItems?.(o.id)) ?? [];
      const items = saved.length ? saved : [{ productId: o.productId }];
      const amounts = itemAmounts(o.amountTotal, items.map((it) => it.amount ?? findProduct(config, it.productId)?.amountJpy));
      for (const [i, { productId, productName }] of items.entries()) {
        byProduct[productId] ??= { count: 0, revenue: 0, name: findProduct(config, productId)?.name ?? productName ?? productId };
        byProduct[productId].count += 1;
        byProduct[productId].revenue += amounts[i] ?? 0; // 内訳が確かでない注文は、合計（revenue）だけに数える
      }
    }
    return json({ orderCount: orders.length, revenue, currency: 'jpy', byProduct, sinceMs });
  }

  async function routeAdminOrders(url) {
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 20) || 20, 200);
    const orders = await store.listOrders({ limit });
    return json({
      orders: orders.map((o) => ({
        id: o.id,
        productId: o.productId,
        amountTotal: o.amountTotal,
        email: o.email,
        paidAt: o.paidAt,
      })),
    });
  }

  return {
    async fetch(request) {
      const url = new URL(request.url);
      let { pathname } = url;
      // 既存サイトの /store 配下にも置けるように、/store を外してから振り分ける（単独ドメインではそのまま動く）。
      const basePath = (pathname === '/store' || pathname.startsWith('/store/')) ? '/store' : '';
      if (basePath) pathname = pathname.slice('/store'.length) || '/';
      try {
        if (request.method === 'GET' && pathname === '/healthz') return json({ ok: true, version: VERSION });
        if (request.method === 'GET' && pathname === '/') return html(renderStorefront({ config, basePath }));
        if (request.method === 'GET' && pathname.startsWith('/api/admin/')) {
          const auth = adminAuth(request);
          if (!auth.ok) return json({ error: 'unauthorized' }, auth.status);
          if (pathname === '/api/admin/summary') return await routeAdminSummary(url);
          if (pathname === '/api/admin/orders') return await routeAdminOrders(url);
          return json({ error: 'not_found' }, 404);
        }
        if (request.method === 'POST' && pathname === '/api/checkout') return await routeCheckout(request);
        if (request.method === 'POST' && pathname === '/webhook/stripe') return await routeWebhook(request);
        if (request.method === 'GET' && pathname === '/api/order') return await routeOrder(url, basePath);
        if (request.method === 'GET' && pathname === '/thanks') return await routeThanks(url, basePath);
        if (request.method === 'GET' && pathname === '/cancel') return routeCancel();
        if (request.method === 'GET' && pathname.startsWith('/dl/')) return await routeDownload(pathname.slice(4));
        if (request.method === 'GET' && pathname === '/receipt') return await routeReceipt(url);
        if (request.method === 'GET' && pathname.startsWith('/legal/') && legalDocs) {
          const docKey = { tokusho: 'tokusho', terms: 'terms', privacy: 'privacy' }[pathname.slice(7)];
          if (docKey) return html(legalDocs[docKey]);
        }
        return json({ error: 'not_found' }, 404);
      } catch (err) {
        // 内部詳細は返さない。監査ログにのみ残す
        await store.appendEvent?.({ type: 'app_error', message: String(err?.message ?? err) });
        return json({ error: 'internal_error' }, 500);
      }
    },
  };
}
