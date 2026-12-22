// 法対応文書ジェネレータ：特商法表記（通常 / 省略方式）・利用規約（AI 時代条項）・プライバシーポリシー
//
// 設計根拠（1 次 source・2026-06 時点）：
//   - 特商法 通信販売の表示事項と省略可否 = 消費者庁「通信販売」ガイド表
//     （氏名・住所・電話は「請求があれば遅滞なく開示」措置 + その旨の表示で省略可。
//       返品特約・動作環境・申込期間の定め・継続契約条件・販売価格等は省略不可）
//   - 個人事業主の氏名は戸籍上の氏名 or 商業登記簿の商号（屋号のみ不可）→ 省略方式選択時は表示自体を省略し請求時開示
//   - 記載漏れは checklist.js が機械検証する（検査項目の出典も同ファイルに記載）
//
// 注意：本テンプレートは一般的な雛形であり、法的助言ではない。

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 事業者情報の表示方式。未指定は「請求があれば開示」（on_request）
export const disclosureModeOf = (seller) => seller?.disclosureMode ?? 'on_request';

// 販売条件の文言。特商法表記のページと、支払い直前の画面で同じものを使う（食い違いを作らない）
function salesTerms(cfg) {
  const konbini = Boolean(cfg.enableKonbini);
  const sub = cfg.subscription;
  return {
    payMethods: cfg.sales?.payMethods ?? ['クレジットカード（Stripe）', ...(konbini ? ['コンビニ決済（Stripe）'] : [])],
    payTiming:
      cfg.sales?.payTiming ??
      (konbini
        ? 'クレジットカードは購入手続き時にお支払いが確定します。コンビニ決済は、購入手続きの画面に表示される期限までに店頭でお支払いください'
        : '購入手続き時にお支払いが確定します'),
    deliveryTiming: cfg.sales?.deliveryTiming ?? '決済完了後、即時にダウンロード提供します',
    refundPolicy:
      cfg.refund?.policy ??
      'デジタル商品の性質上、お客様都合による購入後の返金・キャンセルは原則お受けできません。ファイルの破損・重複購入など当方起因の不具合は、購入から 30 日以内にご連絡ください。確認のうえ再提供または返金で対応します。',
    subscription: sub
      ? `${sub.renewal ?? '契約は毎月自動更新されます'}。解約は${sub.cancelDeadline ?? '次回更新日の 24 時間前まで'}に${sub.cancelMethod ?? '所定の解約手続き'}にて行ってください。期限を過ぎた場合、次回分の料金が発生します。`
      : null,
  };
}

