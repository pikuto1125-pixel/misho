// 店のサービス（BASE・STORES・Shopify など）が出すページの検査。
// 実在の店のページと同じ組み立てを、架空の店の内容で書いている。貼り付けて調べる人の多くは、こうしたページを使っている。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDisclosure } from '../legal/disclosure.js';
import { disclosureReport } from '../legal/report.js';

const at = (result, id) => result.items.find((i) => i.id === id);
const flagged = (result) => result.items.filter((i) => ['missing', 'review'].includes(i.status)).map((i) => `${i.status === 'missing' ? '×' : '△'}${i.id}`);
const html = (title, body) => `<!DOCTYPE html><html lang="ja"><head><title>${title} | 花子の店</title></head><body><header><a href="/">花子の店</a></header><main>${body}</main><footer><ul><li><a href="/privacy">プライバシーポリシー</a></li></ul>© 花子の店</footer></body></html>`;

// ---- BASE：見出しと段落。電話番号は canvas に描かれていて、文字としては読めない ----

const CANVAS = '<p class="tel"><canvas width="248" height="32"></canvas><script>draw()</script></p>';
const VERIFIED = '<p class="tel"><canvas></canvas><span><img src="valid.png" alt=""><span>有効であることが確認された正しい電話番号です。</span></span></p>';
const HIDDEN = {
  address: '<p>〒106-9999</p><p>東京都港区架空町1-1 BASE株式会社</p><p>「BASE」を運営しているBASE株式会社の所在地を記載しております。</p>',
  phone: `${CANVAS}<p>「BASE」を運営しているBASE株式会社の連絡先を記載しております。<br>お問い合わせは、<a href="/inquiry">こちら</a>から。</p>`,
};
const baseRows = ({ company, address = '<p>〒1000001</p><p>東京都千代田区架空町1-1</p>', phone = CANVAS, price = '税込みで表示しています。<br>配送料は、商品のページをご確認ください。', returns = '商品に欠陥がある場合をのぞき、返品には応じません。' } = {}) => [
  ...(company ? [['会社名', `<p>${company}</p>`]] : []),
  ['事業者の名称', '<p>山田花子</p>'],
  ['事業者の所在地', address],
  ['事業者の連絡先', phone],
  ['営業時間・ショップ情報など', '<p>お問い合わせ対応時間：<br>定休日：不定休</p>'],
  ['販売価格', `<p>${price}</p>`],
  ['代金の支払方法・時期', '<p>支払方法：クレジットカード、コンビニ決済<br>支払時期：ご注文の確定時</p>'],
  ['商品のお届け時期', '<p>5日以内に発送します。</p>'],
  ['返品について', `<p>${returns}</p>`],
];
const basePage = (options) => html('特定商取引法に基づく表記', `<h2>特定商取引法に基づく表記</h2>${baseRows(options).map(([k, v]) => `<h3>${k}</h3>${v}`).join('')}`);
// 画面をコピーした文章。canvas の番号は消える
const baseText = (options) => `HOME\nCONTACT\n特定商取引法に基づく表記\n${baseRows(options).map(([k, v]) => `${k}\n${v.replace(/<script.*?<\/script>/g, '').replace(/<br>|<\/p>/g, '\n').replace(/<[^>]+>/g, '')}`).join('\n')}\nプライバシーポリシー\n特定商取引法に基づく表記\n© 花子の店\nPowered by`;

test('BASE: 書いてあるページに、「見つからない」と言わない', () => {
  for (const [form, render] of [['HTML', basePage], ['コピーした文章', baseText]]) {
    const r = checkDisclosure(render());
    assert.deepEqual([r.host, r.stripe, flagged(r)], ['BASE', false, ['△PHONE', '△EXTRA_FEES']], form);
    assert.match(at(r, 'PHONE').note, /画像.*目で確かめて/);
    assert.match(at(r, 'EXTRA_FEES').note, /いくらかかるのか/);
    // 住所に「BASE株式会社」とあっても、個人の店を法人とは数えない
    const hidden = checkDisclosure(render(HIDDEN));
    assert.deepEqual([at(hidden, 'PHONE').status, at(hidden, 'RESPONSIBLE_PERSON').status], ['ok', 'na'], form);
    assert.match(at(hidden, 'PHONE').note, /BASE 株式会社の連絡先/);
    assert.equal(at(checkDisclosure(render({ phone: VERIFIED })), 'PHONE').status, 'ok', form);
    const company = at(checkDisclosure(render({ company: '株式会社花子商店' })), 'RESPONSIBLE_PERSON');
    assert.deepEqual([company.status, company.value], ['ok', '山田花子'], form);
  }
});

test('BASE: Stripe の項目も調べるよう指定すると、返品の書き方も見る', () => {
  const r = checkDisclosure(basePage(), { stripe: true });
  assert.equal(at(r, 'RETURNS').status, 'ok');
  assert.deepEqual([at(r, 'EMAIL').status, at(r, 'EMAIL').value], ['review', '']); // 「お問い合わせ対応時間」の内容を、連絡先として見せない
});

