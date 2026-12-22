// Stripe Checkout Session パラメータ生成 + 出品設定 lint（凍結リスク・特商法不備の事前検出）
// 凍結回避の根拠（2026-06 リサーチ）：
//   - デジタル商品は Stripe 高リスク分類。新規アカウント × 高額無形商材で凍結事例多発
//   - ¥50,000 超の繰り返し決済はリスク増 → 分割 or 実績構築後を提案
//   - statement descriptor 不明瞭はチャージバック源 → 必須化

import { isValidKeyPrefix } from './keygen.js';

// hosted 版のプラットフォーム手数料（Stripe Connect application_fee）
// 設計：資金は Stripe が直接分配し、当プロジェクト運営者の手元を一切通らない（資金移動業の構造回避）。
// self-host（OSS 利用者自身の Stripe アカウント単独）では connect を渡さない = 手数料 0。
export function platformFeeJpy(amountJpy, feePercent) {
  if (!Number.isInteger(amountJpy) || amountJpy <= 0) throw new Error('amountJpy must be a positive integer');
  if (!Number.isFinite(feePercent) || feePercent < 0 || feePercent > 10) {
    throw new Error('feePercent must be between 0 and 10'); // 設定事故ガード（2% 想定・桁間違い防止）
  }
  return Math.floor((amountJpy * feePercent) / 100); // 端数は売り手有利（floor）
}

// 1 商品 → Stripe line_item。stripePriceId 優先・無ければ price_data（JPY 整数ガード）。
// 単一購入とカート（複数 line_items）の両方が同じ規則で line_item を組むための共通関数。
export function buildLineItem(product) {
  if (product.stripePriceId) return { price: product.stripePriceId, quantity: 1 };
  if (!Number.isInteger(product.amountJpy) || product.amountJpy <= 0) {
    throw new Error('amountJpy must be a positive integer (JPY is zero-decimal)');
  }
  return {
    price_data: { currency: 'jpy', unit_amount: product.amountJpy, product_data: { name: product.name } },
    quantity: 1,
  };
}

// コンビニ決済は、定期課金の Checkout では使えず、1 回 ¥120〜¥300,000 の範囲に限られる
// （https://docs.stripe.com/payments/konbini）。範囲外で指定すると決済画面ごと作れないため、カードだけにする。
const KONBINI_RANGE = { min: 120, max: 300000 };

function paymentMethodTypes(config, { subscription = false, total } = {}) {
  const outOfRange = Number.isInteger(total) && (total < KONBINI_RANGE.min || total > KONBINI_RANGE.max);
  return config.enableKonbini && !subscription && !outOfRange ? ['card', 'konbini'] : ['card'];
}

// 支払いボタンの上に出す文面（引渡時期・返品条件など。core/legal/templates.js の confirmationText）
const customText = (notice) => (notice ? { submit: { message: notice } } : undefined);

export function buildCheckoutSessionParams({ product, config, connect, notice }) {
  if (!product?.id) throw new Error('product.id required');
  if (!config?.baseUrl) throw new Error('config.baseUrl required');
  if (product.subscription && !product.stripePriceId) throw new Error('定期課金の商品には stripePriceId が必要です');
  const params = {
    mode: product.subscription ? 'subscription' : 'payment',
    locale: 'ja',
    success_url: `${config.baseUrl}/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.baseUrl}/cancel`,
    metadata: { productId: product.id },
    payment_method_types: paymentMethodTypes(config, { subscription: product.subscription, total: product.amountJpy }),
    custom_text: customText(notice),
  };
  params.line_items = [buildLineItem(product)];
  // hosted 版のみ：プラットフォーム手数料（Stripe が分配・運営者は資金に触れない）
  if (connect?.accountId) {
    const feePercent = connect.feePercent ?? 2;
    if (params.mode === 'payment') {
      if (!Number.isInteger(product.amountJpy)) {
        throw new Error('connect 手数料には amountJpy（整数）が必要です（stripePriceId のみの商品は hosted 未対応）');
      }
      params.payment_intent_data = { application_fee_amount: platformFeeJpy(product.amountJpy, feePercent) };
    } else {
      if (!Number.isFinite(feePercent) || feePercent < 0 || feePercent > 10) throw new Error('feePercent must be between 0 and 10');
      params.subscription_data = { application_fee_percent: feePercent };
    }
  }
  return params;
}

// カートにできない組み合わせなら理由を返す（問題なければ null）。
//   - 定期課金は買い切りと同じ決済にまとめられない（まとめると 1 回だけの課金になってしまう）
//   - 商品 ID は metadata に CSV で載せる。Stripe の上限は 1 値 500 文字（https://docs.stripe.com/metadata）
const CART_LIMIT = { items: 20, metadataChars: 500 };

export function cartProblem(items) {
  if (items.some((it) => it.subscription)) return 'subscription_not_in_cart';
  const tooLarge = items.length > CART_LIMIT.items || items.map((it) => it.id).join(',').length > CART_LIMIT.metadataChars;
  return tooLarge ? 'cart_too_large' : null;
}

// カート：複数商品を 1 セッションでまとめ買い。価格は config 由来の price_data ＝ クライアント改ざん不可。
// metadata.productIds(CSV) が復号の正典、productId=先頭は schema 単一カラム/旧経路との後方互換。
// 買い切り専用（hosted connect は非対応＝最小実装）。
export function buildCartCheckoutSessionParams({ items, config, notice }) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('items required (non-empty)');
  if (!config?.baseUrl) throw new Error('config.baseUrl required');
  for (const it of items) if (!it?.id) throw new Error('item.id required');
  const problem = cartProblem(items);
  if (problem) throw new Error(problem);
  const ids = items.map((it) => it.id);
  const prices = items.map((it) => it.amountJpy);
  const total = prices.every((p) => Number.isInteger(p)) ? prices.reduce((a, b) => a + b, 0) : undefined;
  return {
    mode: 'payment',
    locale: 'ja',
    success_url: `${config.baseUrl}/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.baseUrl}/cancel`,
    metadata: { productIds: ids.join(','), productId: ids[0] },
    payment_method_types: paymentMethodTypes(config, { total }),
    line_items: items.map(buildLineItem),
    custom_text: customText(notice),
  };
}

