// 機械コンプライアンスチェック
// 生成した 3 文書（特商法表記・利用規約・プライバシーポリシー）に、必要な記載が揃っているかを検査する。
// 検査項目の出典：
//   - T1〜T6 / P1〜P5 / K1〜K3：Stripe の審査に落ちた個人開発者が、自分の文書を見直して見つけた不備の公開記録
//     （https://zero-webcreate.com/legal-guide/）。Stripe が指摘した項目の一覧ではなく、当人の自己点検の結果
//   - K4〜K8：特定商取引法の表示事項のうち、デジタル商品の販売で欠かせないもの
//     （消費者庁 特定商取引法ガイド https://www.no-trouble.caa.go.jp/what/mailorder/）
//   - K9：Stripe が特商法表記のページに求めている項目
//     （https://support.stripe.com/questions/how-to-create-and-display-a-commerce-disclosure-page）
//   - P6：Google アナリティクスの利用規約（第 7 条）が求める開示
//     （https://marketingplatform.google.com/about/analytics/terms/jp/）
// 「記載を欠いた文書は必ず検出される」ことは、項目ごとの負変異テスト（test/legal.test.js）で保証する。
//
// severity: major = 公開ブロック級 / minor = 改善推奨 / warn = 注意喚起

import { lintSellerConfig } from '../src/checkout.js';
import { disclosureModeOf, esc } from './templates.js';

