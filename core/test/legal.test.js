// 法対応ジェネレータの機械検証
// 核心 = 負変異テスト：実在した審査不備 13 パターン（+法定省略不可項目）を 1 つずつ文書から欠落させ、
// チェックリストが「全パターンを確実に検出する」ことを固定する（盲採点ゲートの応用）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateLegalDocs } from '../legal/templates.js';
import { runComplianceChecklist } from '../legal/checklist.js';

const GOLDEN = {
  brandName: 'AI Hack Lab',
  siteUrl: 'https://ai-hack-lab.com',
  contactEmail: 'contact@ai-hack-lab.example',
  descriptorSuffix: 'AIHACKLAB',
  seller: { disclosureMode: 'on_request', invoice: { qualified: false } },
  environment: ['モダンブラウザ（Chrome / Edge / Safari 最新版）', 'PDF 閲覧環境'],
  subscription: {
    renewal: '契約は毎月自動更新されます',
    cancelDeadline: '次回更新日の 24 時間前まで',
    cancelMethod: 'メールでの解約手続き',
  },
  ai: { usesExternalAI: true, providers: ['Anthropic Claude API'], generatedContent: true },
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
  ['K1_LUMP_SUM_EXPLICIT', 'tokusho', (h) => h.replaceAll('一括前払い', '前払い')],
  ['K2_TAX_MENTION', 'tokusho', (h) => h.replaceAll('消費税', '税')],
  ['K3_CANCEL_DEADLINE', 'tokusho', (h) => h.replace(/解約[^。]*。/g, '')],
  ['K4_REFUND_POLICY', 'tokusho', (h) => h.replaceAll('返品', '').replaceAll('キャンセル', '').replaceAll('返金', '対応')],
  ['K5_ENVIRONMENT', 'tokusho', (h) => h.replaceAll('動作環境', '推奨環境')],
  ['K6_IDENTITY_OR_DISCLOSURE', 'tokusho', (h) => h.replaceAll('請求があれば遅滞なく開示', 'お問い合わせください')],
  ['K7_CONTACT', 'tokusho', (h) => h.replaceAll(GOLDEN.contactEmail, '***')],
  ['K8_DELIVERY_TIMING', 'tokusho', (h) => h.replaceAll('引渡時期', '提供時期').replaceAll('引渡し', '提供')],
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

test('文書自体の欠落も major 検出', () => {
  const docs = generateLegalDocs(GOLDEN);
  delete docs.tokusho;
  const r = runComplianceChecklist(docs, GOLDEN);
  assert.equal(r.ok, false);
});

// ---- 適用条件（skip）と disclosure 方式 ----

test('AI なし・サブスクなしの設定では該当チェックが skip され、それでも通過する', () => {
  const cfg = { ...GOLDEN, ai: undefined, subscription: undefined };
  const docs = generateLegalDocs(cfg);
  const r = runComplianceChecklist(docs, cfg);
  assert.equal(r.ok, true, JSON.stringify(r.failures));
  for (const id of ['T1_AI_DISCLAIMER', 'T2_EXTERNAL_AI_CONSENT', 'T3_SUBSCRIPTION_DETAIL', 'T4_AI_IP_RIGHTS', 'P1_AI_PROCESSING_TRANSPARENCY', 'K3_CANCEL_DEADLINE']) {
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

test('省略方式では戸籍氏名を文書に出さない（プライバシー保護の本懐）', () => {
  const docs = generateLegalDocs({ ...GOLDEN, seller: { ...GOLDEN.seller, legalName: '山田 太郎' } });
  assert.ok(!docs.tokusho.includes('山田 太郎'));
  assert.ok(docs.tokusho.includes('請求があれば遅滞なく開示'));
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
