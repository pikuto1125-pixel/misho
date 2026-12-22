// 店の設定に対する機械チェックの結果を、人が読める文章にする（CLI と MCP で共用）
import { generateLegalDocs } from './templates.js';
import { runComplianceChecklist } from './checklist.js';
import { legalConfigFrom } from './config.js';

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