const CHECKS = [
  // ---- 利用規約 ----
  {
    id: 'T1_AI_DISCLAIMER',
    target: 'terms',
    severity: 'major',
    appliesIf: (cfg) => Boolean(cfg.ai?.usesExternalAI), // AI 機能を持つ商品のみ（生成物のみの場合は T4 が IP 面を担保）
    test: (html) => /AI[^。]{0,40}(出力|生成)[^。]{0,80}(保証しません|保証するものではありません)/.test(html),
    message: 'AI 出力の正確性を保証しない旨の免責条項がありません',
  },
  {
    id: 'T2_EXTERNAL_AI_CONSENT',
    target: 'terms',
    severity: 'major',
    appliesIf: (cfg) => cfg.ai?.usesExternalAI,
    test: (html) => /外部\s*AI[^。]{0,60}送信[^。]{0,120}同意/.test(html),
    message: '外部 AI サービスへのデータ送信に対する同意条項がありません',
  },
  {
    id: 'T3_SUBSCRIPTION_DETAIL',
    target: 'terms',
    severity: 'major',
    appliesIf: (cfg) => Boolean(cfg.subscription),
    test: (html) => /自動更新/.test(html) && /解約/.test(html) && /(日割り|返金)/.test(html),
    message: 'サブスクリプション条項が不足しています（自動更新・解約・返金の取扱い）',
  },
  {
    id: 'T4_AI_IP_RIGHTS',
    target: 'terms',
    severity: 'major',
    appliesIf: (cfg) => cfg.ai?.generatedContent,
    test: (html) => /AI[^。]{0,60}生成[^。]{0,80}(帰属|許諾)/.test(html),
    message: 'AI 生成物の知的財産権の帰属・利用許諾の記載がありません',
  },
  {
    id: 'T5_SUSPENSION_FEES',
    target: 'terms',
    severity: 'major',
    test: (html) => /(停止|中断)[^。]{0,120}料金[^。]{0,120}(返金|減額|取扱い)/.test(html),
    message: 'サービス提供停止時の料金の取扱いの記載がありません',
  },
  {
    id: 'T6_CHANGE_NOTICE',
    target: 'terms',
    severity: 'major',
    test: (html) => /規約[^。]{0,30}変更[^。]{0,160}(日前|通知|周知)/.test(html),
    message: '規約変更時の事前通知方法・効力発生の記載がありません',
  },
  // ---- プライバシーポリシー ----
  {
    id: 'P1_AI_PROCESSING_TRANSPARENCY',
    target: 'privacy',
    severity: 'major',
    appliesIf: (cfg) => cfg.ai?.usesExternalAI,
    test: (html) => /外部\s*AI[^。]{0,80}送信/.test(html),
    message: '外部 AI でのデータ処理についての透明性記載がありません',
  },
  {
    id: 'P2_COLLECTED_SPECIFICITY',
    target: 'privacy',
    severity: 'major',
    test: (html) => /メールアドレス/.test(html) && /決済/.test(html),
    message: '取得する情報が具体的に列挙されていません（テンプレのまま）',
  },
  {
    id: 'P3_EXTERNAL_TRANSMISSION',
    target: 'privacy',
    severity: 'major',
    test: (html) => /Stripe/.test(html),
    message: '決済事業者等への外部送信の開示がありません',
  },
  {
    id: 'P4_RETENTION_PERIOD',
    target: 'privacy',
    severity: 'major',
    test: (html) => /(保存期間|年間保存|7\s*年)/.test(html),
    message: 'データ保持期間の記載がありません',
  },
  {
    id: 'P5_MINORS',
    target: 'privacy',
    severity: 'minor',
    test: (html) => /(16\s*歳未満|未成年)/.test(html),
    message: '未成年者の利用についての記載がありません',
  },
  {
    id: 'P6_ANALYTICS_DISCLOSURE',
    target: 'privacy',
    severity: 'major',
    appliesIf: (cfg) => Boolean(cfg.analytics?.googleAnalytics),
    test: (html) =>
      /Google アナリティクス/.test(html) && /Cookie/.test(html) && html.includes('https://policies.google.com/technologies/partner-sites'),
    message: 'Google アナリティクスの利用（Cookie・データの扱い）の開示がありません。Google アナリティクスの利用規約で開示が求められています',
  },
  // ---- 特商法表記 ----
  {
    id: 'K1_LUMP_SUM_EXPLICIT',
    target: 'tokusho',
    severity: 'major',
    test: (html) => /一括前払い/.test(html),
    message: '一括前払いであることの明示がありません',
  },
  {
    id: 'K2_TAX_MENTION',
    target: 'tokusho',
    severity: 'major',
    test: (html) => /税込/.test(html) && /消費税/.test(html),
    message: '税込価格表示と消費税についての独立した記述がありません',
  },
  {
    id: 'K3_CANCEL_DEADLINE',
    target: 'tokusho',
    severity: 'major',
    appliesIf: (cfg) => Boolean(cfg.subscription),
    test: (html) => /解約[^。]{0,60}(まで|期限)/.test(html),
    message: 'サブスクリプションの解約期限が明確に記載されていません',
  },
  {
    id: 'K4_REFUND_POLICY',
    target: 'tokusho',
    severity: 'major', // 返品特約は特商法上の省略不可項目
    test: (html) => /(返品|キャンセル|返金)/.test(html),
    message: '返品・キャンセルに関する事項（返品特約）がありません。特商法上、省略できません',
  },
  {
    id: 'K5_ENVIRONMENT',
    target: 'tokusho',
    severity: 'major', // ソフトウェア等の動作環境も省略不可項目
    test: (html) => /動作環境/.test(html),
    message: 'デジタル商品の動作環境の記載がありません。特商法上、省略できません',
  },
  {
    id: 'K6_IDENTITY_OR_DISCLOSURE',
    target: 'tokusho',
    severity: 'major',
    test: (html, cfg) => {
      const mode = disclosureModeOf(cfg.seller);
      if (mode === 'on_request') return /請求があれば遅滞なく開示/.test(html);
      if (mode === 'platform_substitute') {
        // 消費者庁Q&A Q18 の代替表示要件: 運営事業者連絡先の代替表示 + 現住所/本人電話の把握 + 確実に連絡が取れる状態 + 請求時の遅滞なき開示
        return /確実に連絡が取れる状態/.test(html)
          && /現住所および本人名義の電話番号を把握/.test(html)
          && /遅滞なく/.test(html)
          && Boolean(cfg.platform?.address) && html.includes(esc(cfg.platform.address))
          && (cfg.seller?.legalName ? html.includes(esc(cfg.seller.legalName)) : /請求があれば遅滞なく開示/.test(html));
      }
      return /販売業者/.test(html) && Boolean(cfg.seller?.legalName);
    },
    message: '事業者特定情報がありません（full=氏名表示 / on_request=請求時開示の明示 / platform_substitute=消費者庁Q&A Q18 の代替表示要件）',
  },
  {
    id: 'K7_CONTACT',
    target: 'tokusho',
    severity: 'major',
    test: (html, cfg) => Boolean(cfg.contactEmail) && html.includes(cfg.contactEmail),
    message: '連絡先メールアドレスの記載がありません',
  },
  {
    id: 'K8_DELIVERY_TIMING',
    target: 'tokusho',
    severity: 'major',
    test: (html) => /引渡時期/.test(html) || /引渡し/.test(html),
    message: '商品の引渡時期の記載がありません',
  },
  {
    id: 'K9_RESPONSIBLE_PERSON',
    target: 'tokusho',
    // 法人の通信販売では法定の表示事項。個人には法律上の義務が無いが、Stripe の案内では必須とされている
    severity: (cfg) => (cfg.seller?.entityType === 'corporation' ? 'major' : 'minor'),
    test: (html) => /運営統括責任者/.test(html),
    message:
      '運営統括責任者の記載がありません。Stripe の案内では必須で、「請求があれば開示」に置き換えられる項目（氏名・住所・電話番号）に含まれていません。載せる場合は legal.seller.responsiblePerson に設定してください（個人では本名の公開になるため、自分で判断してください）',
  },
];

export function runComplianceChecklist(docs, cfg) {
  const failures = [];
  const skipped = [];
  for (const check of CHECKS) {
    if (check.appliesIf && !check.appliesIf(cfg)) {
      skipped.push(check.id);
      continue;
    }
    const html = docs[check.target];
    if (typeof html !== 'string' || !html) {
      failures.push({ id: check.id, severity: 'major', message: `${check.target} 文書がありません` });
      continue;
    }
    if (!check.test(html, cfg)) {
      const severity = typeof check.severity === 'function' ? check.severity(cfg) : check.severity;
      failures.push({ id: check.id, severity, message: check.message });
    }
  }
  // 出品設定 lint（凍結リスク等）も統合
  const lint = lintSellerConfig(cfg);
  const majors = failures.filter((f) => f.severity === 'major').concat(lint.findings.filter((f) => f.severity === 'major'));
  return {
    ok: majors.length === 0,
    failures,
    configFindings: lint.findings,
    skipped,
    summary: `major ${majors.length} / minor ${failures.filter((f) => f.severity === 'minor').length} / warn ${lint.findings.filter((f) => f.severity === 'warn').length}（skip ${skipped.length}）`,
  };
}

export const CHECK_IDS = CHECKS.map((c) => c.id);
