// 法対応ジェネレータの機械検証
// 核心 = 負変異テスト：検査項目を 1 つずつ文書から欠落させ、チェックリストが必ず検出することを固定する。
// 検査項目と負変異は 1 対 1（下の「全項目に負変異がある」テストで、項目だけ増える事故も防ぐ）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmationText, generateLegalDocs } from '../legal/templates.js';
import { runComplianceChecklist, CHECK_IDS } from '../legal/checklist.js';
import { legalConfigFrom } from '../legal/config.js';

const GOLDEN = {
  brandName: 'AI Hack Lab',
  siteUrl: 'https://ai-hack-lab.com',
  contactEmail: 'contact@ai-hack-lab.example',
  descriptorSuffix: 'AIHACKLAB',
  seller: { disclosureMode: 'on_request', responsiblePerson: '見本 太郎', invoice: { qualified: false } },
  environment: ['モダンブラウザ（Chrome / Edge / Safari 最新版）', 'PDF 閲覧環境'],
  subscription: {
    renewal: '契約は毎月自動更新されます',
    cancelDeadline: '次回更新日の 24 時間前まで',
    cancelMethod: 'メールでの解約手続き',
  },
  ai: { usesExternalAI: true, providers: ['Anthropic Claude API'], generatedContent: true },
  analytics: { googleAnalytics: true },
  products: { kit: { name: 'WEBテスト解法の型キット', amountJpy: 1500 } },
};

test('golden 設定：major 0・skip 0 で全チェック通過', () => {
  const docs = generateLegalDocs(GOLDEN);
  const r = runComplianceChecklist(docs, GOLDEN);
  assert.deepEqual(r.failures, [], JSON.stringify(r.failures, null, 2));
  assert.equal(r.ok, true);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.configFindings, []);
});

// ---- 負変異：各不備パターンが必ず検出されること ----

const MUTATIONS = [
  ['T1_AI_DISCLAIMER', 'terms', (h) => h.replace(/<h2>第6条[\s\S]*?<\/p>/, '')],
  ['T2_EXTERNAL_AI_CONSENT', 'terms', (h) => h.replace(/<h2>第5条[\s\S]*?<\/p>/, '')],
  ['T3_SUBSCRIPTION_DETAIL', 'terms', (h) => h.replaceAll('自動更新', '更新')],
  ['T4_AI_IP_RIGHTS', 'terms', (h) => h.replace(/<h2>第4条[\s\S]*?<\/p>/, '')],
  ['T5_SUSPENSION_FEES', 'terms', (h) => h.replace(/<h2>第8条[\s\S]*?<\/p>/, '')],
  ['T6_CHANGE_NOTICE', 'terms', (h) => h.replace(/<h2>第9条[\s\S]*?<\/p>/, '')],
  ['P1_AI_PROCESSING_TRANSPARENCY', 'privacy', (h) => h.replace(/外部\s*AI/g, '外部サービス')],
  ['P2_COLLECTED_SPECIFICITY', 'privacy', (h) => h.replaceAll('メールアドレス', '連絡先')],
  ['P3_EXTERNAL_TRANSMISSION', 'privacy', (h) => h.replaceAll('Stripe', '決済代行社')],
  ['P4_RETENTION_PERIOD', 'privacy', (h) => h.replace(/保存期間/g, '期間').replace(/7\s*年/g, '長期')],
  ['P5_MINORS', 'privacy', (h) => h.replace(/16\s*歳未満/g, 'お子様').replace(/未成年/g, 'お子様')],
  ['P6_ANALYTICS_DISCLOSURE', 'privacy', (h) => h.replaceAll('Google アナリティクス', 'アクセス解析')],
  ['K1_LUMP_SUM_EXPLICIT', 'tokusho', (h) => h.replaceAll('一括前払い', '前払い')],
  ['K2_TAX_MENTION', 'tokusho', (h) => h.replaceAll('消費税', '税')],
  ['K3_CANCEL_DEADLINE', 'tokusho', (h) => h.replace(/解約[^。]*。/g, '')],
  ['K4_REFUND_POLICY', 'tokusho', (h) => h.replaceAll('返品', '').replaceAll('キャンセル', '').replaceAll('返金', '対応')],
  ['K5_ENVIRONMENT', 'tokusho', (h) => h.replaceAll('動作環境', '推奨環境')],
  ['K6_IDENTITY_OR_DISCLOSURE', 'tokusho', (h) => h.replaceAll('請求があれば遅滞なく開示', 'お問い合わせください')],
  ['K7_CONTACT', 'tokusho', (h) => h.replaceAll(GOLDEN.contactEmail, '***')],
  ['K8_DELIVERY_TIMING', 'tokusho', (h) => h.replaceAll('引渡時期', '提供時期').replaceAll('引渡し', '提供')],
  ['K9_RESPONSIBLE_PERSON', 'tokusho', (h) => h.replaceAll('運営統括責任者', '担当')],
];