const DESCRIPTOR_RE = /^[A-Za-z0-9 .\-]{2,22}$/;
// ID は metadata の CSV（,）・ダウンロードトークン（|）・商品ページのボタン（'）に入る。区切り文字を含むと注文を復元できない
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function lintSellerConfig(config) {
  const findings = [];
  const add = (id, severity, message) => findings.push({ id, severity, message });

  if (!config.descriptorSuffix || !DESCRIPTOR_RE.test(config.descriptorSuffix)) {
    add(
      'C2_DESCRIPTOR_MISSING',
      'major',
      'statement descriptor（カード明細表記）が未設定/不正です。買い手が身に覚えのない請求と誤認するとチャージバック→凍結リスクに直結します（半角英数 2-22 字）'
    );
  }
  for (const [id, p] of Object.entries(config.products ?? {})) {
    const amount = p.amountJpy;
    const fileIds = (p.files ?? []).map((f) => f.id);
    for (const [kind, value] of [['商品 ID', id], ...fileIds.map((f) => ['ファイル ID', f])]) {
      if (!ID_RE.test(value ?? '')) {
        add('C6_ID_FORMAT', 'major', `product "${id}": ${kind} "${value}" は半角英数・ハイフン・アンダースコアの 1-64 字で指定してください（注文の記録に使うため、記号や空白があると支払後に商品を特定できません）`);
      }
    }
    if (p.subscription && !p.stripePriceId) {
      add('C7_SUBSCRIPTION_PRICE_ID', 'major', `product "${id}": 定期課金には Stripe の Price ID（stripePriceId）が必要です`);
    }
    if (p.subscription && !config.subscription) {
      add('C8_SUBSCRIPTION_TERMS', 'major', `product "${id}": 定期課金を販売するには、契約条件（legal.subscription の renewal / cancelDeadline / cancelMethod）の表示が必要です`);
    }
    if (amount === undefined) {
      add('C9_PRICE_NOT_SHOWN', 'major', `product "${id}": 税込価格（amountJpy）がありません。stripePriceId を使う商品でも、販売価格の表示のために必要です`);
    }
    for (const fileId of config.files ? fileIds : []) {
      if (!Object.hasOwn(config.files, fileId)) {
        add('C10_FILE_NOT_REGISTERED', 'major', `product "${id}": ファイル "${fileId}" が files に登録されていません（支払後のダウンロードが 404 になります）`);
      }
    }
    if (amount !== undefined && (!Number.isInteger(amount) || amount <= 0)) {
      add('C4_JPY_NOT_INTEGER', 'major', `product "${id}": JPY 価格は正の整数で指定してください（現在値: ${amount}）`);
    }
    if (Number.isInteger(amount) && amount >= 50000 && !p.subscription) {
      add(
        'C1_HIGH_TICKET_FREEZE_RISK',
        'warn',
        `product "${id}": ¥${amount.toLocaleString('ja-JP')} の一括決済はデジタル商品では凍結リスクが上がる帯域です。分割（サブスク化）または販売実績を積んでからの投入を推奨`
      );
    }
    if (!p.name) add('C5_PRODUCT_NAME_MISSING', 'major', `product "${id}": 商品名がありません`);
  }
  if (config.seller?.invoice?.qualified && !/^T\d{13}$/.test(config.seller?.invoice?.registrationNumber ?? '')) {
    add('C3_INVOICE_NUMBER_FORMAT', 'major', '適格請求書発行事業者の登録番号は T+13 桁です（例: T1234567890123）');
  }
  // 値の誤りが「支払いの後」に初めて失敗として現れる設定。起動前に止める
  const positiveInt = (v) => Number.isInteger(v) && v > 0;
  const settings = [
    ['keyPrefix', isValidKeyPrefix, 'I / L / O / U を除く半角英大文字と数字の 2-8 字', '鍵の発行に失敗します'],
    ['maxDownloads', positiveInt, '1 以上の整数', 'ファイルを受け取れません'],
    ['downloadTtlMs', positiveInt, '1 以上の整数（ミリ秒）', '購入後の画面を表示できません'],
  ];
  for (const [key, valid, rule, effect] of settings) {
    if (config[key] !== undefined && !valid(config[key])) {
      add('C12_SETTING_VALUE', 'major', `${key} は、${rule}で指定してください。このままだと、お客様の支払いの後で${effect}（現在値: ${JSON.stringify(config[key])}）`);
    }
  }
  const rounding = config.seller?.invoice?.rounding;
  if (rounding !== undefined && !['floor', 'round', 'ceil'].includes(rounding)) {
    add('C12_SETTING_VALUE', 'major', `seller.invoice.rounding は floor / round / ceil のいずれかで指定してください。このままだと、領収書を表示できません（現在値: ${JSON.stringify(rounding)}）`);
  }
  if (config.enableKonbini && (config.seller?.disclosureMode ?? 'on_request') === 'on_request') {
    add(
      'C11_KONBINI_DISCLOSURE',
      'warn',
      'コンビニ決済の利用条件として、Stripe は住所と電話番号をサイトに表示することを求めています。請求時開示（on_request）のままでは審査に通らない可能性があります（https://docs.stripe.com/payments/konbini）'
    );
  }
  return { ok: !findings.some((f) => f.severity === 'major'), findings };
}
