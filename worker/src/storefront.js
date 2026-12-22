// 商品ページ（GET /）。表示は店の設定（config）だけで決まる。
//   config.storefront の項目（すべて任意）：
//     shopName / tagline / headline / lead（文字列か、行ごとの配列）  見出しまわりの文
//     logoText / logoSub / logoImage                                  左上のロゴ（既定は店名のみ）
//     homeUrl / homeLabel                                             本サイトへのリンク
//     coverLabel / heroImage / heroAlt / copyright                    表紙の小さな文字・画像・著作権表示
//     webFonts: true   Google Fonts を読み込む（既定は端末の書体）
//     gaId             Google アナリティクス（プライバシーポリシーの開示も自動で入る）
//     noindex / testMode
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const yen = (n) => (Number.isInteger(n) ? `¥${n.toLocaleString('ja-JP')}` : '—');

const WEB_FONTS = `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Shippori+Mincho:wght@500;600;700&family=Noto+Sans+JP:wght@400;500;700&display=swap" rel="stylesheet">`;

// 値は GA の ID に使われる文字だけに絞ってから script に埋め込む
function analyticsTag(gaId) {
  const id = String(gaId ?? '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!id) return '';
  return `<script async src="https://www.googletagmanager.com/gtag/js?id=${id}"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config', '${id}');</script>`;
}

function productCard([id, p], coverLabel) {
  const pid = esc(id);
  const tagline = p.tagline ? `<p class="ptag">${esc(p.tagline)}</p>` : '';
  const bullets = Array.isArray(p.bullets) && p.bullets.length ? `<ul class="bul">${p.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : '';
  const note = p.priceNote ?? (p.subscription ? '定期課金・税込' : '買い切り・税込');
  // 定期課金は買い切りとまとめて決済できないので、カートには入れない
  const buttons = p.subscription
    ? `<button class="btn" type="button" onclick="buy('${pid}',this)">申し込む</button>`
    : `<button class="btn ghost" type="button" onclick="addToCart('${pid}',this)">カートに入れる</button><button class="btn" type="button" onclick="buy('${pid}',this)">今すぐ購入</button>`;
  return `<article class="pcard" id="p-${pid}">
<div class="pcover"><span class="pcover-rule"></span><span class="pcover-title mincho">${esc(p.name)}</span>${coverLabel ? `<span class="pcover-brand">${esc(coverLabel)}</span>` : ''}</div>
<div class="pbody"><h2 class="pname mincho">${esc(p.name)}</h2>${tagline}${bullets}
<div class="buyrow"><span class="price mincho">${yen(p.amountJpy)}<small>${esc(note)}</small></span>
<span class="btns">${buttons}</span></div></div></article>`;
}

export function renderStorefront({ config, basePath = '' }) {
  const sf = config.storefront ?? {};
  const products = Object.entries(config.products ?? {});
  const shop = esc(sf.shopName ?? config.brandName ?? 'STORE');
  const lead = [sf.lead ?? '決済が完了すると、すぐに受け取れます。'].flat().map(esc).join('<br>');
  const contact = config.legal?.contactEmail;
  const qualified = Boolean(config.legal?.seller?.invoice?.qualified);
  const hasCart = products.some(([, p]) => !p.subscription);

  const brand = `<a class="brand" href="${esc(sf.homeUrl ?? `${basePath}/`)}">${sf.logoImage ? `<img src="${esc(sf.logoImage)}" alt="" width="30" height="30">` : ''}<span class="lk"><span class="lt">${sf.logoText ? esc(sf.logoText) : shop}</span>${sf.logoSub ? `<span class="ls">${esc(sf.logoSub)}</span>` : ''}</span></a>`;
  // ページのスクリプトが使う商品表（</script> の混入を無害化して埋め込む）
  const productsJs = JSON.stringify(
    Object.fromEntries(
      products.map(([id, p]) => [id, { name: p.name, price: Number.isInteger(p.amountJpy) ? p.amountJpy : null, subscription: Boolean(p.subscription) }])
    )
  ).replace(/</g, '\\u003c');

  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${sf.noindex ? '<meta name="robots" content="noindex">' : ''}${analyticsTag(sf.gaId)}
<title>${shop}｜直販ストア</title>
${sf.webFonts ? WEB_FONTS : ''}<style>
:root{--ink:#241f1a;--ink2:#4a443c;--shu:#b4502a;--shu-deep:#8f3c1f;--washi:#faf7f2;--washi2:#f1eade;--card:#fdfbf6;--line:#e7e1d4;--line2:#ddd5c7;--muted:#6b635a;--faint:#8a8175;--mincho:'Shippori Mincho','Yu Mincho','Hiragino Mincho ProN','Noto Serif JP',serif}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--washi);color:var(--ink);font-family:'Noto Sans JP','Hiragino Kaku Gothic ProN','Yu Gothic',system-ui,sans-serif;line-height:1.85}
a{color:inherit;text-decoration:none}
.mincho{font-family:var(--mincho)}
.wrap{max-width:1080px;margin:0 auto;padding:0 32px}
header.site{border-bottom:1px solid var(--line)}
header.site .row{display:flex;align-items:center;justify-content:space-between;padding-block:22px}
.brand{display:flex;align-items:center;gap:11px}
.brand img{flex:none;width:30px;height:30px}
.brand .lk{display:flex;flex-direction:column;line-height:1.05}
.brand .lt{font-family:var(--mincho);font-weight:600;font-size:18px;letter-spacing:.28em}
.brand .ls{font-size:10px;letter-spacing:.4em;color:var(--faint);margin-top:2px}
header.site .back{font-size:13px;color:var(--muted)}
header.site .back:hover{color:var(--shu)}
.hero{background:var(--washi2);border-bottom:1px solid var(--line)}
.hero .in{padding-block:50px 46px}
.hero .txt{max-width:680px}
.hero h1{font-family:var(--mincho);font-weight:700;font-size:54px;letter-spacing:.02em;color:var(--ink);line-height:1}
.hero .sub{font-family:var(--mincho);font-size:19px;letter-spacing:.06em;margin-top:14px;color:var(--ink2)}
.hero .rule{width:42px;height:2px;background:var(--shu);margin:24px 0}
.hero .tagq{font-family:var(--mincho);font-size:22px;letter-spacing:.06em;color:var(--ink);margin-bottom:14px}
.hero p.lead{font-size:14px;color:var(--muted);line-height:1.9}
main{padding:50px 0 64px}
.test{background:#fff7ed;border:1px solid #f0c9a8;color:#9a4a1f;border-radius:10px;padding:.8rem 1.1rem;margin-bottom:26px;font-size:.9rem}
.layout{display:grid;grid-template-columns:1fr 300px;gap:40px;align-items:start}
.sec-h{display:flex;align-items:flex-end;gap:16px;margin-bottom:24px}
.sec-h h2{font-family:var(--mincho);font-weight:700;font-size:28px;letter-spacing:.16em}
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
.flow h3{font-family:var(--mincho);font-size:20px;letter-spacing:.16em;margin-bottom:22px}
.step{display:flex;gap:15px;align-items:flex-start}
.step .n{flex:none;width:24px;height:24px;border-radius:50%;background:var(--shu);color:#fff;font-size:12px;display:flex;align-items:center;justify-content:center}
.step .st{font-family:var(--mincho);font-size:15px;margin-bottom:4px}
.step .sd{font-size:12px;color:var(--muted);line-height:1.7}
.flow .arr{height:16px;margin-left:11px;color:#c9c0af;font-size:12px}
.flow .note{font-size:11px;color:var(--faint);line-height:1.8;margin-top:22px;border-top:1px solid var(--line);padding-top:16px}
.trust{border-top:1px solid var(--line);background:var(--washi2)}
.trust .in{display:grid;grid-template-columns:1fr 1fr 1fr;gap:44px;padding-block:42px}
.trust .col{display:flex;gap:16px}
.trust .col svg{flex:none}
.trust h4{font-family:var(--mincho);font-size:15px;margin-bottom:9px}
.trust p{font-size:12px;color:var(--muted);line-height:1.8;margin-bottom:12px}
.trust a{font-size:12.5px;color:var(--shu)}
footer.site{border-top:1px solid #e2dccf;background:#efeae0}
footer.site .brand .lt{font-size:16px}
footer.site .brand .ls{font-size:9px}
footer.site .row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:14px;padding-block:34px}
footer.site .links a{font-size:12.5px;color:var(--muted)}
footer.site .links a:hover{color:var(--shu)}
footer.site .meta{font-size:11.5px;color:var(--faint);text-align:right;line-height:1.7}
.hero .in.has-art{display:grid;grid-template-columns:1fr 420px;gap:48px;align-items:center;padding-block:54px 50px}
.hero .art img{width:100%;height:auto;display:block;border:1px solid var(--line);border-radius:6px;box-shadow:0 8px 26px rgba(60,48,30,.12)}
.btns{display:flex;gap:10px;flex-wrap:wrap}
.btn.ghost{background:transparent;color:var(--shu);border:1px solid var(--shu)}
.btn.ghost:hover{background:#f6ece6}
.cartbox{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:22px;margin-bottom:20px}
.cartbox h3{font-family:var(--mincho);font-size:18px;letter-spacing:.12em;margin-bottom:14px}
.cartbox .empty{font-size:12.5px;color:var(--muted);line-height:1.8}
.cart-row{display:flex;justify-content:space-between;gap:10px;font-size:13px;padding:8px 0;border-bottom:1px dashed var(--line)}
.cart-row span:last-child{white-space:nowrap}
.cart-row button{background:none;border:0;color:var(--faint);cursor:pointer;font-size:11px;padding:0 2px}
.cart-row button:hover{color:var(--shu)}
.cart-total{font-size:13px;color:var(--muted);margin:14px 0 12px;text-align:right}
.cart-total span{font-size:21px;font-weight:700;color:var(--ink);margin-left:6px}
@media(max-width:820px){.wrap{padding:0 20px}.hero .in{grid-template-columns:1fr}.hero .in.has-art{grid-template-columns:1fr}.hero .art{display:none}.hero h1{font-size:42px}.layout{grid-template-columns:1fr}.trust .in{grid-template-columns:1fr;gap:24px}.pcard{grid-template-columns:1fr}.pcover{height:auto;flex-direction:row;align-items:center;gap:12px}.pcover-rule{margin-bottom:0}.pcover-brand{margin-top:0;margin-left:auto}}
</style></head><body>
<header class="site"><div class="wrap row">
${brand}
${sf.homeUrl ? `<a class="back" href="${esc(sf.homeUrl)}">${esc(sf.homeLabel ?? 'トップページ')} →</a>` : ''}
</div></header>
<section class="hero"><div class="wrap in${sf.heroImage ? ' has-art' : ''}">
<div class="txt"><h1 class="mincho">${shop}</h1>${sf.tagline ? `<p class="sub">${esc(sf.tagline)}</p>` : ''}<div class="rule"></div>
${sf.headline ? `<p class="tagq">${esc(sf.headline)}</p>` : ''}
<p class="lead">${lead}</p></div>
${sf.heroImage ? `<div class="art"><img src="${esc(sf.heroImage)}" alt="${esc(sf.heroAlt ?? '')}" loading="eager" width="860" height="484"></div>` : ''}
</div></section>
<main><div class="wrap">
${sf.testMode ? '<div class="test">現在テスト環境です。テスト用カードでのみ動作し、実際の課金は発生しません。正式販売は準備中です。</div>' : ''}
<div class="layout">
<div>
<div class="sec-h"><h2 class="mincho">商品一覧</h2><span class="ln"></span></div>
${products.map((entry) => productCard(entry, sf.coverLabel)).join('\n') || '<p style="color:var(--muted)">現在ご案内できる商品はありません。</p>'}
<p style="color:var(--faint);font-size:.82rem;margin-top:4px">購入後、ダウンロード用のリンクとライセンスキーをお渡しします。ダウンロードには有効期限があります。</p>
</div>
<aside class="rightcol">
${hasCart ? `<div id="cart" class="cartbox">
<h3 class="mincho">カート</h3>
<div id="cart-body"><p class="empty">「カートに入れる」で商品を追加すると、まとめて購入できます。</p></div>
<div id="cart-foot" hidden><div class="cart-total">合計 <span id="cart-total">¥0</span></div>
<button class="btn" type="button" onclick="checkoutCart(this)">まとめて購入</button></div>
</div>` : ''}
<div class="flow">
<h3 class="mincho">ご購入の流れ</h3>
<div class="step"><span class="n">1</span><div><div class="st">商品を選ぶ</div><div class="sd">商品のボタンから、購入手続きに進みます。</div></div></div>
<div class="arr">↓</div>
<div class="step"><span class="n">2</span><div><div class="st">お支払い</div><div class="sd">Stripe の安全な決済画面でお支払いいただきます。</div></div></div>
<div class="arr">↓</div>
<div class="step"><span class="n">3</span><div><div class="st">ダウンロード</div><div class="sd">決済完了後、購入した商品をすぐにダウンロードできます。</div></div></div>
<p class="note">※ ダウンロード商品のため、物理的な配送はありません。</p>
</div>
</aside>
</div></div></main>
<section class="trust"><div class="wrap in">
<div class="col"><svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="#5a5247" stroke-width="1.3"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="15.5" x2="15" y2="15.5"/></svg><div><h4 class="mincho">特商法表記</h4><p>事業者情報・返品条件などを明記しています。</p><a href="${basePath}/legal/tokusho">特商法表記を見る →</a></div></div>
<div class="col"><svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="#5a5247" stroke-width="1.3"><path d="M5 3h11l3 3v15H5z"/><line x1="8" y1="9" x2="16" y2="9"/><line x1="8" y1="12.5" x2="16" y2="12.5"/><path d="M11 17l1.5 1.5L16 15"/></svg><div>${
    qualified
      ? '<h4 class="mincho">適格請求書（インボイス）対応</h4><p>適格請求書の発行に対応しています。</p>'
      : '<h4 class="mincho">領収書の発行</h4><p>購入後の画面から領収書を表示・保存できます（適格請求書ではありません）。</p>'
  }<a href="${basePath}/legal/terms">利用規約を見る →</a></div></div>
<div class="col"><svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="#5a5247" stroke-width="1.3"><rect x="5" y="10" width="14" height="10" rx="1.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15" r="1.3"/></svg><div><h4 class="mincho">安全な決済</h4><p>クレジットカード決済は Stripe を利用し、安全に処理されます。</p><a href="${basePath}/legal/privacy">プライバシーポリシー →</a></div></div>
</div></section>
<footer class="site"><div class="wrap row">
${brand}
<div class="meta"><div class="links"><a href="${basePath}/legal/tokusho">特定商取引法に基づく表記</a>・<a href="${basePath}/legal/terms">利用規約</a>・<a href="${basePath}/legal/privacy">プライバシーポリシー</a></div>
${contact ? `<div>お問い合わせ: ${esc(contact)}</div>` : ''}
<div>決済は Stripe を利用します。 ${esc(sf.copyright ?? `© ${sf.shopName ?? config.brandName ?? ''}`)}</div></div>
</div></footer>
<script>
var BASE=${JSON.stringify(basePath)};
var PRODUCTS=${productsJs};
var CART_KEY='misho_cart';
function known(id){return Object.prototype.hasOwnProperty.call(PRODUCTS,id)}
function getCart(){try{return (JSON.parse(localStorage.getItem(CART_KEY))||[]).filter(function(id){return known(id)&&!PRODUCTS[id].subscription})}catch(e){return[]}}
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
  c.forEach(function(id){var p=PRODUCTS[id];total+=p.price||0;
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
function buy(id,btn){return postCheckout(PRODUCTS[id].subscription?{productId:id}:{productIds:[id]},btn);}
function checkoutCart(btn){var c=getCart();if(c.length===0){alert('カートが空です。商品を追加してください。');return;}return postCheckout({productIds:c},btn);}
document.addEventListener('DOMContentLoaded',renderCart);
</script>
</body></html>`;
}