test('BASE: 本当に足りないものは見つける', () => {
  for (const render of [basePage, baseText]) {
    assert.deepEqual(flagged(checkDisclosure(render({ returns: '' }))), ['△PHONE', '△EXTRA_FEES', '×RETURNS']);
    assert.deepEqual(flagged(checkDisclosure(render({ address: '<p>〒</p>', phone: VERIFIED, price: '税込みです。配送料は無料です。' }))), ['△ADDRESS']);
  }
  assert.deepEqual(flagged(checkDisclosure(basePage({ phone: '' }))), ['△PHONE', '△EXTRA_FEES']);
});

// ---- STORES：定義リスト。事業者の情報は、1 つの欄の中に並んでいる ----

const storesPage = (contact, form = 'html') => {
  const rows = [
    ['販売価格について', '税込みで表示しています。別途、配送料がかかる場合があります。'],
    ['代金(対価)の支払時期と方法', '・支払方法<br>クレジットカード、銀行振込<br>・支払時期<br>ご注文の確定時'],
    ['返品についての特約事項', '商品に欠陥がある場合を除き、返品には応じません。'],
    ['役務または商品の引き渡し時期', '7日以内に発送します。'],
  ];
  if (form === 'text') return `特定商取引法に基づく表示\n${rows.map(([k, v]) => `${k}\n${v.replaceAll('<br>', '\n')}`).join('\n')}\n事業者の名称および連絡先\n${contact.flat().join('\n')}\n特定商取引法に基づく表示\n利用規約\npowered by STORES`;
  const list = rows.map(([k, v]) => `<div><dl><dt>${k}</dt><dd><p>${v}</p></dd></dl></div>`).join('');
  return html('特定商取引法に基づく表示', `<h2>特定商取引法に基づく表示</h2>${list}<div><dl><dt>事業者の名称および連絡先</dt>${contact.map(([k, v]) => `<dd><p>${k}</p><p>${v}</p></dd>`).join('')}</dl></div>`);
};
const CONTACT = [['会社名', '花子商店合同会社'], ['代表者', '山田 花子'], ['所在地', '〒1000001 東京都 千代田区架空町1-1'], ['電話番号', '03-9999-0001（平日のみ）']];

test('STORES: 1 つの欄の中に並んだ会社名や電話番号を、別々の項目として読み取る', () => {
  for (const form of ['html', 'text']) {
    const r = checkDisclosure(storesPage(CONTACT, form));
    assert.deepEqual([r.host, flagged(r)], ['STORES', ['△EXTRA_FEES']], form);
    assert.deepEqual(['NAME', 'RESPONSIBLE_PERSON', 'ADDRESS', 'PHONE'].map((id) => at(r, id).value), CONTACT.map(([, v]) => v), form);
    assert.equal(at(r, 'PAYMENT_METHOD').value, 'クレジットカード、銀行振込', form);
    assert.equal(at(r, 'PAYMENT_TIMING').value, 'ご注文の確定時', form);
    // 個人の店は、代表者の氏名だけが書かれる
    const person = at(checkDisclosure(storesPage(CONTACT.slice(1), form)), 'NAME');
    assert.deepEqual([person.status, person.value], ['ok', '山田 花子'], form);
    for (const [k, [id]] of [[2, ['ADDRESS']], [3, ['PHONE']]]) assert.equal(at(checkDisclosure(storesPage(CONTACT.filter((_, n) => n !== k), form)), id).status, 'missing', `${form} ${id}`);
    assert.equal(at(checkDisclosure(storesPage(CONTACT.slice(2), form)), 'NAME').status, 'missing', form);
  }
});

// ---- Shopify など：同じページの上下に、似た言葉のある案内や広告が並ぶ ----

const shopPage = (rows, extra = '') => `<!DOCTYPE html><html lang="ja"><head><title>特定商取引法に基づく表記 – 花子の店</title></head><body>
<div class="top"><p>メール</p><p>Twitter Facebook</p><h3>お問い合わせ</h3><p>フォームは24時間受付</p><h3>お支払い方法</h3><p>VISA JCB</p><h3>送料</h3><p>期間限定で無料</p></div>
<div class="policy"><h1>特定商取引法に基づく表記</h1><table>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</table></div>${extra}
<section><h2>初回限定価格の定期コースでおトクに</h2><p>はじめての方は、お試し価格で始められます。</p></section>
<div class="cart"><p>小計 ¥0</p></div></body></html>`;
const SHOP = [
  ['販売業者', '株式会社花子商店'], ['運営責任者', '山田花子'], ['所在地', '東京都千代田区架空町1-1'], ['電話', '03-9999-0001'], ['メールアドレス', 'shop@hanako.example'],
  ['販売価格', '税込 3,000円'], ['送料', '全国一律 500円'], ['支払方法', 'クレジットカード'], ['支払時期', 'ご注文時'], ['引渡時期', '3日以内に発送'], ['返品', '不良品のみ、7日以内に交換します。お客様のご都合による返品はお受けできません。'],
];

