// HTTP ルーター（runtime 非依存・DI 設計）
// 本番は Cloudflare Workers（index.js が D1/R2 を注入）、テストは MemoryStore + Map を注入。
// 起動時 gate：legal 設定がある場合、コンプライアンス機械チェックの major 残存で構築自体を拒否する
// （「不備のある法表記ページを配信できない」を構造で保証）。
import { verifyStripeSignature, handleStripeEvent } from '../../core/src/webhook.js';
import { buildCheckoutSessionParams, buildCartCheckoutSessionParams } from '../../core/src/checkout.js';
import { stripeCreateCheckoutSession } from '../../core/src/stripeform.js';
import { signDownloadToken, verifyDownloadToken } from '../../core/src/token.js';
import { buildReceipt, buildReceiptItems, renderReceiptHtml } from '../../core/src/receipt.js';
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

  // 公開ブロック gate：商品を売るなら legal 文書は必須・major 0 でなければアプリを起動させない。
  // legal を書き忘れた／消した config が「特商法ページ無しで販売可能」になる fail-open を構造で塞ぐ
  // （特商法表記の不掲示は Stripe 禁止業種＝凍結トリガであり、本プロジェクトの凍結回避 moat を裏口で無効化するため）。
  const hasSellableProducts = config.products && Object.keys(config.products).length > 0;
  let legalDocs = null;
  if (config.legal) {
    legalDocs = generateLegalDocs(config.legal);
    const check = runComplianceChecklist(legalDocs, config.legal);
    if (!check.ok) {
      const majors = [...check.failures, ...check.configFindings].filter((f) => f.severity === 'major');
      throw new Error(`compliance gate failed: ${majors.map((f) => f.id).join(', ')}`);
    }
  } else if (hasSellableProducts) {
    throw new Error('config.legal required: 販売商品があるのに特商法/利用規約/プライバシーポリシー設定がありません（特商法表記の不掲示は Stripe 禁止業種・凍結リスク・fail-open 封じ）');
  }

  async function routeCheckout(request) {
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
        const p = config.products?.[id];
        if (!p) return json({ error: 'unknown_product', productId: id }, 404); // 1 つでも未知なら作らない
        items.push({ id, ...p });
      }
      const params = buildCartCheckoutSessionParams({ items, config });
      const r = await stripeCreateCheckoutSession({ params, secretKey: secrets.stripeSecretKey, fetchImpl });
      if (!r.ok) return json({ error: 'stripe_error', detail: r.error }, 502);
      return json({ url: r.session.url });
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
      entries = items.map((it) => ({ productId: it.productId, licenseKey: it.licenseKey ?? null }));
    } else {
      const license = await store.getLicenseByOrder(order.id);
      entries = [{ productId: order.productId, licenseKey: license?.key ?? null }];
    }

    const products = entries.map((e) => {
      const product = config.products?.[e.productId] ?? {};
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
        productName: product.name ?? e.productId,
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

  async function routeThanks(url, basePath = '') {
    const sessionId = url.searchParams.get('session_id');
    if (!sessionId) return html(page('エラー', '<h1>セッションが見つかりません</h1><p class="note">購入完了メール記載のリンクからやり直してください。</p>'), 400);
    const view = await buildOrderView(sessionId, basePath);
    if (!view) {
      // Stripe の redirect が webhook より先に着く race → 自動リロードで吸収（404 にしない）
      return html(page('決済を確認しています', '<h1>決済を確認しています…</h1><p>このページは数秒ごとに自動更新されます。そのままお待ちください。</p>', '<meta http-equiv="refresh" content="3">'));
    }
    const ttlH = Math.round((config.downloadTtlMs ?? DEFAULT_DOWNLOAD_TTL_MS) / 3600000);
    const contact = config.legal?.contactEmail ? `<p class="note">お困りの際: ${esc(config.legal.contactEmail)}</p>` : '';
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

  // ---- storefront（/store/ 商品ページ・買い物導線の入口。config.products 駆動・basePath 対応）----
  function routeStorefront(basePath) {
    const sf = config.storefront ?? {};
    const shop = esc(sf.shopName ?? config.brandName ?? 'STORE');
    const tagline = sf.tagline ? esc(sf.tagline) : '';
    const robots = sf.noindex ? '<meta name="robots" content="noindex">' : '';
    const heroImg = sf.heroImage ? esc(sf.heroImage) : '';
    // GA4 計測（config 駆動・gaId があれば挿入＝OSS 汎用性維持。値は GA ID 形式 [A-Za-z0-9_-] に限定して script へ安全に埋め込む）
    const gaId = sf.gaId ? String(sf.gaId).replace(/[^A-Za-z0-9_-]/g, '') : '';
    const ga = gaId ? `<script async src="https://www.googletagmanager.com/gtag/js?id=${gaId}"></script>\n<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config', '${gaId}');</script>` : '';
    // カート合計計算用の価格マップ（</script> 混入を無害化して script に埋め込む）
    const productsJs = JSON.stringify(
      Object.fromEntries(
        Object.entries(config.products ?? {}).map(([id, p]) => [id, { name: p.name, price: Number.isInteger(p.amountJpy) ? p.amountJpy : null }])
      )
    ).replace(/</g, '\\u003c');
    const cards = Object.entries(config.products ?? {}).map(([id, p]) => {
      const price = Number.isInteger(p.amountJpy) ? '¥' + p.amountJpy.toLocaleString('ja-JP') : '—';
      const tag = p.tagline ? `<p class="ptag">${esc(p.tagline)}</p>` : '';
      const bullets = Array.isArray(p.bullets) && p.bullets.length
        ? `<ul class="bul">${p.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : '';
      return `<article class="pcard" id="p-${esc(id)}">
<div class="pcover"><span class="pcover-rule"></span><span class="pcover-title mincho">${esc(p.name)}</span><span class="pcover-brand">misho</span></div>
<div class="pbody"><h2 class="pname mincho">${esc(p.name)}</h2>${tag}${bullets}
<div class="buyrow"><span class="price mincho">${price}<small>買い切り・税込</small></span>
<span class="btns"><button class="btn ghost" type="button" onclick="addToCart('${esc(id)}',this)">カートに入れる</button><button class="btn" type="button" onclick="buy('${esc(id)}',this)">今すぐ購入</button></span></div></div></article>`;
    }).join('\n');
    const testBanner = sf.testMode
      ? `<div class="test">現在テスト環境です。テスト用カードでのみ動作し、実際の課金は発生しません。正式販売は準備中です。</div>` : '';
    const contact = config.legal?.contactEmail ? esc(config.legal.contactEmail) : '';
    const spark = `<svg viewBox="0 0 48 48" width="30" height="30" style="flex:none"><g stroke="#b4502a" stroke-width="1.4" stroke-linecap="round"><line x1="24" y1="21" x2="24" y2="9"/><line x1="24" y1="21" x2="24" y2="12" transform="rotate(45 24 24)"/><line x1="24" y1="21" x2="24" y2="9" transform="rotate(90 24 24)"/><line x1="24" y1="21" x2="24" y2="12" transform="rotate(135 24 24)"/><line x1="24" y1="21" x2="24" y2="9" transform="rotate(180 24 24)"/><line x1="24" y1="21" x2="24" y2="12" transform="rotate(225 24 24)"/><line x1="24" y1="21" x2="24" y2="9" transform="rotate(270 24 24)"/><line x1="24" y1="21" x2="24" y2="12" transform="rotate(315 24 24)"/></g></svg>`;
    const body = `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${robots}${ga}
<title>${shop}｜直販ストア</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Shippori+Mincho:wght@500;600;700&family=Noto+Sans+JP:wght@400;500;700&display=swap" rel="stylesheet"><style>
:root{--ink:#241f1a;--ink2:#4a443c;--shu:#b4502a;--shu-deep:#8f3c1f;--washi:#faf7f2;--washi2:#f1eade;--card:#fdfbf6;--line:#e7e1d4;--line2:#ddd5c7;--muted:#6b635a;--faint:#8a8175}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--washi);color:var(--ink);font-family:'Noto Sans JP','Hiragino Kaku Gothic ProN','Yu Gothic',system-ui,sans-serif;line-height:1.85}
a{color:inherit;text-decoration:none}
.mincho{font-family:'Shippori Mincho','Yu Mincho',serif}
.wrap{max-width:1080px;margin:0 auto;padding:0 32px}
header.site{border-bottom:1px solid var(--line)}
header.site .row{display:flex;align-items:center;justify-content:space-between;padding:22px 0}
.brand{display:flex;align-items:center;gap:11px}
.brand .lk{display:flex;flex-direction:column;line-height:1.05}
.brand .ja{font-family:'Shippori Mincho',serif;font-weight:600;font-size:18px;letter-spacing:.28em}
.brand .en{font-size:10px;letter-spacing:.4em;color:var(--faint);margin-top:2px}
header.site .back{font-size:13px;color:var(--muted)}
header.site .back:hover{color:var(--shu)}
.hero{background:var(--washi2);border-bottom:1px solid var(--line)}
.hero .in{padding:50px 0 46px;max-width:680px}
.hero h1{font-family:'Shippori Mincho',serif;font-weight:700;font-size:54px;letter-spacing:.02em;color:var(--ink);line-height:1}
.hero .sub{font-family:'Shippori Mincho',serif;font-size:19px;letter-spacing:.06em;margin-top:14px;color:var(--ink2)}
.hero .rule{width:42px;height:2px;background:var(--shu);margin:24px 0}
.hero .tagq{font-family:'Shippori Mincho',serif;font-size:22px;letter-spacing:.06em;color:var(--ink);margin-bottom:14px}
.hero p.lead{font-size:14px;color:var(--muted);line-height:1.9}
main{padding:50px 0 64px}
.test{background:#fff7ed;border:1px solid #f0c9a8;color:#9a4a1f;border-radius:10px;padding:.8rem 1.1rem;margin-bottom:26px;font-size:.9rem}
.layout{display:grid;grid-template-columns:1fr 300px;gap:40px;align-items:start}
.sec-h{display:flex;align-items:flex-end;gap:16px;margin-bottom:24px}
.sec-h h2{font-family:'Shippori Mincho',serif;font-weight:700;font-size:28px;letter-spacing:.16em}
.sec-h .ln{flex:1;height:1px;background:var(--line);margin-bottom:8px}
.pcard{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:24px;display:grid;grid-template-columns:140px 1fr;gap:24px;margin-bottom:20px;align-items:center}
.pcover{height:178px;background:#f4eee1;border:1px solid var(--line2);border-radius:3px;box-shadow:0 1px 4px rgba(60,48,30,.08);padding:18px 16px;display:flex;flex-direction:column}
.pcover-rule{width:22px;height:2px;background:var(--ink);margin-bottom:14px}
.pcover-title{font-size:15px;line-height:1.4;letter-spacing:.04em;color:var(--ink)}
.pcover-brand{margin-top:auto;font-size:9px;letter-spacing:.3em;color:var(--faint)}
.pname{font-size:21px;letter-spacing:.04em;color:var(--ink);margin-bottom:10px}
.ptag{font-size:13.5px;color:var(--muted);line-height:1.8;margin-bottom:12px}
.bul{margin:0 0 16px;padding-left:1.1rem;font-size:13px;color:var(--ink2)}.bul li{margin:.3rem 0;line-height:1.7}
.buyrow{display:flex;align-items:flex-end;justify-content:space-between;gap:14px;flex-wrap:wrap}
.price{font-size:26px;color:var(--ink);font-weight:700}.price small{display:block;font-size:.7rem;color:var(--faint);font-weight:400;letter-spacing:.04em}
.btn{display:inline-flex;align-items:center;gap:9px;background:var(--shu);color:#fff;border:0;border-radius:4px;padding:13px 26px;font-size:14px;font-weight:600;cursor:pointer;transition:background .2s}
.btn:hover{background:var(--shu-deep)}
.btn:disabled{opacity:.6;cursor:default}
.flow{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:26px}
.flow h3{font-family:'Shippori Mincho',serif;font-size:20px;letter-spacing:.16em;margin-bottom:22px}
.step{display:flex;gap:15px;align-items:flex-start}
.step .n{flex:none;width:24px;height:24px;border-radius:50%;background:var(--shu);color:#fff;font-size:12px;display:flex;align-items:center;justify-content:center}
.step .st{font-family:'Shippori Mincho',serif;font-size:15px;margin-bottom:4px}
.step .sd{font-size:12px;color:var(--muted);line-height:1.7}
.flow .arr{height:16px;margin-left:11px;color:#c9c0af;font-size:12px}
.flow .note{font-size:11px;color:var(--faint);line-height:1.8;margin-top:22px;border-top:1px solid var(--line);padding-top:16px}
.trust{border-top:1px solid var(--line);background:var(--washi2)}
.trust .in{display:grid;grid-template-columns:1fr 1fr 1fr;gap:44px;padding:42px 0}
.trust .col{display:flex;gap:16px}
.trust .col svg{flex:none}
.trust h4{font-family:'Shippori Mincho',serif;font-size:15px;margin-bottom:9px}
.trust p{font-size:12px;color:var(--muted);line-height:1.8;margin-bottom:12px}
.trust a{font-size:12.5px;color:var(--shu)}
footer.site{border-top:1px solid #e2dccf;background:#efeae0}
footer.site .row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:14px;padding:34px 0}
footer.site .links a{font-size:12.5px;color:var(--muted)}
footer.site .links a:hover{color:var(--shu)}
footer.site .meta{font-size:11.5px;color:var(--faint);text-align:right;line-height:1.7}
.hero .in.has-art{display:grid;grid-template-columns:1fr 420px;gap:48px;align-items:center;max-width:1080px;padding:54px 32px 50px}
.hero .art img{width:100%;height:auto;display:block;border:1px solid var(--line);border-radius:6px;box-shadow:0 8px 26px rgba(60,48,30,.12)}
.btns{display:flex;gap:10px;flex-wrap:wrap}
.btn.ghost{background:transparent;color:var(--shu);border:1px solid var(--shu)}
.btn.ghost:hover{background:#f6ece6}
.cartbox{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:22px;margin-bottom:20px}
.cartbox h3{font-family:'Shippori Mincho',serif;font-size:18px;letter-spacing:.12em;margin-bottom:14px}
.cartbox .empty{font-size:12.5px;color:var(--muted);line-height:1.8}
.cart-row{display:flex;justify-content:space-between;gap:10px;font-size:13px;padding:8px 0;border-bottom:1px dashed var(--line)}
.cart-row button{background:none;border:0;color:var(--faint);cursor:pointer;font-size:11px;padding:0 2px}
.cart-row button:hover{color:var(--shu)}
.cart-total{font-size:13px;color:var(--muted);margin:14px 0 12px;text-align:right}
.cart-total span{font-size:21px;font-weight:700;color:var(--ink);margin-left:6px}
@media(max-width:820px){.hero .in{grid-template-columns:1fr}.hero .in.has-art{grid-template-columns:1fr}.hero .art{display:none}.hero h1{font-size:42px}.layout{grid-template-columns:1fr}.trust .in{grid-template-columns:1fr;gap:24px}.pcard{grid-template-columns:1fr}.pcover{height:auto;flex-direction:row;align-items:center;gap:12px}.pcover-rule{margin-bottom:0}.pcover-brand{margin-top:0;margin-left:auto}}
</style></head><body>
<header class="site"><div class="wrap row">
<a class="brand" href="https://nokaji.jp/">${spark}<span class="lk"><span class="ja">野鍛冶</span><span class="en">NOKAJI</span></span></a>
<a class="back" href="https://nokaji.jp/">野鍛冶トップ →</a>
</div></header>
<section class="hero"><div class="wrap in${heroImg ? ' has-art' : ''}">
<div class="txt"><h1 class="mincho">${shop}</h1>${tagline ? `<p class="sub">${tagline}</p>` : ''}<div class="rule"></div>
<p class="tagq">個人の仕事道具を、打って渡す。</p>
<p class="lead">個人で開発し、届けるあなたのための、すぐに使える道具たち。<br>すべてダウンロードで、決済後すぐにご利用いただけます。</p></div>
${heroImg ? `<div class="art"><img src="${heroImg}" alt="金床と火花の水墨画" loading="eager" width="860" height="484"></div>` : ''}
</div></section>
<main><div class="wrap">
${testBanner}
<div class="layout">
<div>
<div class="sec-h"><h2 class="mincho">商品一覧</h2><span class="ln"></span></div>
${cards || '<p style="color:var(--muted)">現在ご案内できる商品はありません。</p>'}
<p style="color:var(--faint);font-size:.82rem;margin-top:4px">購入後、ダウンロード用のリンクとライセンスキーをお渡しします。ダウンロードには有効期限があります。</p>
</div>
<aside class="rightcol">
<div id="cart" class="cartbox">
<h3 class="mincho">カート</h3>
<div id="cart-body"><p class="empty">「カートに入れる」で商品を追加すると、まとめて購入できます。</p></div>
<div id="cart-foot" hidden><div class="cart-total">合計 <span id="cart-total">¥0</span></div>
<button class="btn" type="button" onclick="checkoutCart(this)">まとめて購入</button></div>
</div>
<div class="flow">
<h3 class="mincho">ご購入の流れ</h3>
<div class="step"><span class="n">1</span><div><div class="st">商品を選ぶ</div><div class="sd">「カートに入れる」または「今すぐ購入」を押します。</div></div></div>
<div class="arr">↓</div>
<div class="step"><span class="n">2</span><div><div class="st">お支払い</div><div class="sd">Stripe の安全な決済画面でまとめてお支払いいただきます。</div></div></div>
<div class="arr">↓</div>
<div class="step"><span class="n">3</span><div><div class="st">ダウンロード</div><div class="sd">決済完了後、購入した商品をすぐにダウンロードできます。</div></div></div>
<p class="note">※ ダウンロード商品のため、物理的な配送はありません。</p>
</div>
</aside>
</div></div></main>
<section class="trust"><div class="wrap in">
<div class="col"><svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="#5a5247" stroke-width="1.3"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="15.5" x2="15" y2="15.5"/></svg><div><h4 class="mincho">特商法表記</h4><p>事業者情報・返品条件などを明記しています。</p><a href="${basePath}/legal/tokusho">特商法表記を見る →</a></div></div>
<div class="col"><svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="#5a5247" stroke-width="1.3"><path d="M5 3h11l3 3v15H5z"/><line x1="8" y1="9" x2="16" y2="9"/><line x1="8" y1="12.5" x2="16" y2="12.5"/><path d="M11 17l1.5 1.5L16 15"/></svg><div><h4 class="mincho">適格請求書（インボイス）対応</h4><p>適格請求書の発行に対応しています。</p><a href="${basePath}/legal/terms">利用規約を見る →</a></div></div>
<div class="col"><svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="#5a5247" stroke-width="1.3"><rect x="5" y="10" width="14" height="10" rx="1.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15" r="1.3"/></svg><div><h4 class="mincho">安全な決済</h4><p>クレジットカード決済は Stripe を利用し、安全に処理されます。</p><a href="${basePath}/legal/privacy">プライバシーポリシー →</a></div></div>
</div></section>
<footer class="site"><div class="wrap row">
<a class="brand" href="https://nokaji.jp/">${spark}<span class="lk"><span class="ja" style="font-size:16px">野鍛冶</span><span class="en" style="font-size:9px">NOKAJI</span></span></a>
<div class="meta"><div class="links"><a href="${basePath}/legal/tokusho">特定商取引法に基づく表記</a>・<a href="${basePath}/legal/terms">利用規約</a>・<a href="${basePath}/legal/privacy">プライバシーポリシー</a></div>
${contact ? `<div>お問い合わせ: ${contact}</div>` : ''}
<div>決済は Stripe を利用します。 © 2026 nokaji.jp</div></div>
</div></footer>
<script>
var BASE=${JSON.stringify(basePath)};
var PRODUCTS=${productsJs};
var CART_KEY='misho_cart';
function getCart(){try{return (JSON.parse(localStorage.getItem(CART_KEY))||[]).filter(function(id){return PRODUCTS[id]})}catch(e){return[]}}
function setCart(a){try{localStorage.setItem(CART_KEY,JSON.stringify(a))}catch(e){}renderCart();}
function addToCart(id){var c=getCart();if(c.indexOf(id)<0)c.push(id);setCart(c);}
function removeFromCart(id){setCart(getCart().filter(function(x){return x!==id}));}
function yen(n){return '¥'+Number(n||0).toLocaleString('ja-JP');}
function escH(s){return String(s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function renderCart(){
  var c=getCart();var body=document.getElementById('cart-body');var foot=document.getElementById('cart-foot');
  if(!body)return;
  if(c.length===0){body.innerHTML='<p class="empty">「カートに入れる」で商品を追加すると、まとめて購入できます。</p>';if(foot)foot.hidden=true;return;}
  var total=0;var rows='';
  c.forEach(function(id){var p=PRODUCTS[id];if(!p)return;total+=p.price||0;
    rows+='<div class="cart-row"><span>'+escH(p.name)+'</span><span>'+yen(p.price)+' <button type="button" onclick="removeFromCart(\\''+id+'\\')">取消</button></span></div>';});
  body.innerHTML=rows;
  var tt=document.getElementById('cart-total');if(tt)tt.textContent=yen(total);
  if(foot)foot.hidden=false;
}
async function postCheckout(payload,btn){
  var t=btn?btn.textContent:'';if(btn){btn.disabled=true;btn.textContent='処理中…';}
  try{
    var r=await fetch(BASE+'/api/checkout',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
    var d=await r.json();
    if(d&&d.url){location.href=d.url;return;}
    alert('決済の開始に失敗しました。時間をおいて再度お試しください。');
  }catch(e){alert('通信エラーが発生しました。');}
  if(btn){btn.disabled=false;btn.textContent=t;}
}
function buy(id,btn){return postCheckout({productIds:[id]},btn);}
function checkoutCart(btn){var c=getCart();if(c.length===0){alert('カートが空です。商品を追加してください。');return;}return postCheckout({productIds:c},btn);}
document.addEventListener('DOMContentLoaded',renderCart);
</script>
</body></html>`;
    return html(body);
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
      // カート：商品ごとに明細（金額は config 価格・合計は order.amountTotal で税計算）
      const lineItems = items.map((it) => {
        const p = config.products?.[it.productId] ?? { name: it.productId };
        return { name: p.name ?? it.productId, amountJpy: p.amountJpy ?? 0 };
      });
      const receipt = buildReceiptItems({ order, items: lineItems, seller, now: now() });
      return html(renderReceiptHtml(receipt));
    }
    const product = config.products?.[order.productId] ?? { name: order.productId };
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
      revenue += o.amountTotal; // 注文総額（カートは 1 注文の合計）
      const items = (await store.getOrderItems?.(o.id)) ?? [];
      const ids = items.length ? items.map((i) => i.productId) : [o.productId];
      for (const pid of ids) {
        byProduct[pid] ??= { count: 0, revenue: 0, name: config.products?.[pid]?.name ?? pid };
        byProduct[pid].count += 1;
        // 商品別売上は config 価格で按分（カート時の合計按分・単一商品では総額と一致）
        byProduct[pid].revenue += ids.length === 1 ? o.amountTotal : (config.products?.[pid]?.amountJpy ?? 0);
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
      // nokaji.jp/store/* 同一ゾーンレール: /store 前置を剥がして root ルーティングに合流。
      // workers.dev の root パスは prefix 無し＝従来通り動作（additive・既存を壊さない）。
      const basePath = (pathname === '/store' || pathname.startsWith('/store/')) ? '/store' : '';
      if (basePath) pathname = pathname.slice('/store'.length) || '/';
      try {
        if (request.method === 'GET' && pathname === '/healthz') return json({ ok: true });
        if (request.method === 'GET' && pathname === '/') return routeStorefront(basePath);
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