for (const [checkId, target, mutate] of MUTATIONS) {
  test(`負変異 ${checkId}：${target} から該当記載を欠落させると必ず検出される`, () => {
    const docs = generateLegalDocs(GOLDEN);
    docs[target] = mutate(docs[target]);
    const r = runComplianceChecklist(docs, GOLDEN);
    assert.ok(
      r.failures.some((f) => f.id === checkId),
      `${checkId} が検出されない。failures=${JSON.stringify(r.failures.map((f) => f.id))}`
    );
  });
}

test('全項目に負変異がある（検査だけ増えて、検出できることの証明が無い状態を作らない）', () => {
  assert.deepEqual(MUTATIONS.map(([id]) => id).sort(), [...CHECK_IDS].sort());
});

test('文書自体の欠落も major 検出', () => {
  const docs = generateLegalDocs(GOLDEN);
  delete docs.tokusho;
  const r = runComplianceChecklist(docs, GOLDEN);
  assert.equal(r.ok, false);
});

// ---- 適用条件（skip）と disclosure 方式 ----

test('AI なし・サブスクなし・アクセス解析なしの設定では該当チェックが skip され、それでも通過する', () => {
  const cfg = { ...GOLDEN, ai: undefined, subscription: undefined, analytics: undefined };
  const docs = generateLegalDocs(cfg);
  const r = runComplianceChecklist(docs, cfg);
  assert.equal(r.ok, true, JSON.stringify(r.failures));
  for (const id of ['P6_ANALYTICS_DISCLOSURE', 'T1_AI_DISCLAIMER', 'T2_EXTERNAL_AI_CONSENT', 'T3_SUBSCRIPTION_DETAIL', 'T4_AI_IP_RIGHTS', 'P1_AI_PROCESSING_TRANSPARENCY', 'K3_CANCEL_DEADLINE']) {
    assert.ok(r.skipped.includes(id), `${id} should be skipped`);
  }
});

test('disclosureMode=full：事業者情報を表に出し、欠落は生成時に拒否', () => {
  const full = {
    ...GOLDEN,
    seller: { disclosureMode: 'full', legalName: '山田 太郎', address: '東京都千代田区1-1-1', phone: '050-1234-5678', invoice: { qualified: false } },
  };
  const docs = generateLegalDocs(full);
  assert.ok(docs.tokusho.includes('山田 太郎'));
  assert.equal(runComplianceChecklist(docs, full).ok, true);

  const missing = { ...full, seller: { ...full.seller, address: undefined } };
  assert.throws(() => generateLegalDocs(missing), /seller\.address/);
});

test('disclosureMode 未指定は請求時開示（on_request）として扱い、そのまま検査を通る', () => {
  const { disclosureMode, ...seller } = GOLDEN.seller;
  const cfg = { ...GOLDEN, seller };
  const docs = generateLegalDocs(cfg);
  assert.equal(docs.tokusho, generateLegalDocs(GOLDEN).tokusho);
  const r = runComplianceChecklist(docs, cfg);
  assert.equal(r.ok, true, JSON.stringify(r.failures));
});

test('アクセス解析を使わない店のプライバシーポリシーには、解析の記述を出さない', () => {
  const docs = generateLegalDocs({ ...GOLDEN, analytics: undefined });
  assert.ok(!/アナリティクス|Cookie/.test(docs.privacy));
});

