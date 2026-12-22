// 商品ページ（GET /）：店の設定だけで表示が決まることと、購入ボタンの動きを固定する
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderStorefront } from '../src/storefront.js';

const CONFIG = {
  brandName: 'サンプル商店',
  baseUrl: 'https://store.test',
  products: {
    kit: { name: 'はじめての型キット', amountJpy: 1500 },
    support: { name: '月額サポート', amountJpy: 980, subscription: true, stripePriceId: 'price_s' },
  },
  legal: { contactEmail: 'contact@store.test', seller: { disclosureMode: 'on_request', invoice: { qualified: false } } },
};
const render = (over = {}, basePath = '') => renderStorefront({ config: { ...CONFIG, ...over }, basePath });
const card = (html, id) => html.match(new RegExp(`<article class="pcard" id="p-${id}">[\\s\\S]*?</article>`))[0];

test('設定していない店名・リンク・画像説明・外部フォントは出さない', () => {
  const html = render();
  assert.ok(!/nokaji|野鍛冶|金床|misho<\/span>/i.test(html), '配布元の店の表示が残っていない');
  assert.ok(!html.includes('fonts.googleapis.com'), '外部フォントは設定したときだけ');
  assert.ok(html.includes('<title>サンプル商店｜直販ストア</title>'));
  assert.ok(html.includes('© サンプル商店'));
  assert.ok(!html.includes('class="back"'), '本サイトへのリンクは設定したときだけ');
});

test('storefront 設定で、ロゴ・見出し・本サイトへのリンク・表紙・著作権表示を変えられる', () => {
  const html = render({
    storefront: {
      shopName: '山の道具店',
      logoText: '山',
      logoSub: 'YAMA',
      logoImage: 'https://store.test/logo.svg',
      homeUrl: 'https://yama.example.com/',
      homeLabel: '山の道具店トップ',
      headline: '手になじむ道具を。',
      lead: ['一行目', '二行目'],
      coverLabel: 'yama',
      heroImage: 'https://store.test/hero.webp',
      heroAlt: '山の稜線の写真',
      copyright: '© 2026 山の道具店',
      webFonts: true,
    },
  });
  for (const s of [
    '<title>山の道具店｜直販ストア</title>',
    '>山</span>',
    '>YAMA</span>',
    'src="https://store.test/logo.svg"',
    'href="https://yama.example.com/"',
    '山の道具店トップ →',
    '手になじむ道具を。',
    '一行目<br>二行目',
    'class="pcover-brand">yama<',
    'alt="山の稜線の写真"',
    '© 2026 山の道具店',
    'fonts.googleapis.com',
  ]) {
    assert.ok(html.includes(s), s);
  }
});

test('適格請求書への対応は、登録番号のある店だけが名乗る', () => {
  const unregistered = render();
  assert.ok(!unregistered.includes('適格請求書の発行に対応'));
  assert.ok(unregistered.includes('適格請求書ではありません'));

  const registered = render({
    legal: { ...CONFIG.legal, seller: { disclosureMode: 'on_request', invoice: { qualified: true, registrationNumber: 'T1234567890123' } } },
  });
  assert.ok(registered.includes('適格請求書の発行に対応しています'));
  assert.ok(!registered.includes('適格請求書ではありません'));
});

test('買い切りと定期課金で、価格の説明とボタンを分ける', () => {
  const html = render();
  const once = card(html, 'kit');
  assert.ok(once.includes('買い切り・税込'));
  assert.ok(once.includes("addToCart('kit',this)") && once.includes("buy('kit',this)"));

  const sub = card(html, 'support');
  assert.ok(!sub.includes('買い切り'));
  assert.ok(sub.includes('定期課金・税込'));
  assert.ok(!sub.includes('addToCart('), '定期課金はカートに入れられない');
  assert.ok(sub.includes("buy('support',this)"));

  const monthly = render({ products: { support: { ...CONFIG.products.support, priceNote: '月額・税込' } } });
  assert.ok(card(monthly, 'support').includes('月額・税込'));
});

test('カートに入れられる商品が無い店では、カートの欄を出さない', () => {
  assert.ok(render().includes('id="cart"'));
  assert.ok(!render({ products: { support: CONFIG.products.support } }).includes('id="cart"'));
});

test('設定値は HTML とスクリプトの両方で無害化される', () => {
  const evil = '</script><img src=x onerror=alert(1)>"\'&';
  const html = render({
    brandName: evil,
    products: { kit: { name: evil, tagline: evil, bullets: [evil], amountJpy: 1500 } },
    storefront: { logoText: evil, homeUrl: evil, homeLabel: evil, headline: evil, lead: evil, coverLabel: evil, heroImage: evil, heroAlt: evil, copyright: evil },
  });
  assert.ok(!html.includes('<img src=x'));
  assert.equal(html.match(/<\/script>/g).length, 1, 'スクリプトの終わりは本物の 1 か所だけ');
});

// ページのスクリプトを実際に動かし、どんな注文が送られるかを確かめる
async function runScript(html, savedCart, action) {
  const sent = [];
  const storage = new Map(savedCart ? [['misho_cart', JSON.stringify(savedCart)]] : []);
  const context = vm.createContext({
    document: { getElementById: () => null, addEventListener: () => {} },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    location: {},
    alert: () => {},
    fetch: async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return { json: async () => ({ url: 'https://checkout.stripe.com/c/x' }) };
    },
  });
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)[1], context);
  await vm.runInContext(action, context);
  return { sent, href: context.location.href };
}

test('「今すぐ購入」：買い切りはカート形式、定期課金は単独の注文として送る', async () => {
  const html = render({}, '/store');
  const once = await runScript(html, null, "buy('kit')");
  assert.deepEqual(once.sent, [{ url: '/store/api/checkout', body: { productIds: ['kit'] } }]);
  assert.equal(once.href, 'https://checkout.stripe.com/c/x');

  const sub = await runScript(html, null, "buy('support')");
  assert.deepEqual(sub.sent[0].body, { productId: 'support' });
});

test('「まとめて購入」：保存済みカートに、売っていない商品や定期課金が残っていても送らない', async () => {
  const { sent } = await runScript(render(), ['kit', 'support', 'discontinued', 'constructor'], 'checkoutCart()');
  assert.deepEqual(sent[0].body, { productIds: ['kit'] });
});
