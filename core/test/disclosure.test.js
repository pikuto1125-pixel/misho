// 特商法表記のページの検査。
// 同じ内容を、実際のサイトで使われている書き方（表・定義リスト・見出し・「項目名：内容」など）に組み替えて、
// どの書き方でも同じ結果になることと、1 項目でも欠けたら必ず見つかることを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkDisclosure, DISCLOSURE_ITEMS, itemsOf } from '../legal/disclosure.js';
import { labelKey } from '../legal/pagetext.js';
import { generateLegalDocs } from '../legal/templates.js';

const FULL = {
  NAME: ['販売業者', '山田花子'],
  RESPONSIBLE_PERSON: ['運営統括責任者', '山田花子'],
  ADDRESS: ['所在地', '〒100-0001 東京都千代田区架空町1-1'],
  PHONE: ['電話番号', '03-9999-0001（平日10時〜17時）'],
  EMAIL: ['メールアドレス', 'shop@hanako.example'],
  PRICE: ['販売価格', '各商品のページに税込で表示しています'],
  EXTRA_FEES: ['商品代金以外の必要料金', 'なし（通信料はお客様のご負担です）'],
  PAYMENT_METHOD: ['お支払い方法', 'クレジットカード'],
  PAYMENT_TIMING: ['お支払い時期', 'ご注文のときに決済されます'],
  DELIVERY: ['商品の引渡時期', '決済が完了したら、すぐにダウンロードできます'],
  RETURNS: ['返品・キャンセルについて', 'お客様のご都合による返品はお受けできません。ファイルが壊れていた場合は、7日以内にご連絡いただければ送り直します。'],
  ENVIRONMENT: ['動作環境', 'PDF を表示できる端末'],
};
const TITLE = '特定商取引法に基づく表記';
const page = (body) => `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>${TITLE}</title><style>td::before{content:"電話番号"}</style></head><body>
<nav><a href="/price">料金</a><a href="/tokusho">特定商取引法に基づく表記</a></nav><h1>${TITLE}</h1>${body}<footer>© 2026 花子の店</footer></body></html>`;
const each = (rows, f) => rows.map(([k, v]) => f(k, v)).join('\n');

