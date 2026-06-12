// Stripe Checkout Session パラメータ生成 + 出品設定 lint（凍結リスク・特商法不備の事前検出）
// 凍結回避の根拠（2026-06 リサーチ）：
//   - デジタル商品は Stripe 高リスク分類。新規アカウント × 高額無形商材で凍結事例多発
//   - ¥50,000 超の繰り返し決済はリスク増 → 分割 or 実績構築後を提案
//   - statement descriptor 不明瞭はチャージバック源 → 必須化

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

export function buildCheckoutSessionParams({ product, config, connect }) {
  if (!product?.id) throw new Error('product.id required');
  if (!config?.baseUrl) throw new Error('config.baseUrl required');
  const params = {
    mode: product.subscription ? 'subscription' : 'payment',
    locale: 'ja',
    success_url: `${config.baseUrl}/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.baseUrl}/cancel`,
    metadata: { productId: product.id },
    payment_method_types: config.enableKonbini ? ['card', 'konbini'] : ['card'],
  };
  if (product.stripePriceId) {
    params.line_items = [{ price: product.stripePriceId, quantity: 1 }];
  } else {
    if (!Number.isInteger(product.amountJpy) || product.amountJpy <= 0) {
      throw new Error('amountJpy must be a positive integer (JPY is zero-decimal)');
    }
    params.line_items = [
      {
        price_data: {
          currency: 'jpy',
          unit_amount: product.amountJpy,
          product_data: { name: product.name },
        },
        quantity: 1,
      },
    ];
  }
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

const DESCRIPTOR_RE = /^[A-Za-z0-9 .\-]{2,22}$/;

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
  return { ok: !findings.some((f) => f.severity === 'major'), findings };
}