test('ページの上下にある案内や広告を、項目の内容と取り違えない', () => {
  const r = checkDisclosure(shopPage(SHOP));
  assert.deepEqual(flagged(r), []);
  assert.deepEqual(['PHONE', 'EMAIL', 'PRICE', 'EXTRA_FEES', 'PAYMENT_METHOD'].map((id) => at(r, id).value), ['03-9999-0001', 'shop@hanako.example', '税込 3,000円', '送料: 全国一律 500円', 'クレジットカード']);
  const copied = `お支払い方法\nVISA JCB\n送料\n期間限定で無料\n特定商取引法に基づく表記\n${SHOP.map((row) => row.join('\n')).join('\n')}`;
  assert.deepEqual(['EXTRA_FEES', 'PAYMENT_METHOD'].map((id) => at(checkDisclosure(copied), id).value), ['送料: 全国一律 500円', 'クレジットカード']);
  // 価格の項目が無いとき、広告の「初回限定価格」を価格とみなさない。買い物かごの金額があるので、確認を促す
  const price = at(checkDisclosure(shopPage(SHOP.filter(([k]) => k !== '販売価格'))), 'PRICE');
  assert.deepEqual([price.status, price.value], ['review', '']);
  assert.match(price.note, /商品のページに、税込の価格/);
});

test('表の外に書いてある項目も、見落とさない', () => {
  const policy = '<section><h2>返品・返金の方針</h2><p>不良品は交換します。お客様のご都合による返品はお受けできません。</p></section>';
  assert.deepEqual(flagged(checkDisclosure(shopPage(SHOP.filter(([k]) => k !== '返品'), policy))), []);
  assert.deepEqual(flagged(checkDisclosure(shopPage(SHOP.filter(([k]) => k !== '返品')))), ['×RETURNS']);
});

test('番号やアドレスが画像のときは、「見つからない」ではなく、目で確かめるよう促す', () => {
  const swap = (label, value) => checkDisclosure(shopPage(SHOP.map(([k, v]) => [k, k === label ? value : v])));
  for (const drawn of ['<img src="tel.png">', '<canvas></canvas>', '<canvas width="200">']) assert.match(at(swap('電話', drawn), 'PHONE').note, /画像/, drawn);
  assert.match(at(swap('メールアドレス', '<img src="mail.png" alt="">'), 'EMAIL').note, /画像/);
  assert.match(at(swap('電話', ''), 'PHONE').note, /内容が空/);
});

test('長い文の中の番号とアドレスは、その部分だけを見せる', () => {
  const long = 'ご質問やご要望は、つぎの番号かアドレスまで、お名前とご注文の番号を添えて、平日の10時から17時のあいだにご連絡ください。電話 03-9999-0001、メール shop@hanako.example';
  const r = checkDisclosure(shopPage([...SHOP.filter(([k]) => !/電話|メール/.test(k)), ['お問い合わせ先', long]]));
  assert.deepEqual([at(r, 'PHONE').value, at(r, 'EMAIL').value], ['03-9999-0001', 'shop@hanako.example']);
});

// ---- Stripe を使っていない店 ----

test('Stripe を使っていないなら、Stripe だけが求める項目を外す', () => {
  const rows = SHOP.filter(([k]) => !/メール|責任者/.test(k)).map(([k, v]) => (k === '販売業者' ? [k, '山田花子'] : k === '返品' ? [k, '返品はお受けできません'] : k === '支払方法' ? [k, 'コンビニ決済'] : [k, v]));
  const page = shopPage(rows).replaceAll('特定商取引法に基づく表記', '店の案内').replace('03-9999-0001', '090-9999-0001');
  assert.deepEqual(flagged(checkDisclosure(page)), ['△TITLE', '△EMAIL', '△RESPONSIBLE_PERSON', '△RETURNS', '△KONBINI']);
  const off = checkDisclosure(page, { stripe: false });
  assert.deepEqual([off.stripe, flagged(off)], [false, []]);
  assert.ok(off.items.every((i) => i.by.length && !i.by.includes('stripe')));
  // 法人の責任者と、返品を受けるかどうかは、法律でも必要
  const company = checkDisclosure(shopPage(SHOP.filter(([k]) => !/責任者/.test(k)).map(([k, v]) => (k === '返品' ? [k, 'お気軽にご相談ください'] : [k, v]))), { stripe: false });
  assert.deepEqual(flagged(company), ['×RESPONSIBLE_PERSON', '△RETURNS']);
  // BASE の店でも、指定すれば Stripe の項目を調べる
  assert.ok(at(checkDisclosure(basePage(), { stripe: true }), 'EMAIL'));
});

test('報告に、Stripe の項目を外したことを書く', () => {
  assert.match(disclosureReport(checkDisclosure(basePage())), /BASE の店のページなので、Stripe だけが求める項目は調べていません/);
  assert.match(disclosureReport(checkDisclosure(shopPage(SHOP), { stripe: false })), /（Stripe だけが求める項目は調べていません）/);
  assert.doesNotMatch(disclosureReport(checkDisclosure(shopPage(SHOP))), /調べていません/);
  assert.doesNotMatch(disclosureReport(checkDisclosure(basePage())), /support\.stripe\.com/);
});