const LAYOUTS = {
  '表（th と td）': (rows) => page(`<table>${each(rows, (k, v) => `<tr><th>${k}</th><td>${v}</td></tr>`)}</table>`),
  '表（td だけ）': (rows) => page(`<table><tbody>${each(rows, (k, v) => `<tr><td>${k}：</td><td>${v}</td></tr>`)}</tbody></table>`),
  '表（終了タグの省略）': (rows) => page(`<table>${each(rows, (k, v) => `<tr><th>${k}<td>${v}`)}</table>`),
  'レイアウト用の表の中の表': (rows) => page(`<table><tr><td><table>${each(rows, (k, v) => `<tr><th><b>${k}</b></th><td><p>${v}</p></td></tr>`)}</table></td></tr></table>`),
  '定義リスト': (rows) => page(`<dl>${each(rows, (k, v) => `<dt>${k}</dt><dd>${v}</dd>`)}</dl>`),
  '定義リスト（div で包む）': (rows) => page(`<dl>${each(rows, (k, v) => `<div class="row"><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`),
  '見出しと段落': (rows) => page(each(rows, (k, v) => `<h3>${k}</h3><p>${v}</p>`)),
  '太字と改行': (rows) => page(each(rows, (k, v) => `<p><strong>${k}</strong><br>${v}</p>`)),
  '「項目名：内容」の行': (rows) => page(`<p>${each(rows, (k, v) => `${k}：${v}<br>`)}</p>`),
  '【項目名】のあとに内容': (rows) => page(`<div>${each(rows, (k, v) => `【${k}】<br>${v}<br><br>`)}</div>`),
  'div を並べた表': (rows) => page(each(rows, (k, v) => `<div class="row"><div class="label">${k}</div><div class="value">${v}</div></div>`)),
  'span を並べた行': (rows) => page(`<ul>${each(rows, (k, v) => `<li><span>${k}</span><span>${v}</span></li>`)}</ul>`),
  '英語の併記': (rows) => page(`<table>${each(rows, (k, v) => `<tr><th>${k}<br><small>Seller</small></th><td>${v}</td></tr>`)}</table>`),
  'コピーした表（タブ区切り）': (rows) => `${TITLE}\n${each(rows, (k, v) => `${k}\t${v}`)}`,
  'コピーした文章（1 行ずつ）': (rows) => `${TITLE}\n\n${each(rows, (k, v) => `${k}\n${v}\n`)}`,
  'コピーした文章（番号と記号つき）': (rows) => `■ ${TITLE}\r\n${rows.map(([k, v], i) => `${i + 1}. ${k}：${v}`).join('\r\n')}`,
  'Markdown': (rows) => `# ${TITLE}\n\n${each(rows, (k, v) => `## ${k}\n\n${v}\n`)}`,
};
const rowsOf = (change = {}) => Object.entries({ ...FULL, ...change }).map(([, row]) => row).filter(Boolean);
const statuses = (input) => Object.fromEntries(checkDisclosure(input).items.map((i) => [i.id, i.status]));
const itemIn = (input, id) => checkDisclosure(input).items.find((i) => i.id === id);
const table = LAYOUTS['表（th と td）'];
const withRow = (id, value, label = FULL[id]?.[0]) => itemIn(table(rowsOf({ [id]: value === null ? null : [label, value] })), id);

const COMPLETE = {
  TITLE: 'ok', ...Object.fromEntries(Object.keys(FULL).map((id) => [id, 'ok'])), ORDER_PERIOD: 'na', QUANTITY: 'na', SUBSCRIPTION: 'na',
};
// 個人の運営統括責任者（法律上は不要）と動作環境（ソフトを売るときだけ必要）は、無くても「見つからない」とは断定しない
const whenAbsent = (id) => (['RESPONSIBLE_PERSON', 'ENVIRONMENT'].includes(id) ? 'review' : 'missing');

for (const [layout, render] of Object.entries(LAYOUTS)) {
  test(`${layout}: すべて書いてあれば、指摘は 0 件`, () => {
    assert.deepEqual(statuses(render(rowsOf())), COMPLETE);
    assert.equal(checkDisclosure(render(rowsOf())).ok, true);
  });

  test(`${layout}: 1 項目を消すと、その項目だけが見つかる`, () => {
    for (const id of Object.keys(FULL)) assert.deepEqual(statuses(render(rowsOf({ [id]: null }))), { ...COMPLETE, [id]: whenAbsent(id) }, id);
  });
}

test('項目名だけで内容が空なら、書いてあるとはみなさない', () => {
  for (const [layout, render] of Object.entries(LAYOUTS)) {
    for (const [id, [label]] of Object.entries(FULL)) assert.equal(itemIn(render(rowsOf({ [id]: [label, ''] })), id).status, whenAbsent(id), `${layout} / ${id}`);
  }
  assert.match(withRow('ADDRESS', ' ').note, /内容が空/);
  assert.match(withRow('ADDRESS', '読み込み中...').note, /内容が空/);
  // 最後の項目が空のとき、そのあとのフッターを内容とみなさない
  assert.match(itemIn(page('<h3>販売価格</h3>').replace('© 2026 花子の店', '税込で表示しています'), 'PRICE').note, /内容が空/);
  assert.match(itemIn(`${TITLE}\n販売価格\n© 2026 税込の店`, 'PRICE').note, /内容が空/);
});

test('実際のサイトで使われている項目名の揺れを読み取る', () => {
  const names = {
    name: ['販売業者', '販売事業者名', '販売業者の正式名称', '事業者の名称（販売業者）', '販売者', '運営会社', '会社名', '1. 事業者名', '◆販売業者'],
    person: ['運営統括責任者', '運営責任者名', '代表責任者', '代表取締役', '代表者氏名', '店舗責任者'],
    address: ['所在地', '住　所', '販売業者所在地', '本店所在地', '事業所の所在地'],
    phone: ['電話番号', 'TEL', '℡', '電話番号（お問い合わせ窓口）', 'お客様相談窓口電話番号'],
    email: ['メールアドレス', 'E-mail', 'お問い合わせ先メールアドレス', '公開メールアドレス'],
    price: ['販売価格', '商品の販売価格', '役務の対価', '販売価格（税込）', '料金プラン', '月額料金'],
    extraFee: ['商品代金以外の必要料金', '商品代金以外に必要な費用', '販売価格以外でお客様に発生する金銭', '追加手数料等の追加料金', '送料', '商品以外の必要代金'],
    payMethod: ['お支払い方法', '受け付け可能な決済手段', '代金の支払方法', '決済方法', '支払方法・時期', 'お支払いについて'],
    payTiming: ['お支払い時期', '決済期間', '代金の支払時期', '支払期限', '支払方法・時期', 'お支払い方法と時期'],
    delivery: ['商品の引渡時期', '引き渡し時期', 'お届け時期', '役務の提供時期', 'サービス提供開始時期', '発送時期', 'サービスを使い始められる時期'],
    returns: ['返品・キャンセルについて', '交換および返品（返金ポリシー）', '返品特約', '不良品', '申込みの撤回・契約の解除', '解約について'],
    environment: ['動作環境', 'ソフトウェアの動作環境', '推奨ブラウザ', '対応OS'],
    deadline: ['お申込みの有効期限', '申込み期間の制限', '販売期間'],
    quantity: ['販売数量', '販売数量の制限', '特別な販売条件'],
  };
  for (const [id, labels] of Object.entries(names)) for (const label of labels) assert.ok(itemsOf(label).includes(id), `${label} → ${id}`);
});

test('似ているが別の項目名を取り違えない', () => {
  assert.deepEqual(itemsOf('商品代金以外の必要料金'), ['extraFee']);
  assert.deepEqual(itemsOf('支払方法'), ['payMethod']);
  assert.deepEqual(itemsOf('支払方法・時期'), ['payMethod', 'payTiming']);
  assert.deepEqual(itemsOf('返品送料'), ['returns']);
  assert.deepEqual(itemsOf('返送先住所'), []);
  assert.deepEqual(itemsOf('代表電話番号'), ['phone']);
  for (const label of ['最終更新日', '営業時間', '個人情報保護管理者', '事業者情報', '適格請求書発行事業者登録番号', 'プライバシーポリシー', '特定商取引法に基づく表記']) assert.deepEqual(itemsOf(label), [], label);
  // 記号の手がかりが無い行では、項目名の言葉だけでできているものに限る
  for (const sentence of ['返品はお受けできません', '銀行振込の手数料はお客様のご負担です', 'お支払い方法は下記のとおりです']) assert.deepEqual(itemsOf(sentence, true), [], sentence);
  assert.equal(labelKey(' ■ （１）お 支払い方法 ： '), 'お支払い方法');
});

test('氏名・住所・電話番号は「請求があれば遅滞なく開示」で省略できる。「遅滞なく」が無ければ確認を促す', () => {
  for (const id of ['NAME', 'ADDRESS', 'PHONE']) {
    for (const s of ['ご請求があれば遅滞なく開示します', '請求があった場合、メールで遅滞なくお知らせします', '個人のため、開示の請求を受けたら遅滞なく提供いたします']) assert.equal(withRow(id, s).status, 'ok', s);
    for (const s of ['請求があれば開示します', 'ご請求いただければ速やかに開示いたします', '非公開']) assert.equal(withRow(id, s).status, 'review', `${id} ${s}`);
    assert.match(withRow(id, '請求があれば開示します').note, /遅滞なく/);
  }
  // 項目を置かず、注記でまとめて書いてある場合
  const note = (text) => statuses(page(`<table>${each(rowsOf({ ADDRESS: null, PHONE: null }), (k, v) => `<tr><th>${k}</th><td>${v}</td></tr>`)}</table><p>※${text}</p>`));
  assert.equal(note('住所と電話番号は、請求があれば遅滞なく開示します。').ADDRESS, 'ok');
  assert.equal(note('住所と電話番号は、請求があれば遅滞なく開示します。').PHONE, 'ok');
  assert.equal(note('住所は、請求があれば遅滞なく開示します。').PHONE, 'missing');
});

test('省略できない項目に「請求があれば開示」と書いてあったら、確認を促す', () => {
  assert.equal(withRow('EMAIL', '請求があれば遅滞なく開示します').status, 'review');
  assert.match(withRow('EMAIL', '請求があれば遅滞なく開示します').note, /省略できません/);
  assert.equal(withRow('RESPONSIBLE_PERSON', '請求があれば遅滞なく開示します').status, 'review');
});

test('記入例のまま残っている内容は、書いてあるとはみなさない', () => {
  const samples = {
    NAME: ['株式会社〇〇', '○○ ○○', '[事業者名を記載]', '【氏名】', '{{ operator_name }}', '（ここに氏名を入力）'],
    ADDRESS: ['〒000-0000 〇〇県〇〇市〇〇1-2-3', '【要記入：所在地】', '準備中', '[住所]'],
    PHONE: ['XX-XXXX-XXXX', '000-0000-0000', '〇〇-〇〇〇〇-〇〇〇〇', '03-1234-5678', '[電話番号]'],
    EMAIL: ['info@example.com', 'xxx@xxx.jp', '【メールアドレス】'],
    RESPONSIBLE_PERSON: ['〇〇 〇〇', '[代表者名]'],
  };
  for (const [id, values] of Object.entries(samples)) {
    for (const v of values) assert.deepEqual([withRow(id, v).status, /記入例/.test(withRow(id, v).note)], ['missing', true], `${id} ${v}`);
  }
  // かっこで囲んだだけの本物の名前は、記入例とはみなさない
  assert.equal(withRow('NAME', '【株式会社花子商店】').status, 'ok');
});

test('販売業者: 屋号だけでは足りない。屋号と代表者の氏名があれば足りる', () => {
  const rows = (change) => itemIn(table(rowsOf({ NAME: ['屋号', '花子の店'], ...change })), 'NAME').status;
  assert.equal(rows({ RESPONSIBLE_PERSON: null }), 'review');
  assert.equal(rows({}), 'review'); // 責任者が事業者本人とは限らない
  assert.equal(rows({ RESPONSIBLE_PERSON: ['代表者', '山田花子'] }), 'ok');
});

test('運営統括責任者: 法人に無ければ「見つからない」、個人なら確認を促す', () => {
  const without = (name) => itemIn(table(rowsOf({ RESPONSIBLE_PERSON: null, NAME: ['販売業者', name] })), 'RESPONSIBLE_PERSON').status;
  assert.equal(without('株式会社花子商店'), 'missing');
  assert.equal(without('山田花子'), 'review');
  assert.match(withRow('RESPONSIBLE_PERSON', '').note, /内容が空/);
  assert.equal(without('株式会社花子商店 代表取締役 山田花子'), 'ok');
});

test('所在地: 番地まで無ければ確認を促す。郵便番号の数字は番地とは数えない', () => {
  for (const s of ['東京都千代田区', '〒100-0001 東京都千代田区架空町', '神奈川県川崎市 TEL 044-999-0001', '請求があれば 7 日以内に開示します']) assert.equal(withRow('ADDRESS', s).status, 'review', s);
  assert.equal(itemIn(table(rowsOf({ ADDRESS: null, NAME: ['販売業者', '株式会社花子商店 東京都千代田区架空町1-1'] })), 'ADDRESS').status, 'ok');
  assert.equal(itemIn(table(rowsOf({ ADDRESS: null, EXTRA_FEES: ['送料', '東京都千代田区架空町1-1 の倉庫から発送します'] })), 'ADDRESS').status, 'review');
  for (const s of ['東京都千代田区架空町1−1', '京都市中京区架空町三丁目', '1-1, Kakucho, Chiyoda-ku, Tokyo 100-0001']) assert.equal(withRow('ADDRESS', s).status, 'ok', s);
});

test('電話番号: 記号や全角の違いを読み取り、FAX だけなら見つからないとする', () => {
  for (const s of ['０３－９９９９－０００１', '(03) 9999-0001', '03ー9999ー0001', '0399990001', '+81 3-9999-0001', '050-9999-0001', '0120-999-001', '+82-10-9999-0001']) assert.equal(withRow('PHONE', s).status, 'ok', s);
  assert.equal(withRow('PHONE', 'FAX: 03-9999-0001', 'FAX').status, 'missing');
  for (const s of ['お問い合わせはフォームからお願いします', '03-9999-00']) assert.equal(withRow('PHONE', s).status, 'review', s);
  assert.equal(withRow('PHONE', '2026-12-23 に更新', '最終更新日').status, 'missing');
});

test('メールアドレス: 迷惑メール対策の書き方も読み取る', () => {
  const cf = (s) => `7f${[...s].map((c) => (c.charCodeAt(0) ^ 0x7f).toString(16).padStart(2, '0')).join('')}`;
  for (const s of [
    'shop＠hanako.example', 'shop[at]hanako.example', 'shop★hanako.example（★を@に変えてください）', '<a href="mailto:shop@hanako.example?subject=x">メールで問い合わせる</a>',
    `<a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="${cf('shop@hanako.example')}">[email&#160;protected]</a>`, `<a href="/cdn-cgi/l/email-protection#${cf('shop@hanako.example')}">メール</a>`,
  ]) assert.equal(withRow('EMAIL', s).status, 'ok', s);
  assert.equal(withRow('EMAIL', '<a href="/contact">お問い合わせフォーム</a>', 'お問い合わせ').status, 'review');
});

test('販売価格: 税込かどうかと、別ページを見る形かどうかを見分ける', () => {
  for (const s of ['1,500円（税込）', '¥1,500（消費税を含みます）', '無料', '支払総額 1,500円']) assert.equal(withRow('PRICE', s).status, 'ok', s);
  for (const [s, note] of [['1,500円', /税込かどうか/], ['1,500円（税抜）', /税抜き/], ['各商品のページに記載', /別のページ/]]) {
    assert.equal(withRow('PRICE', s).status, 'review', s);
    assert.match(withRow('PRICE', s).note, note);
  }
  assert.equal(withRow('PRICE', '1,500円', '価格のご案内です。').status, 'review'); // 項目名が無くても金額はある
});

test('支払時期と引渡時期: 方法だけで、時期が読み取れなければ確認を促す', () => {
  const pay = (label, value) => itemIn(table(rowsOf({ PAYMENT_METHOD: null, PAYMENT_TIMING: [label, value] })), 'PAYMENT_TIMING').status;
  assert.equal(pay('支払方法・時期', 'クレジットカード（ご注文時）'), 'ok');
  assert.equal(pay('支払方法・時期', 'クレジットカード'), 'review');
  assert.equal(pay('支払方法', 'クレジットカード（ご注文時に決済）'), 'ok');
  for (const s of ['銀行振込（前払い）', 'クレジットカード（ご注文時）', '代金引換（商品お届け時）']) assert.equal(pay('支払方法', s), 'ok', s);
  assert.equal(pay('支払方法', 'クレジットカード'), 'missing');
  // 「いつ案内するか」や「手続きの画面」の話は、支払いの時期ではない
  for (const s of ['銀行振込（お申し込み後に振込先をご案内します）', '実際に利用できる支払方法は、購入画面に表示します']) assert.equal(pay('支払方法', s), 'missing', s);
  assert.equal(withRow('DELIVERY', 'ダウンロード', '商品の引渡方法').status, 'review');
  assert.equal(withRow('DELIVERY', '決済完了後すぐにメールで届きます', '商品の引渡方法').status, 'ok');
});

test('販売価格: 同じページの料金表を指していれば、そちらの税込の表示を見る', () => {
  const page = (list) => table(rowsOf({ PRICE: ['販売価格', '料金表に記載のとおり'] })) + `<section><h2>プランと料金表</h2><p>${list}</p></section>`;
  assert.equal(itemIn(page('ライト 500円（税込）'), 'PRICE').status, 'ok');
  assert.match(itemIn(page('ライト 500円'), 'PRICE').note, /税込かどうか/);
});

test('販売価格以外の料金: 価格の欄に書いてあれば読み取り、金額が無ければ確認を促す', () => {
  const fees = (price) => itemIn(table(rowsOf({ PRICE: ['販売価格', price], EXTRA_FEES: null })), 'EXTRA_FEES');
  for (const price of ['3,000円（税込・送料無料）', '税込みです。<br>送料は全国一律 500円です。', '税込みです。配送料はかかりません。', '3,000円（税込・送料込）']) assert.equal(fees(price).status, 'ok', price);
  for (const price of ['消費税込み。別途、配送料がかかります。', '税込みです。送料は商品のページをご確認ください。', '3,000円（税込）送料は別です', '送料別、消費税込み']) assert.match(fees(price).note, /いくらかかるのか/, price);
  assert.equal(fees('3,000円（税込）').status, 'missing');
});

test('返品: 不備がある場合と、お客様の都合の場合の両方が書いてあるかを見る', () => {
  const ok = [
    'データが壊れている場合を除き、返品はお受けできません。', '不良品は交換します。それ以外の返品はお受けできません。', '商品の性質上、返品・返金は不可。二重に決済された場合は返金します。',
    '提供開始後の返金はできません。ただし、当方の責によりサービスを提供できなかった場合は返金します。',
    '返金は行いません。ただし、販売業者の責めに帰すべき事由で利用できなかった場合は、この限りではありません。', '原則として返金はしません。納品後 1 か月は保証期間とし、修正には無料で対応します。',
  ];
  for (const s of ok) assert.equal(withRow('RETURNS', s).status, 'ok', s);
  assert.match(withRow('RETURNS', 'デジタル商品の性質上、購入後の返品はお受けできません。').note, /不備があった場合/);
  assert.match(withRow('RETURNS', '不良品の場合は、当店の負担で交換します。').note, /お客様の都合/);
  assert.match(withRow('RETURNS', 'お問い合わせください').note, /受けるかどうか/);
  // 「イメージと異なる」は、商品の不備ではない
  assert.match(withRow('RETURNS', 'イメージと異なる場合の返品はお受けできません。').note, /不備があった場合/);
  // 場合ごとに項目を分けてある書き方
  const split = page(`<h2>返品について</h2><h3>不良品の場合</h3><p>交換します。</p><h3>お客様都合の場合</h3><p>お受けできません。</p>`);
  assert.equal(itemIn(split, 'RETURNS').status, 'ok');
});

test('動作環境: ソフトやデジタル商品を売っているようなら確認を促し、そうでなければ対象外とする', () => {
  const goods = { DELIVERY: ['商品の引渡時期', 'ご注文から 3 日以内に発送します'], ENVIRONMENT: null };
  assert.equal(itemIn(table(rowsOf(goods)), 'ENVIRONMENT').status, 'na');
  assert.equal(itemIn(table(rowsOf({ ENVIRONMENT: null })), 'ENVIRONMENT').status, 'review');
});

test('定期契約: 月額や自動更新があるのに、解約の記載が無ければ確認を促す', () => {
  const sub = (price, returns) => itemIn(table(rowsOf({ PRICE: ['販売価格', price], RETURNS: ['返品', returns] })), 'SUBSCRIPTION').status;
  assert.equal(sub('月額 500円（税込）', '返金はできません'), 'review');
  assert.equal(sub('月額 500円（税込）', 'いつでも解約できます'), 'ok');
  assert.equal(sub('月額 500円（税込）', '次回更新日の前日までキャンセルできます'), 'ok');
  assert.equal(sub('500円（税込）。自動更新はありません', '返金はできません'), 'na');
});

test('コンビニ決済: 固定電話か 050 の番号が無ければ確認を促す。使っていなければ項目を出さない', () => {
  const konbini = (phone) => itemIn(table(rowsOf({ PAYMENT_METHOD: ['お支払い方法', 'クレジットカード、コンビニ決済'], PHONE: ['電話番号', phone] })), 'KONBINI')?.status;
  assert.equal(konbini('03-9999-0001'), 'ok');
  assert.equal(konbini('090-9999-0001'), 'review');
  assert.equal(konbini('請求があれば遅滞なく開示します'), 'review');
  assert.equal(itemIn(table(rowsOf()), 'KONBINI'), undefined);
});

test('見出し: 「特定商取引法に基づく表記」などが無ければ確認を促す', () => {
  const titled = (t) => itemIn(table(rowsOf()).replaceAll(TITLE, t), 'TITLE').status;
  for (const t of ['特定商取引法に基づく表示', '特定商取引に関する法律に基づく表記', '通信販売に関する表示事項']) assert.equal(titled(t), 'ok', t);
  assert.equal(titled('ご利用ガイド'), 'review');
});

test('内容の中の「○○：」や、案内メニューの言葉を、項目名と取り違えない', () => {
  // かっこの中の「：」では分けない
  const [name, person] = ['NAME', 'RESPONSIBLE_PERSON'].map((id) => itemIn(table(rowsOf({ NAME: ['販売業者', '花子の店（代表者：山田 花子）'], RESPONSIBLE_PERSON: null })), id));
  assert.deepEqual([name.value, person.status, person.value], ['花子の店（代表者：山田 花子）', 'ok', '山田 花子']);
  assert.equal(withRow('NAME', 'オンラインショップ花子：山田花子').value, 'オンラインショップ花子：山田花子');
  assert.equal(withRow('NAME', '花子の店（代表者※）').status, 'ok');
  for (const v of ['花子の店（代表者※）', '花子の店 代表電話 03-9999-0001', '花子の店。代表者の氏名は、お問い合わせください']) assert.notEqual(itemIn(table(rowsOf({ NAME: ['販売業者', v], RESPONSIBLE_PERSON: null })), 'RESPONSIBLE_PERSON').status, 'ok', v);
  const cell = table(rowsOf({ PAYMENT_TIMING: ['お支払い時期', 'クレジットカード：ご注文時<br>銀行振込：ご注文から 7 日以内'], NAME: ['販売業者', '山田花子（屋号：花子の店）'] }));
  assert.deepEqual(statuses(cell), COMPLETE);
  const text = `${TITLE}\n販売業者\n山田花子（屋号：花子の店）\nお支払い時期\n月額プラン：毎月 1 日\n年額プラン：お申込み時`;
  assert.equal(itemIn(text, 'NAME').status, 'ok');
  assert.equal(itemIn(text, 'PAYMENT_TIMING').status, 'ok');
  assert.notEqual(itemIn(page('<div><a href="/price">販売価格</a></div><div>1,500円（税込）</div>'), 'PRICE').status, 'ok');
  const menu = page('<nav><ul><li>販売価格</li><li>1,500円（税込）</li></ul></nav><a href="/r">返品について</a><button>お支払い方法</button>');
  for (const id of ['PRICE', 'PAYMENT_METHOD']) assert.notEqual(itemIn(menu, id).status, 'ok', id);
});

test('小見出しに分けて書いた内容と、項目名が横に並ぶ表を読み取る', () => {
  const plans = page('<h2>販売価格</h2><h3>ライト</h3><p>500円（税込）</p><h3>プロ</h3><p>1,500円（税込）</p><h2>動作環境</h2><p>最新のブラウザ</p>');
  assert.equal(itemIn(plans, 'PRICE').status, 'ok');
  assert.equal(itemIn(plans, 'ENVIRONMENT').status, 'ok');
  // 同じ段の見出しは別の項目なので、空の項目の内容にはしない
  assert.match(itemIn(page('<h2>販売価格</h2><h2>ごあいさつ</h2><p>500円（税込）</p>'), 'PRICE').note, /内容が空/);
  const matrix = page('<table><tr><th>商品</th><th>販売価格</th><th>支払時期</th><th>引渡時期</th></tr><tr><td>教材A</td><td>500円（税込）</td><td>注文時</td><td>決済後すぐ</td></tr></table>');
  for (const id of ['PRICE', 'PAYMENT_TIMING', 'DELIVERY']) assert.equal(itemIn(matrix, id).status, 'ok', id);
});

test('閉じ忘れや余分なタグがあっても、表の対応がずれない', () => {
  const sloppy = page('<div><table><tr><th>販売業者</div></th><td>山田花子</td><tr><th>電話番号<td>03-9999-0001</b></div></td></tr></table></div><p>動作環境：最新のブラウザ</p>');
  for (const id of ['NAME', 'PHONE', 'ENVIRONMENT']) assert.equal(itemIn(sloppy, id).status, 'ok', id);
});

test('コピーした表では、項目名にほかの言葉が混ざっていても読み取る', () => {
  assert.equal(itemIn(`${TITLE}\nPro 版の販売価格\t1,500円（税込）`, 'PRICE').status, 'ok');
  // セルの中で改行していると、続きは次の行になる
  const address = itemIn(`${TITLE}\n所在地\t〒100-0001\n東京都千代田区架空町1-1\n電話番号\t03-9999-0001`, 'ADDRESS');
  assert.deepEqual([address.status, address.value], ['ok', '〒100-0001 東京都千代田区架空町1-1']);
});

test('コピーした文章に「<span>」のような字が混ざっていても、文章として読む', () => {
  const text = LAYOUTS['コピーした文章（1 行ずつ）'](rowsOf());
  assert.deepEqual(statuses(`商品一覧<span>NEW</span>\n${text}`), COMPLETE);
  assert.equal(itemIn('<p>販売業者：山田花子</p>', 'NAME').status, 'ok');
});

test('記号で見出しにした短い行は、ほかの言葉が混ざっていても項目名とみなす', () => {
  for (const [open, close] of [['■', ''], ['【', '】'], ['◆ ', '']]) {
    const text = `${TITLE}\n${open}商品発送までの期間${close}\n3日以内に発送します\n${open}サイズ違いなどの返品${close}\nお客様のご都合による返品はお受けできません。不良品は交換します`;
    assert.deepEqual([itemIn(text, 'DELIVERY').value, itemIn(text, 'RETURNS').status], ['3日以内に発送します', 'ok'], open);
  }
  assert.notEqual(itemIn(`${TITLE}\n商品発送までの期間\n3日以内に発送します`, 'DELIVERY').value, '3日以内に発送します'); // 記号が無ければ、文と区別がつかない
});

test('Misho が作る特商法表記は、どの表示方式でも「見つからない」が 0 件', () => {
  const example = JSON.parse(readFileSync(new URL('../../worker/config.example.json', import.meta.url), 'utf8'));
  const base = { ...example.legal, brandName: '花子の店', siteUrl: 'https://hanako.example/store', contactEmail: 'shop@hanako.example' };
  const sellers = {
    full: { disclosureMode: 'full', legalName: '山田花子', address: '東京都千代田区架空町1-1', phone: '03-9999-0001', responsiblePerson: '山田花子' },
    on_request: { disclosureMode: 'on_request', responsiblePerson: '山田花子' },
    platform_substitute: { disclosureMode: 'platform_substitute', responsiblePerson: '山田花子' },
  };
  const platform = { operatorName: '架空オフィス株式会社', address: '東京都千代田区架空町2-2', phone: '03-9999-0002' };
  for (const [mode, seller] of Object.entries(sellers)) {
    for (const enableKonbini of [false, true]) {
      for (const subscription of [undefined, {}]) {
        const { tokusho } = generateLegalDocs({ ...base, seller, platform, enableKonbini, subscription });
        const flagged = checkDisclosure(tokusho).items.filter((i) => ['missing', 'review'].includes(i.status)).map((i) => i.id);
        assert.deepEqual(flagged, enableKonbini && mode === 'on_request' ? ['KONBINI'] : [], `${mode} konbini=${enableKonbini} sub=${Boolean(subscription)}`);
      }
    }
  }
});

test('結果には、すべての検査項目が決まった順で入る', () => {
  const ids = checkDisclosure('').items.map((i) => i.id);
  assert.deepEqual(ids, DISCLOSURE_ITEMS.map((i) => i.id).filter((id) => id !== 'KONBINI'));
  assert.equal(checkDisclosure('').ok, false);
  assert.equal(checkDisclosure('').recognized, 0);
  assert.equal(checkDisclosure(table(rowsOf())).recognized, 8);
});

test('読み取った内容は、ページに書いてあるとおりに返す', () => {
  assert.equal(withRow('PAYMENT_METHOD', 'クレジットカード（ＶＩＳＡ）<br>銀行振込').value, 'クレジットカード（ＶＩＳＡ）');
  assert.equal(withRow('PAYMENT_METHOD', '').value, '');
  // 欄の中でくり返した項目名は省く。料金の名前は、それ自体が内容なので残す
  assert.equal(withRow('PAYMENT_METHOD', '支払方法：<br>カード（ＶＩＳＡ）').value, 'カード（ＶＩＳＡ）');
  assert.equal(withRow('PAYMENT_METHOD', '支払方法：カード（ＶＩＳＡ）').value, 'カード（ＶＩＳＡ）');
  assert.equal(withRow('EXTRA_FEES', '配送料<br>代引手数料').value, '配送料');
  assert.equal(withRow('EXTRA_FEES', '送料：５００円').value, '送料：５００円');
  assert.equal(withRow('PAYMENT_TIMING', '前払い（ＶＩＳＡ）', 'お支払い方法・時期').value, '前払い（ＶＩＳＡ）');
  for (const i of checkDisclosure('').items) assert.ok(i.name && i.how && i.by.length, i.id);
});

test('壊れた HTML や、わざと重くした入力でも、止まらずに終わる', () => {
  const source = table(rowsOf());
  let seed = 1;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 300; i += 1) {
    const at = random(source.length);
    checkDisclosure(source.slice(0, at) + ['<', '>', '"', '</', '&#x110000;', '<td', '<!--', ''][random(8)] + source.slice(at + random(40)));
  }
  const heavy = ['<svg>', '<a href="x>', "<a title='x\" >", '<div>販売業者', '<p>a', '<table><tr><th>販売価格<td>', '<dl><dt>販売価格<dd>', '<canvas>', '<img>', '<div><h3>所在地</h3>', '<dl><dt>会社概要<dd><p>会社名<p>花子', '事業者の連絡先\n', '特定商取引法に基づく表記\n', '■商品発送までの期間\n', '代表者：', '送料無', '<', '<!--', 'a', '__a', '{{', '」', '販売業者：', '0', '+1-', '&#x'].map((s) => s.repeat(100_000));
  // どれも 1 秒前後で終わる。入力の長さの 2 乗で遅くなる書き方をすると、10 秒を超える
  for (const input of heavy) {
    for (const start of ['', '<p>']) { // 文章として読む場合と、HTML として読む場合
      const started = performance.now();
      checkDisclosure(start + input);
      const seconds = (performance.now() - started) / 1000;
      assert.ok(seconds < 8, `${start}${input.slice(0, 20)}… ${seconds.toFixed(1)} 秒`);
    }
  }
});
