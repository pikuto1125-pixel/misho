// 特商法表記のページの記載漏れを調べる。Misho で作っていないページにも使える。
//
// 検査項目の出典：
//   法   … 特定商取引法 第 11 条の表示事項（消費者庁 https://www.no-trouble.caa.go.jp/what/mailorder/）
//   Stripe … Stripe が特商法表記のページに求めている項目
//            （https://support.stripe.com/questions/how-to-create-and-display-a-commerce-disclosure-page）
//
// 見ているのは「書いてあるか」だけで、内容が事実か、条件が適法かは判断しない。機械で決めきれないものは
// 「見つからない」（missing）ではなく「確認が必要」（review）にする。
// 項目が欠けたら気づくことは、いろいろな書き方のページから 1 項目ずつ消すテスト（test/disclosure.test.js）で確かめている。

import { labelKey, readPage, unify } from './pagetext.js';

export const SOURCES = {
  law: { name: '特定商取引法', url: 'https://www.no-trouble.caa.go.jp/what/mailorder/' },
  stripe: { name: 'Stripe', url: 'https://support.stripe.com/questions/how-to-create-and-display-a-commerce-disclosure-page' },
  google: { name: 'Google アナリティクスの利用規約', url: 'https://marketingplatform.google.com/about/analytics/terms/jp/' },
};

// ---- 項目名の見分け ----

const CONTACT = (k) => /連絡先|問い?合わ?せ/.test(k) && !/時間|営業日|曜日/.test(k);
const LABELS = {
  name: (k) =>
    /販売業(?:者|社)|販売(?:事業)?(?:者|主|元|会社|店)|事業(?:者|主|所名)|(?:運営|提供|発売)(?:者|会社|元|主体?|組織|団体|事業者)|団体名|会社名|法人名|商号|社名|氏名|名称|^お?名前$/.test(k) &&
    (!/責任者|代表|担当/.test(k) || /販売業者|事業者|販売者|会社名|運営会社/.test(k)) &&
    (!/所在|住所|連絡先|電話|メール|番号|アドレス/.test(k) || /名/.test(k)) &&
    !/(?:情報|概要)$|登録番号|責任(?!者)/.test(k),
  shopName: (k) => /屋号|店舗名?|店名|ショップ名?|サイト名|サービス名|ブランド名?|サークル名|^事業名/.test(k),
  person: (k) => /責任者|運営(?:統括)?責任$|代表|店長|担当者|管理者/.test(k) && !/電話|TEL|番号|メール|住所|所在|個人情報|酒類|衛生|古物/i.test(k),
  address: (k) => /所在地|住所|所在$|本店|本社|事務所|事業所/.test(k) && !/返(?:品|送)先/.test(k),
  phone: (k) => /電話|TEL|phone/i.test(k) || CONTACT(k),
  email: (k) => /メール|mail/i.test(k) || CONTACT(k),
  price: (k) =>
    /(?:販売価格|商品の?(?:価格|代金|金額)|役務の対価)(?!.{0,4}(?:以外|の他|のほか|外))/.test(k) ||
    (/価格|価額|料金|代金|対価|値段|単価|受講料|利用料|会費|月額|^金額$/.test(k) && !/以外|の他|のほか|追加|手数料|送料|配送|負担|必要|その他|別途|支払|決済|引き?[渡換]|代引|返|キャンセル|解約|入金|付帯|時期|初回|限定|割引|お得|おトク|セール|キャンペーン/.test(k)),
  extraFee: (k) =>
    /(?:以外|の他|のほか|外|追加|その他|別途|付帯|付随|諸).*(?:料金|費用|代金|手数料|負担|金額|金銭|経費|必要)|送料|手数料|配送料|(?:必要|負担|発生).*(?:料金|費用|額|金銭)|通信(?:料|費)/.test(k) &&
    !/返(?:品|送|金)|キャンセル料/.test(k),
  payMethod: (k) => /(?:支払|決済|精算|入金).*(?:方法|手段|種類|方式)|(?:利用|使える|対応).*(?:カード|決済)|^お?支払い?(?:について)?$|^決済(?:について)?$/.test(k),
  payTiming: (k) => /(?:支払|決済|代金|料金|入金|請求|引き?落と?し|課金).*(?:時期|期限|期日|期間|時点?$|日$|タイミング)|前払|後払/.test(k),
  delivery: (k, whole) =>
    (/引き?渡|受け?渡|お?届け|発送|出荷|納期|納品|配送(?:時期|日|期間|について)|(?:提供|配信|利用|サービス)の?(?:開始|時期|日|期間|方法)|(?:役務|サービス)の?提供|ダウンロード(?:時期|方法|期限|期間)|お渡し/.test(k) && !/料|費/.test(k)) ||
    (/.時期$/.test(k) && !/支払|決済|請求|課金|申し?込|契約|入会|返|解約|キャンセル/.test(whole)),
  returns: (k) => /返品|返金|返却|交換|キャンセル|解約|撤回|解除|取り?消|クーリング|不良|瑕疵|不適合|商品の?保証|都合/.test(k),
  environment: (k) => /(?:動作|接続|通信)の?(?:環境|条件|要件|確認|保証|対象)|推奨.*(?:環境|ブラウザ|スペック|OS)|(?:対応|利用|使用|必要).*(?:環境|OS|機種|ブラウザ|端末|スペック)|システム(?:要件|条件|環境)/i.test(k),
  deadline: (k) => /(?:申し?込み?|注文|受付|受注|販売|購入|有効).*(?:期間|期限|締め?切り?|〆切)|期間限定/.test(k) && !/返|支払|決済|解約|キャンセル|引き?渡|ダウンロード|入金|時間/.test(k),
  quantity: (k) => /数量|個数|部数|点数|購入制限|特別な?(?:販売|提供)?条件/.test(k),
  subscription: (k) => /定期|サブスク|自動更新|継続|契約(?:期間|の更新)|解約|退会/.test(k),
};