test('取得情報を店が独自に書いていても、アクセス解析の開示は必ず入る', () => {
  const docs = generateLegalDocs({ ...GOLDEN, privacy: { collected: ['メールアドレス', '決済情報'] } });
  assert.ok(docs.privacy.includes('Google アナリティクス'));
  assert.ok(docs.privacy.includes('https://policies.google.com/technologies/partner-sites'));
});

test('省略方式では戸籍氏名を文書に出さない（プライバシー保護の本懐）', () => {
  const docs = generateLegalDocs({ ...GOLDEN, seller: { ...GOLDEN.seller, legalName: '山田 太郎' } });
  assert.ok(!docs.tokusho.includes('山田 太郎'));
  assert.ok(docs.tokusho.includes('請求があれば遅滞なく開示'));
});

test('運営統括責任者：本人が設定したときだけ載せる。無いときは、個人には改善推奨・法人には公開ブロック', () => {
  const check = (seller) => {
    const cfg = { ...GOLDEN, seller: { disclosureMode: 'on_request', legalName: '山田 太郎', ...seller } };
    const docs = generateLegalDocs(cfg);
    return { html: docs.tokusho, failures: runComplianceChecklist(docs, cfg).failures.map((f) => `${f.id}:${f.severity}`) };
  };
  assert.ok(check({ responsiblePerson: '見本 太郎' }).html.includes('見本 太郎'));
  const individual = check({});
  assert.ok(!individual.html.includes('山田 太郎'), '設定していない本名を勝手に載せない');
  assert.deepEqual(individual.failures, ['K9_RESPONSIBLE_PERSON:minor']);
  assert.deepEqual(check({ entityType: 'corporation' }).failures, ['K9_RESPONSIBLE_PERSON:major']);
});

test('コンビニ決済を有効にすると、支払い方法と支払い時期の表示にも反映される', () => {
  const card = generateLegalDocs(GOLDEN).tokusho;
  assert.ok(!card.includes('コンビニ'));
  const konbini = generateLegalDocs({ ...GOLDEN, enableKonbini: true }).tokusho;
  assert.match(konbini, /お支払い方法<\/th><td>[^<]*コンビニ決済/);
  assert.match(konbini, /お支払い時期<\/th><td>[^<]*コンビニ決済/);
});

// ---- 支払い直前の画面（特商法 第 12 条の 6：最終確認画面の表示）----

const LEGAL_URL = 'https://store.example.com/legal/tokusho';

test('最終確認の文面：支払時期・引渡時期・返品条件と、特商法表記へのリンクを載せる', () => {
  const text = confirmationText(GOLDEN, { legalUrl: LEGAL_URL });
  for (const s of ['お支払い時期：', '引渡時期：決済完了後、即時にダウンロード提供します。', '返品・キャンセル：', '30 日以内', `[特定商取引法に基づく表記](${LEGAL_URL})`]) {
    assert.ok(text.includes(s), s);
  }
  assert.ok(!text.includes('自動更新'), '買い切りの商品に定期課金の条件を出さない');
});

test('最終確認の文面：定期課金では、毎回の支払時期・自動更新・解約の期限と方法を載せる', () => {
  const text = confirmationText(GOLDEN, { subscription: true, legalUrl: LEGAL_URL });
  for (const s of ['2 回目以降', '自動更新', GOLDEN.subscription.cancelDeadline, GOLDEN.subscription.cancelMethod]) assert.ok(text.includes(s), s);
});

test('最終確認の文面：店が書いた条件をそのまま使い、Stripe の上限（1200 字）を超えるときは表記への案内に切り替える', () => {
  const custom = confirmationText({ ...GOLDEN, refund: { policy: '返金は購入から 7 日以内に承ります' } }, { legalUrl: LEGAL_URL });
  assert.ok(custom.includes('返品・キャンセル：返金は購入から 7 日以内に承ります。'));
  for (const over of [{ refund: { policy: 'あ'.repeat(1300) } }, { sales: { deliveryTiming: 'い'.repeat(1300) } }]) {
    const text = confirmationText({ ...GOLDEN, ...over }, { legalUrl: LEGAL_URL });
    assert.ok(text.length <= 1200);
    assert.ok(text.includes('返品') && text.includes(LEGAL_URL));
  }
});

// ---- platform_substitute（消費者庁Q&A Q18：住所/電話を運営事業者の連絡先で代替表示）----

