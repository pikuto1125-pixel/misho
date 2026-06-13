// HTTP ルーター（runtime 非依存・DI 設計）
// 本番は Cloudflare Workers（index.js が D1/R2 を注入）、テストは MemoryStore + Map を注入。
// 起動時 gate：legal 設定がある場合、コンプライアンス機械チェックの major 残存で構築自体を拒否する
// （「不備のある法表記ページを配信できない」を構造で保証）。
import { verifyStripeSignature, handleStripeEvent } from '../../core/src/webhook.js';
import { buildCheckoutSessionParams } from '../../core/src/checkout.js';
import { stripeCreateCheckoutSession } from '../../core/src/stripeform.js';
import { signDownloadToken, verifyDownloadToken } from '../../core/src/token.js';
import { buildReceipt, renderReceiptHtml } from '../../core/src/receipt.js';
import { generateLegalDocs } from '../../core/legal/templates.js';
import { runComplianceChecklist } from '../../core/legal/checklist.js';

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
  if (!secrets?.downloadTokenSecret) throw new Error('secrets.downloadTokenSecret required');

  // 公開ブロック gate：legal 文書は major 0 でなければアプリを起動させない
  let legalDocs = null;
  if (config.legal) {
    legalDocs = generateLegalDocs(config.legal);
    const check = runComplianceChecklist(legalDocs, config.legal);
    if (!check.ok) {
      const majors = [...check.failures, ...check.configFindings].filter((f) => f.severity === 'major');
      throw new Error(`compliance gate failed: ${majors.map((f) => f.id).join(', ')}`);
    }
  }

  async function routeCheckout(request) {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'invalid_json' }, 400);
    }
    const product = config.products?.[body?.productId];
    if (!product) return json({ error: 'unknown_product' }, 404);
    const params = buildCheckoutSessionParams({ product: { id: body.productId, ...product }, config });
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

  async function buildOrderView(sessionId) {
    const order = await store.getOrderBySession(sessionId);
    if (!order) return null;
    const product = config.products?.[order.productId] ?? {};
    const license = await store.getLicenseByOrder(order.id);
    // 期限は「購入時刻 + TTL」に固定（S-3: now() 起点だと /thanks 再表示のたびに延命し UI 表記と乖離する）
    const expiresAt = order.paidAt + (config.downloadTtlMs ?? DEFAULT_DOWNLOAD_TTL_MS);
    const expired = now() > expiresAt;
    const downloads = expired ? [] : (product.files ?? []).map((f) => ({
      fileId: f.id,
      filename: f.filename ?? f.id,
      path: `/dl/${signDownloadToken({ orderId: order.id, fileId: f.id, expiresAt }, secrets.downloadTokenSecret)}`,
    }));
    const fullKey = license?.key ?? null;
    return {
      order: { id: order.id, productId: order.productId, amountTotal: order.amountTotal, currency: order.currency },
      productName: product.name ?? order.productId,
      licenseKey: fullKey == null ? null : expired ? maskLicenseKey(fullKey) : fullKey,
      licenseKeyMasked: expired && fullKey != null,
      expiresAt,
      expired,
      downloads,
      receiptPath: `/receipt?session_id=${encodeURIComponent(sessionId)}`,
    };
  }

  async function routeOrder(url) {
    const sessionId = url.searchParams.get('session_id');
    if (!sessionId) return json({ error: 'session_id_required' }, 400);
    const view = await buildOrderView(sessionId);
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

  async function routeThanks(url) {
    const sessionId = url.searchParams.get('session_id');
    if (!sessionId) return html(page('エラー', '<h1>セッションが見つかりません</h1><p class="note">購入完了メール記載のリンクからやり直してください。</p>'), 400);
    const view = await buildOrderView(sessionId);
    if (!view) {
      // Stripe の redirect が webhook より先に着く race → 自動リロードで吸収（404 にしない）
      return html(page('決済を確認しています', '<h1>決済を確認しています…</h1><p>このページは数秒ごとに自動更新されます。そのままお待ちください。</p>', '<meta http-equiv="refresh" content="3">'));
    }
    const ttlH = Math.round((config.downloadTtlMs ?? DEFAULT_DOWNLOAD_TTL_MS) / 3600000);
    const contact = config.legal?.contactEmail ? `<p class="note">お困りの際: ${esc(config.legal.contactEmail)}</p>` : '';
    if (view.expired) {
      const body = `<h1>ダウンロード期限が過ぎています</h1>
<p>${esc(view.productName)}</p>
${view.licenseKey ? `<p>ライセンスキー（一部伏字）:</p><div class="key">${esc(view.licenseKey)}</div>` : ''}
<p class="note">ダウンロードリンクの有効期限（購入から約 ${ttlH} 時間）が過ぎました。再発行が必要な場合はご連絡ください。</p>
<p><a href="${esc(view.receiptPath)}">領収書を表示</a></p>
${contact}`;
      return html(page('ダウンロード期限切れ', body));
    }
    const dlLinks = view.downloads.map((d) => `<p><a class="btn" href="${esc(d.path)}">📥 ${esc(d.filename)}</a></p>`).join('');
    const body = `<h1>ご購入ありがとうございます</h1>
<p>${esc(view.productName)}</p>
${view.licenseKey ? `<p>ライセンスキー（保管してください）:</p><div class="key">${esc(view.licenseKey)}</div>` : ''}
${dlLinks}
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
    const product = config.products?.[order.productId] ?? { name: order.productId };
    // buildReceipt の seller は { brandName, invoice } 形。brandName は config.legal 直下・
    // invoice は config.legal.seller 配下に分かれているため、ここで合成して渡す
    const seller = { brandName: config.legal?.brandName ?? config.brandName ?? 'STORE', ...(config.legal?.seller ?? {}) };
    const receipt = buildReceipt({ order, product, seller, now: now() });
    return html(renderReceiptHtml(receipt));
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
      revenue += o.amountTotal;
      byProduct[o.productId] ??= { count: 0, revenue: 0, name: config.products?.[o.productId]?.name ?? o.productId };
      byProduct[o.productId].count += 1;
      byProduct[o.productId].revenue += o.amountTotal;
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
      const { pathname } = url;
      try {
        if (request.method === 'GET' && pathname === '/healthz') return json({ ok: true });
        if (request.method === 'GET' && pathname.startsWith('/api/admin/')) {
          const auth = adminAuth(request);
          if (!auth.ok) return json({ error: 'unauthorized' }, auth.status);
          if (pathname === '/api/admin/summary') return await routeAdminSummary(url);
          if (pathname === '/api/admin/orders') return await routeAdminOrders(url);
          return json({ error: 'not_found' }, 404);
        }
        if (request.method === 'POST' && pathname === '/api/checkout') return await routeCheckout(request);
        if (request.method === 'POST' && pathname === '/webhook/stripe') return await routeWebhook(request);
        if (request.method === 'GET' && pathname === '/api/order') return await routeOrder(url);
        if (request.method === 'GET' && pathname === '/thanks') return await routeThanks(url);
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