// 記号の手がかりが無い行を項目名とみなすのは、次の言葉だけでできているときに限る
// （「返品はお受けできません」のような文を、項目名と取り違えないため）
const WORDS = [...new Set((
  '特定商取引法 特商法 に基づく 表記 販売 通信販売 事業 業者 業社 業務 運営 統括 責任 責任者 代表 代表者 取締役 担当 氏名 名称 正式 お名前 名前 名 者 社 会社 法人 商号 屋号 店舗 店 ショップ サイト 主 元 ' +
  '所在地 住所 所在 本店 本社 事務所 事業所 電話 お電話 番号 tel fax 連絡 連絡先 お問い合わせ 問い合わせ 問合せ 問合わせ 問い合せ 窓口 先 受付 受け付け 可能 時間 営業 公開 電子 メール アドレス e-mail email mail ' +
  '価格 価額 料金 代金 金額 費用 対価 金銭 商品 製品 役務 サービス コンテンツ デジタル 以外 外 の な に お ご 必要 追加 手数料 送料 配送料 負担 いただく 客様 お客様 お客さま 購入者 その他 別途 他 等 など 発生 する かかる 諸 消費税 税 税込 込 ' +
  '支払 支払い 決済 払い 方法 手段 種類 時期 期限 期日 期間 日 タイミング について 引渡 引渡し 引き渡し 受け渡し 受渡し 受渡 お届け 届け 発送 配送 出荷 納品 納期 提供 開始 配信 ダウンロード 利用 ' +
  '返品 返金 返却 交換 キャンセル 中途 解約 撤回 解除 取消 取り消し 申込み 申し込み 申込 注文 購入 契約 クーリングオフ クーリング・オフ 不良 不良品 ポリシー 特約 条件 可否 取扱い 取り扱い 取扱 対応 に関する 事項 こと 規定 場合 ' +
  '数量 個数 制限 限定 有効 最低 特別 動作 環境 推奨 ソフトウェア ソフト システム 要件 ブラウザ os スペック 定期 継続 課金 自動 更新 サブスクリプション 回数 及び および と や 又は または ・ 、 , / & ( ) - ~ ' +
  // 英語の併記（「販売業者 / Seller」など）
  'seller distributor business legal name representative head of operations manager address phone telephone number price prices pricing additional fee fees charges payment method methods period timing delivery time service shipping returns return exchange exchanges cancellation cancellations refund refunds policy and system requirements operating environment contact'
).split(' '))];

function onlyLabelWords(key) {
  const s = key.toLowerCase();
  const reach = Array(s.length + 1).fill(false);
  reach[0] = true;
  for (let i = 0; i < s.length; i += 1) if (reach[i]) for (const w of WORDS) if (s.startsWith(w, i)) reach[i + w.length] = true;
  return reach[s.length];
}

// 文字列がどの項目の名前かを答える（項目名でなければ空の配列）
export function itemsOf(label, bare = false) {
  if (label.length > 80) return [];
  const key = labelKey(label);
  if (key.length < 2 || key.length > 40 || (bare && !onlyLabelWords(key))) return [];
  // 「料金・支払いについて」のように並べた項目名は、全体と、区切った一つずつの両方で見る
  const parts = [key, ...key.split(/[・/、,&]|及び|および|ならびに|又は|または|(?<=[一-龠ァ-ヶー])と(?=お?[一-龠ァ-ヶ])/)];
  return Object.keys(LABELS).filter((id) => parts.some((part) => part && LABELS[id](part, key)));
}

// 「事業者の名称および連絡先」の欄の中の「電話番号」のように、1 つの欄の中に並んでいても、別の項目として読み取ってよい組み合わせ
const FAMILIES = [
  ['name', 'shopName', 'person', 'address', 'phone', 'email'],
  ['price', 'extraFee', 'payMethod', 'payTiming'],
];
const nests = (outer, inner) => !outer.length || FAMILIES.some((f) => outer.some((id) => f.includes(id)) && inner.every((id) => f.includes(id)));

// ---- 内容の見分け ----