function page(title, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body { font-family: "Noto Sans JP", "Hiragino Sans", "Yu Gothic", sans-serif; max-width: 760px; margin: 2rem auto; padding: 0 1rem; color: #222; line-height: 1.8; }
  h1 { font-size: 1.5rem; } h2 { font-size: 1.1rem; margin-top: 2rem; border-left: 4px solid #345; padding-left: .6rem; }
  table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #aaa; padding: .6rem; text-align: left; vertical-align: top; font-size: .95rem; }
  th { width: 30%; background: #f5f7f9; }
</style></head><body>
<h1>${esc(title)}</h1>
${bodyHtml}
</body></html>`;
}

export function tokushoHtml(cfg) {
  const s = cfg.seller;
  const mode = disclosureModeOf(s);
  const onRequest = mode === 'on_request';
  const substitute = mode === 'platform_substitute';
  const pf = cfg.platform;
  const disclose = `ご請求があれば遅滞なく開示します。開示をご希望の場合は ${esc(cfg.contactEmail)} までご請求ください。`;
  const terms = salesTerms(cfg);
  // 氏名/住所/電話の表示方式を disclosureMode で切替える（消費者庁「通信販売広告Q&A」準拠）：
  //   full                … 事業者の氏名/住所/電話をそのまま表示
  //   on_request          … 3項目とも省略し「請求があれば遅滞なく開示」（Q15/Q17）
  //   platform_substitute … 住所/電話を運営事業者（PF/バーチャルオフィス）の連絡先で代替表示（Q18）。
  //                         氏名は商号があれば表示、無ければ請求時開示にフォールバック。
  const nameCell = mode === 'full' ? esc(s.legalName)
    : substitute ? (s.legalName ? esc(s.legalName) : disclose)
    : disclose;
  const addrCell = mode === 'full' ? esc(s.address ?? '')
    : substitute ? esc(pf?.address ?? '')
    : disclose;
  const phoneCell = mode === 'full' ? esc(s.phone ?? '')
    : substitute ? esc(pf?.phone ?? '')
    : disclose;
  const rows = [
    ['販売業者', nameCell],
    ['所在地', addrCell],
    ['電話番号', phoneCell],
    ...(s.responsiblePerson ? [['運営統括責任者', esc(s.responsiblePerson)]] : []),
    ['メールアドレス', esc(cfg.contactEmail)],
    ['販売 URL', esc(cfg.siteUrl)],
    ['販売価格', '各商品ページに税込価格で表示します。表示価格には消費税が含まれます（消費税は販売価格に内包され、領収書に税率ごとの内訳を記載します）。'],
    ['販売価格以外でお客様に発生する金銭', 'インターネット接続に必要な通信料金（お客様のご負担）。当方への追加料金はありません。'],
    ['お支払い方法', esc(terms.payMethods.join(' / '))],
    ['お支払い時期', `${esc(terms.payTiming)}（一括前払い）。`],
    ['商品の引渡時期', esc(terms.deliveryTiming)],
    ['返品・キャンセルについて（返品特約）', esc(terms.refundPolicy)],
    ['動作環境', esc((cfg.environment ?? ['モダンブラウザ（Chrome / Edge / Safari 最新版）']).join(' / '))],
    ['申込みの期間', '特別な定めがある場合を除き、申込期間の制限はありません（期間限定販売の場合は商品ページに明示します）。'],
  ];
  if (terms.subscription) rows.push(['継続課金（サブスクリプション）の条件', esc(terms.subscription)]);
  const body = `
<p>本表記は特定商取引法（通信販売）に基づくものです。</p>
<table>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join('\n')}</table>
${onRequest ? `<p>※ 販売業者の氏名（名称）・住所・電話番号は、特定商取引法の規定に基づき、お客様からのご請求があった場合に遅滞なく電子メール等で開示する方式を採用しています。</p>` : ''}
${substitute ? `<p>※ 所在地および電話番号は、特定商取引法に基づく運用（消費者庁「通信販売広告Q&A」Q18）に従い、本サービスの運営事業者（${esc(pf?.operatorName ?? '')}）の連絡先を代替表示しています。運営事業者は販売業者の現住所および本人名義の電話番号を把握しており、販売業者と確実に連絡が取れる状態を維持しています。${s.legalName ? '' : '販売業者の氏名（名称）、'}販売業者本人の連絡先について開示のご請求があった場合は、${esc(cfg.contactEmail)} 宛のご連絡により遅滞なく開示します。</p>` : ''}`;
  return page('特定商取引法に基づく表記', body);
}

// 支払い直前の画面（Stripe Checkout の支払いボタンの上）に出す文面。
// 特商法 第 12 条の 6 は、申込みの最終確認画面に 6 事項（分量・価格・支払時期と方法・引渡時期・申込期間・
// 撤回と解除）の表示を求めている。数量・価格・支払方法は Checkout が表示するので、残りをここで補う。
// https://support.stripe.com/questions/jp-specified-commercial-transactions-act
const CONFIRMATION_MAX = 1200; // Checkout の custom_text の上限

export function confirmationText(cfg, { subscription = false, legalUrl }) {
  const terms = salesTerms(cfg);
  const sentence = (s) => (/[。.!！]$/.test(s) ? s : `${s}。`);
  const link = `[特定商取引法に基づく表記](${legalUrl})`;
  const build = (refund) =>
    [
      `お支払い時期：${sentence(subscription ? '初回は購入手続き時、2 回目以降は更新のたびにお支払いが確定します' : terms.payTiming)}`,
      `引渡時期：${sentence(terms.deliveryTiming)}`,
      subscription && terms.subscription && `契約条件：${terms.subscription}`,
      `返品・キャンセル：${refund}`,
      `詳しくは、${link}をご確認ください。`,
    ]
      .filter(Boolean)
      .join('\n\n');
  // 長くて収まらない条件は、参照先を明示する形にする（消費者庁のガイドラインが認める表示方法）
  return [
    build(sentence(terms.refundPolicy)),
    build('条件と方法は、下記の表記に記載しています。'),
    `お支払い時期・引渡時期・返品とキャンセルの条件は、${link}に記載しています。お支払いの前にご確認ください。`,
  ].find((text) => text.length <= CONFIRMATION_MAX);
}

export function termsHtml(cfg) {
  const ai = cfg.ai ?? {};
  const sub = cfg.subscription;
  const providers = (ai.providers ?? []).join('、');
  const sections = [];
  sections.push(`<h2>第1条（適用）</h2><p>本規約は、${esc(cfg.brandName)}（以下「当方」）が ${esc(cfg.siteUrl)} で提供するデジタル商品・サービス（以下「本サービス」）の利用条件を定めるものです。購入手続きをもって本規約に同意したものとみなします。</p>`);
  sections.push(`<h2>第2条（購入と提供）</h2><p>商品は決済完了後にダウンロード提供またはライセンスキー発行により提供されます。提供時期・動作環境は「特定商取引法に基づく表記」に記載のとおりです。</p>`);
  sections.push(`<h2>第3条（料金および支払）</h2><p>料金は各商品ページに税込で表示します。買い切り商品は<strong>一括前払い</strong>です。${
    sub
      ? `サブスクリプションは${esc(sub.renewal ?? '毎月自動更新')}され、各更新時に当該期間の料金が発生します。解約は${esc(sub.cancelDeadline ?? '次回更新日の 24 時間前まで')}に行う必要があり、期限後の解約は次回更新日から効力を生じます。日割り返金は行いません。`
      : ''
  }決済は Stripe, Inc. の決済システムを利用し、当方はお客様のカード情報を保持しません。</p>`);
  sections.push(`<h2>第4条（知的財産権・AI 生成物）</h2><p>本サービスを構成するコンテンツの知的財産権は当方または正当な権利者に帰属します。${
    ai.generatedContent
      ? '本サービスのコンテンツには AI（生成系モデル）を用いて制作した部分が含まれます。AI を用いて生成した成果物について、当方はお客様に対し、購入目的の範囲での利用を許諾します（再配布・再販売は禁止します）。'
      : ''
  }</p>`);
  if (ai.usesExternalAI) {
    sections.push(`<h2>第5条（外部 AI サービスへの送信）</h2><p>本サービスの機能提供にあたり、お客様が入力した情報の一部を外部 AI サービス（${esc(providers || '外部 AI 事業者')}）に送信して処理する場合があります。お客様は、本規約への同意をもって、外部 AI サービスへの当該情報の送信および処理に同意したものとします。送信先での取扱いは各事業者のポリシーに従います。機微情報・他者の個人情報の入力はお控えください。</p>`);
    sections.push(`<h2>第6条（AI 出力に関する免責）</h2><p>AI を用いた機能の出力は、その正確性・完全性・特定目的適合性を保証しません。出力内容に基づく判断・行動はお客様の責任で行ってください。当方は AI 出力に起因する損害について、故意または重過失による場合を除き責任を負いません。</p>`);
  }
  sections.push(`<h2>第7条（禁止事項）</h2><p>法令違反、第三者の権利侵害、本サービスの再配布・再販売、リバースエンジニアリング（法令で認められる場合を除く）、不正アクセス、ライセンスキーの共有・転売を禁止します。</p>`);
  sections.push(`<h2>第8条（提供の停止・中断と料金の取扱い）</h2><p>システム保守・障害・不可抗力により本サービスの提供を一時停止することがあります。当方の責に帰すべき事由により<strong>連続 7 日以上</strong>サービスを利用できない場合、サブスクリプションについては当該期間に対応する料金を日割りで減額または返金します。買い切り商品で提供自体が不能となった場合は当該商品代金を返金します。</p>`);
  sections.push(`<h2>第9条（規約の変更）</h2><p>当方は、本規約を変更する場合、効力発生日の <strong>14 日前まで</strong>に本サイト上での掲示および登録メールアドレスへの通知により周知します。変更後に本サービスの利用を継続した場合、変更に同意したものとみなします。重要な変更（料金改定等）は効力発生日を明示します。</p>`);
  sections.push(`<h2>第10条（免責・損害賠償の上限）</h2><p>当方の損害賠償責任は、故意または重過失による場合を除き、お客様が直近 12 か月間に当方に支払った金額を上限とします。</p>`);
  sections.push(`<h2>第11条（準拠法・管轄）</h2><p>本規約は日本法に準拠し、本サービスに関する紛争は当方所在地を管轄する地方裁判所を第一審の専属的合意管轄裁判所とします。</p>`);
  return page(`${cfg.brandName} 利用規約`, sections.join('\n'));
}

export function privacyHtml(cfg) {
  const ai = cfg.ai ?? {};
  const p = cfg.privacy ?? {};
  const analytics = Boolean(cfg.analytics?.googleAnalytics);
  const collected = [
    ...(p.collected ?? [
      'メールアドレス（購入時）',
      '決済情報（Stripe, Inc. が処理します。当方はカード番号にアクセスしません）',
      'アクセスログ（IP アドレス・閲覧日時等）',
    ]),
    ...(analytics ? ['アクセス解析情報（Cookie 等の識別子・閲覧したページ・ご利用の端末やブラウザの種類等）'] : []),
  ];
  const sections = [];
  const add = (title, body) => sections.push(`<h2>${sections.length + 1}. ${title}</h2>${body}`);
  add('取得する情報', `<ul>${collected.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`);
  add('利用目的', `<p>商品の提供・ライセンス管理、お問い合わせ対応、法令に基づく帳簿書類の作成・保存、不正利用の防止${analytics ? '、サイトの利用状況の把握と改善' : ''}のために利用します。</p>`);
  add('外部送信・第三者提供', `<p>決済処理のため Stripe, Inc. に決済関連情報が送信されます。${
    ai.usesExternalAI
      ? `また、機能提供のため入力情報の一部を外部 AI サービス（${esc((ai.providers ?? []).join('、') || '外部 AI 事業者')}）に送信して処理する場合があります。送信される情報の範囲は機能の提供に必要な最小限とします。`
      : ''
  }法令に基づく場合を除き、本人の同意なく第三者に個人情報を提供しません。</p>`);
  if (analytics) {
    // Google アナリティクスの利用規約（第 7 条）が、Cookie の利用・解析サービスの利用・データの扱いの開示を求めている
    add('アクセス解析（Google アナリティクス）', `<p>本サイトは、利用状況を把握するために Google LLC の Google アナリティクスを利用しています。Google アナリティクスは Cookie 等の識別子を使って閲覧情報を収集し、収集した情報は Google に送信されます。Google による情報の収集と処理については <a href="https://policies.google.com/technologies/partner-sites">https://policies.google.com/technologies/partner-sites</a> をご覧ください。<a href="https://tools.google.com/dlpage/gaoptout">Google アナリティクス オプトアウト アドオン</a>をブラウザに追加すると、この収集を停止できます。</p>`);
  }
  add('保存期間', `<p>${esc(p.retention ?? '取引記録は法令で定める帳簿書類の保存期間（原則 7 年間）保存し、期間経過後は遅滞なく削除します。')}</p>`);
  add('安全管理', '<p>通信の暗号化（TLS）、アクセス制御、秘密情報の最小化により情報を保護します。</p>');
  add('未成年者の利用', '<p>16 歳未満の方は、保護者の同意を得たうえでご利用ください。</p>');
  add('開示・訂正・削除の請求', `<p>ご本人からの開示・訂正・利用停止・削除のご請求は ${esc(cfg.contactEmail)} で受け付け、本人確認のうえ法令に従い遅滞なく対応します。</p>`);
  add('改定', '<p>本ポリシーを変更する場合は、本ページで告知します。重要な変更は利用規約と同様の方法で通知します。</p>');
  return page(`${cfg.brandName} プライバシーポリシー`, sections.join('\n'));
}

export function generateLegalDocs(cfg) {
  for (const k of ['brandName', 'siteUrl', 'contactEmail']) {
    if (!cfg?.[k]) throw new Error(`config.${k} は必須です`);
  }
  if (!cfg.seller) throw new Error('config.seller は必須です');
  const VALID_MODES = ['full', 'on_request', 'platform_substitute'];
  const mode = disclosureModeOf(cfg.seller);
  if (!VALID_MODES.includes(mode)) {
    throw new Error(`seller.disclosureMode は ${VALID_MODES.join(' / ')} のいずれかです（受領: ${JSON.stringify(cfg.seller.disclosureMode)}）`);
  }
  if (mode === 'full') {
    for (const k of ['legalName', 'address', 'phone']) {
      if (!cfg.seller[k]) throw new Error(`disclosureMode=full では seller.${k} が必須です（氏名は戸籍上の氏名 or 商業登記簿の商号。屋号のみは不可）`);
    }
  } else if (mode === 'platform_substitute') {
    // Q18 の代替表示は個人事業者向けの運用（法人は対象外）
    if (cfg.seller.entityType === 'corporation') {
      throw new Error('disclosureMode=platform_substitute は個人事業者向けの運用です（消費者庁Q&A Q18）。法人は disclosureMode=full 等を使用してください');
    }
    if (!cfg.platform) throw new Error('disclosureMode=platform_substitute では config.platform が必須です（運営事業者の連絡先を代替表示します・消費者庁Q&A Q18）');
    for (const k of ['operatorName', 'address', 'phone']) {
      if (!cfg.platform[k]) throw new Error(`disclosureMode=platform_substitute では platform.${k} が必須です（PF/バーチャルオフィス運営事業者の連絡先）`);
    }
  }
  return {
    tokusho: tokushoHtml(cfg),
    terms: termsHtml(cfg),
    privacy: privacyHtml(cfg),
  };
}