const PSUB = {
  ...GOLDEN,
  seller: { disclosureMode: 'platform_substitute', legalName: '野鍛冶', invoice: { qualified: false } },
  platform: { operatorName: '実生（運営事業者）', address: '東京都千代田区九段南1-2-3 〇〇ビル4F', phone: '03-1234-5678' },
};

test('platform_substitute：major 0 で通過し、運営事業者の連絡先と Q18 要件文言を表示する', () => {
  const docs = generateLegalDocs(PSUB);
  const r = runComplianceChecklist(docs, PSUB);
  assert.equal(r.ok, true, JSON.stringify(r.failures));
  assert.ok(docs.tokusho.includes(PSUB.platform.address), '運営事業者の住所を代替表示する');
  assert.ok(docs.tokusho.includes(PSUB.platform.phone));
  assert.ok(/確実に連絡が取れる状態/.test(docs.tokusho));
  assert.ok(/Q18/.test(docs.tokusho));
});

test('platform_substitute：自宅住所をconfigに持たず、文書にも出さない', () => {
  assert.equal(PSUB.seller.address, undefined);
  const docs = generateLegalDocs(PSUB);
  // 代替表示は運営事業者の住所のみ。販売者の住所欄は運営事業者住所で占有される。
  assert.ok(docs.tokusho.includes(PSUB.platform.address));
});

test('platform_substitute：負変異で Q18 要件文言を欠落させると K6 が検出する', () => {
  const docs = generateLegalDocs(PSUB);
  docs.tokusho = docs.tokusho.replaceAll('確実に連絡が取れる状態', '連絡できる体制');
  const r = runComplianceChecklist(docs, PSUB);
  assert.ok(
    r.failures.some((f) => f.id === 'K6_IDENTITY_OR_DISCLOSURE'),
    `K6 未検出 failures=${JSON.stringify(r.failures.map((f) => f.id))}`
  );
});

test('platform_substitute：氏名(商号)未設定なら戸籍名を出さず請求時開示にフォールバック', () => {
  const cfg = { ...PSUB, seller: { disclosureMode: 'platform_substitute', invoice: { qualified: false } } };
  const docs = generateLegalDocs(cfg);
  assert.ok(/請求があれば遅滞なく開示/.test(docs.tokusho));
  assert.equal(runComplianceChecklist(docs, cfg).ok, true, JSON.stringify(runComplianceChecklist(docs, cfg).failures));
});

test('platform_substitute：config.platform 欠落は生成時に拒否', () => {
  assert.throws(() => generateLegalDocs({ ...PSUB, platform: undefined }), /config\.platform/);
});

// ---- 監査 SHOULD-FIX 修正の回帰固定 ----

test('platform_substitute：esc 対象文字を含む商号/住所でも K6 が誤ブロックしない（監査SF1）', () => {
  const cfg = {
    ...PSUB,
    seller: { disclosureMode: 'platform_substitute', legalName: '山田 & 田中商店', invoice: { qualified: false } },
    platform: { operatorName: '実生', address: '東京都千代田区 A&B ビル<1>', phone: '03-1234-5678' },
  };
  const docs = generateLegalDocs(cfg);
  const r = runComplianceChecklist(docs, cfg);
  assert.equal(r.ok, true, JSON.stringify(r.failures));
  assert.ok(!r.failures.some((f) => f.id === 'K6_IDENTITY_OR_DISCLOSURE'));
  assert.ok(docs.tokusho.includes('山田 &amp; 田中商店'));
});

test('platform_substitute：法人は生成時に拒否（Q18 は個人事業者向け・監査SF2）', () => {
  const cfg = { ...PSUB, seller: { ...PSUB.seller, entityType: 'corporation' } };
  assert.throws(() => generateLegalDocs(cfg), /個人事業者/);
});

test('disclosureMode 未知値は生成時に拒否（typo の silent フォールバック防止・監査SF3）', () => {
  assert.throws(() => generateLegalDocs({ ...GOLDEN, seller: { ...GOLDEN.seller, disclosureMode: 'FULL' } }), /disclosureMode/);
});

// ---- 設定 lint（凍結リスク等）の統合 ----