const ON_REQUEST = /遅滞(?:なく|無く)[^。\n]{0,40}(?:開示|提供|提示|知らせ|通知|連絡|送付|送信|回答|表示|伝え|案内|対応|公開)|(?:開示|提供|提示|通知|送付|回答)[^。\n]{0,15}遅滞(?:なく|無く)/;
const ON_REQUEST_LOOSE =
  /(?:請求|要求|求め|要望|問い?合わ?せ|連絡|申し?出|依頼|希望|必要)[^。\n]{0,40}(?:開示|知らせ|提供|伝え|通知|回答|公開|案内|返信|提示)|非公開|非表示|省略|(?:公開|掲載|記載)(?:を控え|して(?:おり|い)ません|は(?:して|控え))/;
const PLACEHOLDER =
  /要(?:記入|入力|設定|変更|差し?替え)|差し替え(?:て|予定)|__\w{1,40}__|[〇○◯●×□△]{2,}|[Xx]{3,}|_{3,}|\*{3,}|\.{4,}|サンプル|ダミー|(?:ここ|こちら)に.{0,12}(?:入力|記入|記載)|(?:入力|記入|記載)してください|未(?:定|記入|設定|入力)|準備中|example\.(?:com|jp|org|co\.jp)|sample@|your[-_ ]?(?:name|email|mail|address|company|domain)|0{2,4}-0{3,4}-0{3,4}|1234-?5678|^[[({<【][^\])}>】]{0,30}(?:名|住所|所在地|電話|番号|メール|アドレス|連絡先|責任者|代表者|記載|記入|入力|設定|詳細)[^\])}>】]{0,30}[\])}>】]$|\{\{.{0,80}\}\}|TODO|TBD/i;
