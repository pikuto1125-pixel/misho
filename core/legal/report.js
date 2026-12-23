// 機械チェックの結果を、人が読める文章にする（CLI と MCP で共用）
import { generateLegalDocs } from './templates.js';
import { runComplianceChecklist } from './checklist.js';
import { legalConfigFrom } from './config.js';
import { SOURCES } from './disclosure.js';

// 店の設定（config.json）のチェック
export function complianceReport(config) {
  const cfg = legalConfigFrom(config);
  if (!cfg) return { ok: false, text: '🔴 config.legal がありません（特商法表記・利用規約・プライバシーポリシーの無い店は起動できません）' };
  let result;
  try {
    result = runComplianceChecklist(generateLegalDocs(cfg), cfg);
  } catch (err) {
    return { ok: false, text: `🔴 法表記を生成できません: ${err.message}` };
  }
  const lines = [
    result.ok ? '✅ コンプライアンスチェック合格' : '🔴 不合格（major が残っている間、店は起動しません）',
    `内訳: ${result.summary}`,
    ...[...result.failures, ...result.configFindings].map((f) => `- [${f.severity}] ${f.id}: ${f.message}`),
  ];
  return { ok: result.ok, text: lines.join('\n') };
}

// 公開中の特商法表記のページのチェック（checkDisclosure / checkSite の結果）
export function disclosureReport({ items, title, url, from, host, stripe = true }) {
  const of = (status) => items.filter((i) => i.status === status);
  const wants = (i) => `（${i.by.map((k) => SOURCES[k].name).join('・')}）`;
  const section = (heading, list, line) => (list.length ? [`${heading} ${list.length} 件`, ...list.map(line), ''] : []);
  return [
    [title, url].filter(Boolean).join('\n'),
    ...(from ? [`（${from} からリンクをたどりました）`] : []),
    ...(stripe ? [] : [`（${host ? `${host} の店のページなので、` : ''}Stripe だけが求める項目は調べていません）`]),
    '',
    ...section('❌ 見つからない', of('missing'), (i) => `  ${i.name}${wants(i)}\n    ${i.note}\n    書くこと: ${i.how}`),
    ...section('⚠️ 確認が必要', of('review'), (i) => `  ${i.name}${wants(i)}\n    ${i.note}`),
    ...section('✅ 書いてある', of('ok'), (i) => `  ${i.name}${i.note ? ` … ${i.note}` : ''}`),
    ...section('➖ 当てはまる場合だけ必要', of('na'), (i) => `  ${i.name} … ${i.note}`),
    '書いてあるかどうかを機械で見た結果です。内容が事実か、条件が適法かは判断していません。',
    ...[...new Set(items.flatMap((i) => i.by))].map((k) => `  ${SOURCES[k].name}: ${SOURCES[k].url}`),
  ].join('\n');
}