test('C1：¥50,000 以上の一括デジタル商品に凍結リスク warn（ブロックはしない）', () => {
  const cfg = structuredClone(GOLDEN);
  cfg.products.big = { name: '高額パック', amountJpy: 50000 };
  const r = runComplianceChecklist(generateLegalDocs(cfg), cfg);
  assert.ok(r.configFindings.some((f) => f.id === 'C1_HIGH_TICKET_FREEZE_RISK'));
  assert.equal(r.ok, true);
});

test('C2：statement descriptor 未設定は major（公開ブロック）', () => {
  const cfg = { ...GOLDEN, descriptorSuffix: undefined };
  const r = runComplianceChecklist(generateLegalDocs(cfg), cfg);
  assert.equal(r.ok, false);
  assert.ok(r.configFindings.some((f) => f.id === 'C2_DESCRIPTOR_MISSING'));
});

test('C3：適格事業者の登録番号形式不正は major', () => {
  const cfg = structuredClone(GOLDEN);
  cfg.seller.invoice = { qualified: true, registrationNumber: '1234567890123' };
  const r = runComplianceChecklist(generateLegalDocs(cfg), cfg);
  assert.equal(r.ok, false);
  assert.ok(r.configFindings.some((f) => f.id === 'C3_INVOICE_NUMBER_FORMAT'));
});

test('C4：JPY 非整数価格は major', () => {
  const cfg = structuredClone(GOLDEN);
  cfg.products.kit.amountJpy = 1500.5;
  const r = runComplianceChecklist(generateLegalDocs(cfg), cfg);
  assert.equal(r.ok, false);
  assert.ok(r.configFindings.some((f) => f.id === 'C4_JPY_NOT_INTEGER'));
});

// ---- 店の設定全体 → 検査対象の設定 ----

const STORE = {
  brandName: 'サンプル商店',
  baseUrl: 'https://store.example.com',
  descriptorSuffix: 'SAMPLE',
  products: { kit: { name: 'キット', amountJpy: 1500 } },
  legal: { contactEmail: 'contact@store.example.com', seller: { disclosureMode: 'on_request' } },
};

test('legalConfigFrom：店名・URL・明細表記・商品は、販売に使う設定からそのまま引き継ぐ', () => {
  const cfg = legalConfigFrom(STORE);
  assert.equal(cfg.brandName, 'サンプル商店');
  assert.equal(cfg.siteUrl, 'https://store.example.com');
  assert.equal(cfg.descriptorSuffix, 'SAMPLE');
  assert.deepEqual(cfg.products, STORE.products);
  assert.equal(runComplianceChecklist(generateLegalDocs(cfg), cfg).ok, true);
  assert.equal(legalConfigFrom({ ...STORE, legal: undefined }), null);
});

test('legalConfigFrom：legal 側に古い商品の写しがあっても、実際に売る商品を検査する', () => {
  const cfg = legalConfigFrom({
    ...STORE,
    products: { kit: { name: 'キット', amountJpy: 1500.5 } },
    legal: { ...STORE.legal, products: { kit: { name: 'キット', amountJpy: 1500 } } },
  });
  const r = runComplianceChecklist(generateLegalDocs(cfg), cfg);
  assert.ok(r.configFindings.some((f) => f.id === 'C4_JPY_NOT_INTEGER'));
});

test('legalConfigFrom：コンビニ決済の有無が、特商法表記の支払い方法と検査の両方に届く', () => {
  const cfg = legalConfigFrom({ ...STORE, enableKonbini: true });
  const docs = generateLegalDocs(cfg);
  assert.ok(docs.tokusho.includes('コンビニ決済'));
  assert.ok(runComplianceChecklist(docs, cfg).configFindings.some((f) => f.id === 'C11_KONBINI_DISCLOSURE'));
});

test('legalConfigFrom：計測 ID があれば、プライバシーポリシーの開示まで自動でつながる', () => {
  const cfg = legalConfigFrom({ ...STORE, storefront: { gaId: 'G-TESTID123' } });
  const docs = generateLegalDocs(cfg);
  assert.ok(docs.privacy.includes('Google アナリティクス'));
  const r = runComplianceChecklist(docs, cfg);
  assert.equal(r.ok, true);
  assert.ok(!r.skipped.includes('P6_ANALYTICS_DISCLOSURE'));
});