const BLANK = /^(?:[\s\-‐―ー—・.…,、。:/|]*|読み込み中[.…。]*|loading[.…]*)$/i;
const EMAIL = /[\w.+-]{1,64}\s?(?:@|\[at\]|\(at\)|\[アット(?:マーク)?\]|\(アット(?:マーク)?\)|[★☆◎●■])\s?[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/i;
const PHONE = /(?<![\d-])(?:\+\d{1,3}[-\s()]{0,3}\d|\(?0\d)[\d\s()-]{7,15}\d(?![\d-])/g;
const PREFECTURE = '(?:東京都|北海道|(?:京都|大阪)府|[^\\s\\d]{2,3}県)';
const ADDRESS = new RegExp(`${PREFECTURE}[^\\n]{1,40}?(?:\\d|[一二三四五六七八九十]+(?:丁目|番))`);
const CORPORATION = /(?:株式|有限|合同|合資|合名)会社|\((?:株|有|同)\)|(?:一般|公益)?(?:社団|財団)法人|NPO法人|特定非営利活動法人|(?:Inc|Ltd|LLC|Co)\b\.?/i;
const TIMING = /(?:時|際|前|後|直後|同時|都度|当日|翌日|翌月|毎月|即時|即日|随時|以内|まで|確定|完了|\d+\s*日|期限|期日)/;

// 送料などの、価格以外の料金と、その金額（または、かからないこと）
const FEE = /送料|手数料|通信(?:料|費)/;
const FEE_STATED = /(?:送料|手数料|通信(?:料|費))[^。]{0,20}(?:無料|なし|不要|かかりません|ありません|(?<!税)込|\d\s*円|[¥\\]\s*\d)|無料[^。]{0,4}配送/;

// 商品の不備や、売り手の側の問題（二重決済・提供できない場合など）についての文
const DEFECT =
  /不良|破損|不備|欠陥|瑕疵|不適合|誤送|誤配|誤納|間違|(?<!によ(?:り|って)|イメージと)異な[らりるっ]|不具合|相違|開けな|開かな|壊れ|二重|重複|誤(?:課金|請求|決済)|過剰請求|返金保証|保証期間|無(?:料|償)で(?:の)?(?:修正|修理|再)|(?:修正|修理)[^。\n]{0,8}無(?:料|償)|(?:提供|実施|行)[^。\n]{0,6}(?:できな|されな|われな|不能|困難)|(?:当(?:社|方|店|サイト|事務所)|弊社|弊店|販売業?者|事業者|運営者?)(?:側)?の?(?:責|起因|過失|都合|不手際|ミス)/;
const HANDLING = /でき|出来|しない|受け|不可|いたし|致し|承|可能|応じ|対応|なし|無し|無料|行[いわっな]|ません|認め/;

// 支払方法の欄に書かれた、支払いの時期（「（ご注文時）」「ご注文時に決済」「前払い」など）。「契約時に案内します」は支払いの時期ではない
const PAID_WHEN =
  /\([^()\n]{0,8}(?:注文|購入|申し?込み?|決済|手続き?|契約|予約|来店|受け?取り?|お届け|配達)[^()\n]{0,4}(?:時|前|後)\)|(?:前|後|先)払|即時(?:決済|払)|事前(?:決済|振込)|(?:時|(?<!実)際|とき|後|当日|毎月|翌月|期日|期限|前日|\d+\s*日(?:以内)?)(?:まで)?に?[^。\n]{0,16}(?:決済(?!方法|手段|画面|代行|会社|事業者|サービス|システム|先)|課金|請求(?!書)|支払(?!い?(?:方法|手段))|引き?落と?し|振り?込(?!先|口座|手数料))/;

const phonesIn = (text) =>
  [...text.matchAll(PHONE)]
    .filter((m) => {
      const digits = m[0].replace(/\D/g, '').replace(/^81/, '0');
      return digits.length >= 10 && digits.length <= (m[0].startsWith('+') ? 15 : 11) && !/(?:FAX|ファッ?クス)[^\d\n]{0,8}$/i.test(text.slice(Math.max(0, m.index - 14), m.index));
    })
    .map((m) => m[0].trim());

// value は、書いてある内容として見せるもの（省くと、項目の欄の 1 行目）
const OK = (note = '', value) => ({ status: 'ok', note, value });
const OMITTED = { status: 'ok', note: '「請求があれば遅滞なく開示」の方式で省略しています' };
const REVIEW = (note, value) => ({ status: 'review', note, value });
const MISSING = (note = '見つかりません') => ({ status: 'missing', note });
const NA = (note) => ({ status: 'na', note });
const LEFT_AS_SAMPLE = MISSING('記入例のままになっています');
const NEEDS_CHIKANAKU = REVIEW('省略するなら「請求があれば遅滞なく開示します」と書く必要があります（「遅滞なく」が見つかりません）');

// 氏名・住所・電話番号に共通：「請求があれば遅滞なく開示」が、その項目の内容か、項目に触れた注記にあるか
const onRequest = (values, text, words) =>
  values.some((v) => ON_REQUEST.test(v)) || (values.every((v) => ON_REQUEST_LOOSE.test(v) || PLACEHOLDER.test(v)) && text.split(/[。\n]/).some((s) => ON_REQUEST.test(s) && words.test(s)));
const isSample = (values) => values.some((v) => PLACEHOLDER.test(v));
const linesOf = (values) => values.flatMap((v) => v.split('\n')).filter((l) => !BLANK.test(l));
const isPersonName = (s) => /^[\p{L}\s・]{2,16}$/u.test(s) && !CORPORATION.test(s) && !/店|ショップ|工房|商会|[会社]$/.test(s);

// 店のサービスが決まった形で出すページ。店の人が自分の Stripe を使うことはないので、Stripe だけが求める項目は調べない
const HOSTED = { BASE: ['事業者の連絡先', '営業時間・ショップ情報など'], STORES: ['役務または商品の引き渡し時期', '事業者の名称および連絡先'] };
const hostOf = (text) => Object.keys(HOSTED).find((host) => HOSTED[host].every((line) => `\n${text}\n`.includes(`\n${line}\n`))) ?? '';

// ---- 検査項目 ----
// by: 求めているのは誰か（law = 特定商取引法 / stripe = Stripe の案内）。how: 何を書けばよいか

const ITEMS = [
  {
    id: 'TITLE',
    name: 'ページの見出し',
    by: ['stripe'],
    how: '「特定商取引法に基づく表記」か「通信販売に関する表示事項」と書きます',
    check: ({ page, stripe }) => {
      if (!stripe) return null;
      const heads = [page.title, ...page.headings].map((s) => s.normalize('NFKC').replace(/\s/g, ''));
      if (heads.some((h) => /特定商取引|通信販売に関する表示事項/.test(h))) return OK();
      return REVIEW('「特定商取引法に基づく表記」か「通信販売に関する表示事項」という見出しを付けてください');
    },
  },
  {
    id: 'NAME',
    name: '販売業者の氏名・名称',
    by: ['law', 'stripe'],
    how: '個人は戸籍上の氏名か、登記した商号。法人は登記上の名称。「請求があれば遅滞なく開示します」と書いて省略もできます',
    label: 'name',
    check: ({ values, labelled, absent, page }) => {
      const entries = labelled('name');
      const v = entries.map((e) => e.own).filter((s) => !BLANK.test(s));
      if (onRequest(v, page.text, /氏名|名称|販売業者|事業者|本名|名前|運営者/)) return OMITTED;
      const shown = v.map((s) => linesOf([s])[0]).filter((s) => !PLACEHOLDER.test(s));
      // STORES のように、「事業者の名称および連絡先」の下に、代表者の氏名を書く形
      const person = labelled('person').find((e) => isPersonName(e.shown));
      if (!shown.length && person && entries.some((e) => /連絡先|住所|所在/.test(e.label))) return OK('', person.shown);
      if (shown.length) return shown.every((s) => ON_REQUEST_LOOSE.test(s)) ? NEEDS_CHIKANAKU : OK();
      if (isSample(v)) return LEFT_AS_SAMPLE;
      // 屋号と代表者の氏名を分けて書いている個人事業者
      if (values('shopName').length && values('person', (l) => /代表/.test(l)).some((s) => !PLACEHOLDER.test(s))) return OK('「販売業者」の項目はありませんが、屋号と代表者の氏名があります');
      if (values('shopName').length) return REVIEW('店名や屋号だけでは足りません。個人は戸籍上の氏名か登記した商号、法人は登記上の名称が必要です');
      return absent('name');
    },
  },
  {
    id: 'ADDRESS',
    name: '所在地',
    by: ['law', 'stripe'],
    how: '番地と建物名まで。「請求があれば遅滞なく開示します」と書いて省略もできます',
    label: 'address',
    check: ({ values, labelled, absent, page }) => {
      const v = values('address');
      if (onRequest(v, page.text, /住所|所在地/)) return OMITTED;
      const written = labelled('address').find((e) => !BLANK.test(e.value));
      // 郵便番号と住所が、別の行に分かれていることが多い
      const full = written && (/^〒?\s*\d{3}-?\d{4}$/.test(unify(written.shown)) ? written.lines.slice(0, 2).join(' ') : written.shown);
      // 郵便番号と電話番号の数字は、番地とは数えない。海外の住所は、地名らしい文字と数字があればよい
      const numbered = (l) => /\d|丁目|番地/.test(l.replace(PHONE, '').replace(/〒?\s*\d{3}-?\d{4}/g, ''));
      if (linesOf(v).some((l) => !PLACEHOLDER.test(l) && /[都道府県市区町村郡]|[A-Za-z가-힣]{3,}/.test(l) && numbered(l))) return OK('', full);
      if (isSample(v)) return LEFT_AS_SAMPLE;
      if (v.some((s) => ON_REQUEST_LOOSE.test(s))) return NEEDS_CHIKANAKU;
      if (v.length) return REVIEW('番地までの住所として読み取れません', full);
      return [...values('name'), ...values('phone')].some((s) => ADDRESS.test(s)) ? OK() : absent('address', { hint: ADDRESS });
    },
  },
  {
    id: 'PHONE',
    name: '電話番号',
    by: ['law', 'stripe'],
    how: '連絡のつく番号。「請求があれば遅滞なく開示します」と書いて省略もできます',
    label: 'phone',
    check: ({ values, labelled, absent, lineWith, page, host }) => {
      const isPhone = (l) => /電話|TEL|phone/i.test(l);
      const v = values('phone', isPhone);
      if (onRequest(v, page.text, /電話|TEL|phone/i)) return OMITTED;
      const numbers = (text) => phonesIn(text).filter((p) => !PLACEHOLDER.test(p));
      if (numbers(page.text).length) return OK('', lineWith('phone', (l) => numbers(l).length) ?? (numbers(page.mainText)[0] ?? numbers(page.text)[0]));
      // BASE は、番号を画像（canvas）で描く。番号の下に、BASE が確認したことや、BASE 株式会社の番号であることを書く
      if (/有効であることが確認された正しい電話番号/.test(page.text)) return OK('番号は画像で表示されています（BASE が、有効な番号だと確認しています）', '');
      if (/BASE株式会社の連絡先を記載/.test(page.text)) return OK('BASE 株式会社の連絡先を載せています（住所と電話番号を公開しない設定）', '');
      if (isSample(v)) return LEFT_AS_SAMPLE;
      if (v.some((s) => ON_REQUEST_LOOSE.test(s))) return NEEDS_CHIKANAKU;
      const contact = labelled('phone', (l) => isPhone(l) || /連絡先/.test(l));
      if (contact.some((e) => e.image && (isPhone(e.label) || BLANK.test(e.value)))) return REVIEW('番号は画像で表示されているようです。ページに出ているか、目で確かめてください', '');
      if (host === 'BASE') return REVIEW('BASE は番号を画像で表示するので、コピーした文章からは読み取れません。ページに出ているか、目で確かめてください', '');
      if (v.length) return REVIEW('電話番号として読み取れません。番号を載せるか、「請求があれば遅滞なく開示します」と書いてください');
      return absent('phone', { labelTest: isPhone });
    },
  },
  {
    id: 'EMAIL',
    name: 'メールアドレス',
    by: ['stripe'],
    how: '問い合わせを受けられるアドレス',
    label: 'email',
    check: ({ values, labelled, absent, lineWith, page, stripe }) => {
      if (!stripe) return null;
      const isEmail = (l) => /メール|mail/i.test(l);
      const addresses = (text) => (text.match(new RegExp(EMAIL, 'gi')) ?? []).filter((m) => !PLACEHOLDER.test(m));
      if (addresses(page.text).length) return OK('', lineWith('email', (l) => addresses(l).length) ?? (addresses(page.mainText)[0] ?? addresses(page.text)[0]));
      const v = values('email', isEmail);
      if (EMAIL.test(page.text) || isSample(v)) return LEFT_AS_SAMPLE;
      if (v.some((s) => ON_REQUEST.test(s))) return REVIEW('メールアドレスは省略できません（省略できるのは氏名・住所・電話番号だけです）');
      if (labelled('email', isEmail).some((e) => e.image)) return REVIEW('アドレスは画像で表示されているようです。ページに出ているか、目で確かめてください', '');
      if (v.length || /フォーム|問い?合わ?せ/.test(page.text)) return REVIEW('問い合わせ先はありますが、メールアドレスが見つかりません');
      return absent('email', { labelTest: isEmail });
    },
  },
  {
    id: 'RESPONSIBLE_PERSON',
    name: '運営統括責任者',
    by: ['law', 'stripe'],
    how: '事業の責任者の氏名（法律で必要なのは、法人の場合だけです）',
    label: 'person',
    check: ({ values, labelled, stripe }) => {
      const v = values('person');
      if (v.some((s) => ON_REQUEST_LOOSE.test(s) || ON_REQUEST.test(s))) return stripe ? REVIEW('Stripe の案内では、省略できる項目（氏名・住所・電話番号）に含まれていません') : OMITTED;
      if (v.some((s) => !PLACEHOLDER.test(linesOf([s])[0]))) return OK();
      if (v.length) return LEFT_AS_SAMPLE;
      const names = labelled('name').filter((e) => !BLANK.test(e.value));
      // 「株式会社花子商店 代表取締役 山田花子」「（運営責任者：山田花子）」
      const titled = /(?:代表(?:取締役|社員|理事|者)?|責任者)[ :)]*(?![の者名]|取締役|社員|理事|電話|番号|メール|住所|所在)(\p{L}[\p{L} ・]{1,20})/u.exec(names.map((e) => e.value).join('\n'));
      if (titled) return OK('', titled[1].trim());
      // BASE のように、「会社名」と「事業者の名称（氏名）」を分けて書く形
      const corporate = names.some((e) => CORPORATION.test(e.shown));
      const person = names.find((e) => isPersonName(e.shown));
      if (corporate && person) return OK('会社名のほかに、氏名が書かれています', person.shown);
      const found = labelled('person').length ? '項目名はありますが、内容が空です' : '見つかりません';
      if (corporate) return MISSING(`${found}。法人は法律でも必要です（代表者か、通信販売の責任者の氏名）`);
      return stripe ? { ...REVIEW(`${found}。Stripe を使う場合は必要です（個人の場合、法律上の義務はありません）`), by: ['stripe'] } : NA('法人の場合');
    },
  },
  {
    id: 'PRICE',
    name: '販売価格',
    by: ['law', 'stripe'],
    how: '税込の価格。商品ごとに違うときは「各商品のページに税込で表示」など',
    label: 'price',
    check: ({ values, absent, page }) => {
      const v = values('price').filter((s) => !(PLACEHOLDER.test(s) && s.length <= 20));
      if (!v.length) {
        if (values('price').length) return LEFT_AS_SAMPLE;
        return absent('price', { hint: /[¥\\]\s*\d|\d\s*円/, hinted: '「販売価格」の項目が見つかりません。商品のページに、税込の価格が出ているか、確認してください' });
      }
      // 「上記の料金表のとおり」のように、同じページの別の場所を指していることもあるので、価格の欄はすべて見る
      const all = page.entries.filter((e) => e.items.includes('price')).map((e) => e.value).join('\n');
      if (/税込|内税|総額|無料|免税|非課税|税[^。\n]{0,8}(?:含|込)/.test(all)) return OK();
      if (/税抜|税別|外税/.test(all)) return REVIEW('税抜きの表示だけのようです。税込の価格が必要です');
      return REVIEW(/\d/.test(all) ? '税込かどうかが書かれていません' : '価格は別のページを見る形になっています。そのページの価格が税込の表示か、確認してください');
    },
  },
  {
    id: 'EXTRA_FEES',
    name: '販売価格以外にかかる料金',
    by: ['law', 'stripe'],
    how: '送料・手数料・通信料など。かからないときは「なし」',
    label: 'extraFee',
    check: ({ values, labelled, absent }) => {
      const fee = labelled('extraFee').find((e) => !BLANK.test(e.value));
      // 「送料」のように、料金の名前がそのまま項目名になっているときは、名前もつけて見せる
      if (fee) return OK('', /以外|の他|のほか|追加|必要|その他|別途/.test(fee.label) ? fee.shown : `${fee.label.replace(/^[・\s]+/, '')}: ${fee.shown}`);
      // 価格の欄に「送料無料」「別途、配送料がかかります」のように書いてあるもの
      const inPrice = linesOf(values('price')).flatMap((l) => l.split('。')).filter((l) => FEE.test(l));
      if (inPrice.length) return inPrice.some((l) => FEE_STATED.test(l)) ? OK('', inPrice.find((l) => FEE_STATED.test(l))) : REVIEW('いくらかかるのかが書かれていません。商品や注文のページに金額が出ているか、確認してください', inPrice[0]);
      return absent('extraFee', { hint: /送料|手数料|通信(?:料|費)/, note: '見つかりません（かからない場合も「なし」と書いてください）' });
    },
  },
  {
    id: 'PAYMENT_METHOD',
    name: '支払方法',
    by: ['law', 'stripe'],
    how: '使える支払方法をすべて',
    label: 'payMethod',
    check: ({ values, absent }) => {
      if (values('payMethod').length) return OK();
      return absent('payMethod', { hint: /クレジットカード|銀行振込|コンビニ|PayPay|代金引換|Stripe|電子マネー|口座振替/i });
    },
  },
  {
    id: 'PAYMENT_TIMING',
    name: '支払時期',
    by: ['law', 'stripe'],
    how: 'いつ支払いが確定するか。「ご注文時に決済されます」など',
    label: 'payTiming',
    check: ({ values, labelled, absent }) => {
      const own = labelled('payTiming', (l) => !/方法|手段|種類/.test(l)).find((e) => !BLANK.test(e.value));
      if (own) return OK('', own.shown);
      const shared = values('payTiming'); // 「支払方法・時期」のように、まとめた項目
      if (shared.some((s) => TIMING.test(s)) || values('payMethod').some((s) => PAID_WHEN.test(s))) {
        const lines = [...labelled('payTiming'), ...labelled('payMethod')].flatMap((e) => e.lines);
        const line = lines.find((l) => PAID_WHEN.test(unify(l))) ?? lines.find((l) => TIMING.test(unify(l))) ?? '';
        return OK('', line.replace(/^.*?支払い?時期\s*[:：】\]]\s*/, ''));
      }
      return shared.length ? REVIEW('支払方法はありますが、いつ支払うのかが読み取れません') : absent('payTiming', { hint: /(?:支払い?|振込|決済)(?:期限|期日)/ });
    },
  },
  {
    id: 'DELIVERY',
    name: '引渡時期',
    by: ['law', 'stripe'],
    how: '商品が届く時期、または使えるようになる時期',
    label: 'delivery',
    check: ({ values, absent }) => {
      const v = values('delivery');
      if (v.some((s) => TIMING.test(s)) || values('delivery', (l) => /時期|期間|日|納期/.test(l)).length) return OK();
      if (v.length) return REVIEW('方法はありますが、いつ届くのかが読み取れません');
      return absent('delivery', { hint: /(?:決済|購入|入金|支払い?|注文)[^。\n]{0,15}後[^。\n]{0,30}(?:発送|届|ダウンロード|提供|利用|送)/ });
    },
  },
  {
    id: 'RETURNS',
    name: '返品・キャンセル',
    by: ['law', 'stripe'],
    how: '商品に不備があった場合と、お客様の都合の場合の、両方の扱い',
    label: 'returns',
    check: ({ values, absent, page, stripe }) => {
      const v = values('returns');
      if (!v.length) return absent('returns', { hint: /返品|返金|キャンセル/, note: '見つかりません。法律上、省略できない項目です' });
      const forDefect = [];
      const forOther = [];
      for (const { label, value } of page.entries.filter((e) => e.items.includes('returns'))) {
        const key = labelKey(label);
        // 「不良品の場合」のように、項目名がどちらかの場合だけを指しているもの
        const about = /[・/、,]/.test(key) ? '' : /不良|破損/.test(key) ? 'defect' : /都合/.test(key) ? 'other' : '';
        for (const s of value.split(/[。\n]/).filter((x) => !BLANK.test(x))) {
          const defect = about === 'defect' || (about !== 'other' && DEFECT.test(s));
          if (defect) forDefect.push(s);
          if ((!defect && HANDLING.test(s)) || /都合|(?:除|のぞ)[きくい]|以外/.test(s)) forOther.push(s);
        }
      }
      if ((forDefect.length && forOther.length) || (!stripe && (forDefect.length || forOther.length))) return OK();
      if (!stripe) return REVIEW('返品・キャンセルを受けるかどうかが読み取れません');
      const why = '（Stripe は、商品に不備がある場合とない場合を分けて書くよう求めています）';
      if (forDefect.length) return REVIEW(`お客様の都合による返品・キャンセルの扱いが読み取れません${why}`);
      return REVIEW(`${forOther.length ? '商品に不備があった場合の扱い' : '返品・キャンセルを受けるかどうか'}が読み取れません${why}`);
    },
  },
  {
    id: 'ENVIRONMENT',
    name: '動作環境',
    by: ['law', 'stripe'],
    how: 'ソフトウェアを売る場合に、対応する OS や必要な性能',
    label: 'environment',
    check: ({ values, page }) => {
      if (values('environment').length) return OK();
      const terms = page.entries.filter((e) => e.items.length).map((e) => e.value).join('\n');
      if (/ダウンロード|ソフトウェア|アプリ(?:内|ケーション|ストア|の|を)|App ?Store|Google ?Play|プラグイン|デジタル(?:コンテンツ|商品|データ|サービス)|電子書籍|PDF(?:ファイル|データ|教材|版|形式)|SaaS|ライセンス(?:キー|コード)|シリアル(?:番号|コード|キー)/i.test(terms)) return REVIEW('デジタル商品のようですが、動作環境が見つかりません。ソフトウェアを売る場合、法律上省略できない項目です');
      return NA('ソフトウェアを売る場合');
    },
  },
  {
    id: 'ORDER_PERIOD',
    name: '申込みの期間',
    by: ['law', 'stripe'],
    how: '申込みに期限がある場合に、その期間',
    label: 'deadline',
    check: ({ values }) => (values('deadline').length ? OK() : NA('申込みに期限がある場合')),
  },
  {
    id: 'QUANTITY',
    name: '販売数量の制限など',
    by: ['law', 'stripe'],
    how: '数量の制限や、特別な条件がある場合に、その内容',
    label: 'quantity',
    check: ({ values }) => (values('quantity').length ? OK() : NA('数量の制限や特別な条件がある場合')),
  },
  {
    id: 'SUBSCRIPTION',
    name: '定期契約の条件',
    by: ['law'],
    how: '定期購入や月額サービスの場合に、契約の期間・更新・解約の方法と期限',
    label: 'subscription',
    check: ({ page }) => {
      const text = page.text.replace(/(?:自動更新|自動で?更新|継続課金|定期購入|サブスク)[^。\n]{0,24}(?:ではあり|ありません|しません|されません|ございません|なし|行いません)/g, '');
      if (!/月額|年額|自動更新|自動で?更新|サブスク|定期(?:購入|購読|便)|継続課金/.test(text)) return NA('定期購入や月額サービスの場合');
      return /解約|退会|(?:更新|継続|次回|翌月|いつでも)[^。\n]{0,30}(?:停止|キャンセル|取り?消)/.test(text) ? OK() : REVIEW('月額や自動更新の商品があるようですが、解約についての記載が見つかりません');
    },
  },
  {
    id: 'KONBINI',
    name: 'コンビニ決済の条件',
    by: ['stripe'],
    how: '固定電話か 050 の番号と、問い合わせの受付時間',
    check: ({ values, page, stripe }) => {
      if (!stripe || !values('payMethod').some((s) => /コンビニ/.test(s))) return null;
      const fixed = phonesIn(page.text).some((p) => !/^(?:\+81[-\s()]*|0)[789]0/.test(p));
      return fixed ? OK() : REVIEW('Stripe のコンビニ決済を使う場合、固定電話か 050 の番号を載せる必要があります（携帯電話の番号や「請求があれば開示」では足りません）');
    },
  },
];

export const DISCLOSURE_ITEMS = ITEMS.map(({ id, name, by, how }) => ({ id, name, by, how }));

// stripe: 自分の Stripe で決済を受けているか。省くと、BASE と STORES の店のページだけ「いいえ」とみなす
export function checkDisclosure(input, { stripe: asked } = {}) {
  const page = readPage(String(input), itemsOf, nests);
  const host = hostOf(page.text);
  const stripe = asked ?? !host;
  // 項目がまとまっている場所に書いてあれば、そこだけを見る（ヘッダーやほかの欄の、似た言葉に惑わされないため）
  const labelled = (id, labelTest = () => true) => {
    const all = page.entries.filter((e) => e.items.includes(id) && labelTest(labelKey(e.label)));
    const main = all.filter((e) => e.main);
    return main.some((e) => !BLANK.test(e.value)) ? main : all;
  };
  // 項目名に当てはまる行の内容。空欄は「書いてある」とみなさない
  const values = (id, labelTest) => labelled(id, labelTest).map((e) => e.value).filter((v) => !BLANK.test(v));
  // 項目の欄のうち、番号やアドレスが入っている行。長い文の中にあるときは、番号やアドレスだけを見せたいので、返さない
  const lineWith = (id, test) => labelled(id).flatMap((e) => [e.shown, ...e.lines]).find((l) => l.length <= 60 && test(unify(l)));
  // 見つからないときの答え方。hint = 項目名は無くても、それらしい文があるかを見る
  const absent = (id, { labelTest, hint, hinted = 'それらしい記載はありますが、項目として見つかりません', note } = {}) => {
    if (labelled(id, labelTest).length) return MISSING('項目名はありますが、内容が空です');
    return hint?.test(page.text) ? REVIEW(hinted) : MISSING(note);
  };
  const items = ITEMS.map(({ id, name, by, how, label, check }) => {
    const result = check({ page, host, stripe, values, labelled, lineWith, absent });
    if (!result) return null;
    const written = label && labelled(label).find((e) => !BLANK.test(e.value));
    const value = result.value ?? (written ? written.shown : '');
    return { id, name, by: result.by ?? (stripe ? by : by.filter((k) => k !== 'stripe')), how, status: result.status, note: result.note, value: value.slice(0, 80) };
  }).filter(Boolean);
  const core = ['name', 'address', 'phone', 'person', 'price', 'payMethod', 'delivery', 'returns'];
  return {
    ok: !items.some((i) => i.status === 'missing'),
    title: page.title || page.headings[0] || '',
    host,
    stripe,
    items,
    // 特商法表記のページらしさ（主な 8 項目のうち、項目名が見つかった数）。別のページを調べて「全部足りない」と言わないための目安
    recognized: core.filter((id) => page.entries.some((e) => e.items.includes(id))).length,
    textLength: page.text.length,
    links: page.links,
  };
}
