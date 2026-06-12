// MCP ツール実装（transport 非依存・テスト可能）
// 接続先 = デプロイ済み worker の管理 API（Bearer ADMIN_TOKEN）+ ローカル config の機械チェック
import { readFile } from 'node:fs/promises';
import { generateLegalDocs } from '../../core/legal/templates.js';
import { runComplianceChecklist } from '../../core/legal/checklist.js';

const yen = (n) => `¥${Number(n).toLocaleString('ja-JP')}`;

export function createMcpHandlers({ baseUrl, adminToken, configPath, fetchImpl = fetch }) {
  async function adminGet(path) {
    if (!baseUrl || !adminToken) {
      throw new Error('MISHO_BASE_URL / MISHO_ADMIN_TOKEN が未設定です（wrangler secret put ADMIN_TOKEN 後、環境変数で渡してください）');
    }
    const res = await fetchImpl(`${baseUrl}${path}`, { headers: { authorization: `Bearer ${adminToken}` } });
    if (!res.ok) throw new Error(`admin API error: HTTP ${res.status}`);
    return res.json();
  }

  const tools = [
    {
      name: 'misho_sales_summary',
      description: '売上サマリ（注文数・売上合計・商品別内訳）を取得する。since_days で期間を絞れる（省略時 = 全期間）',
      inputSchema: {
        type: 'object',
        properties: { since_days: { type: 'number', description: '直近 N 日間に絞る（例: 30）' } },
      },
      async run(args = {}) {
        const sinceMs = args.since_days ? Date.now() - args.since_days * 86400000 : 0;
        const s = await adminGet(`/api/admin/summary?since_ms=${sinceMs}`);
        const lines = [
          `注文 ${s.orderCount} 件 / 売上 ${yen(s.revenue)}${args.since_days ? `（直近 ${args.since_days} 日）` : '（全期間）'}`,
          ...Object.entries(s.byProduct).map(([id, p]) => `- ${p.name} (${id}): ${p.count} 件 / ${yen(p.revenue)}`),
        ];
        return lines.join('\n');
      },
    },
    {
      name: 'misho_list_orders',
      description: '直近の注文一覧（ID・商品・金額・購入者メール・日時）を取得する',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'number', description: '取得件数（既定 20・最大 200）' } },
      },
      async run(args = {}) {
        const { orders } = await adminGet(`/api/admin/orders?limit=${args.limit ?? 20}`);
        if (orders.length === 0) return '注文はまだありません。';
        return orders
          .map((o) => `${new Date(o.paidAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })} | ${o.productId} | ${yen(o.amountTotal)} | ${o.email ?? '-'} | ${o.id}`)
          .join('\n');
      },
    },
    {
      name: 'misho_compliance_check',
      description: 'ローカルの config.json に対して法対応の機械チェック（特商法/規約/プラポリ + 凍結リスク lint）を実行する',
      inputSchema: { type: 'object', properties: {} },
      async run() {
        if (!configPath) throw new Error('MISHO_CONFIG（config.json への path）が未設定です');
        const cfg = JSON.parse(await readFile(configPath, 'utf8'));
        if (!cfg.legal) return '⚠️ config.legal がありません。法表記なしでの販売は推奨しません。';
        const docs = generateLegalDocs(cfg.legal);
        const r = runComplianceChecklist(docs, cfg.legal);
        const lines = [r.ok ? '✅ コンプライアンスチェック合格' : '🔴 不合格（major 残存・公開ブロック）', `内訳: ${r.summary}`];
        for (const f of r.failures) lines.push(`- [${f.severity}] ${f.id}: ${f.message}`);
        for (const f of r.configFindings) lines.push(`- [${f.severity}] ${f.id}: ${f.message}`);
        return lines.join('\n');
      },
    },
  ];

  return {
    listTools: () => tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    async callTool(name, args) {
      const tool = tools.find((t) => t.name === name);
      if (!tool) return { content: [{ type: 'text', text: `unknown tool: ${name}` }], isError: true };
      try {
        return { content: [{ type: 'text', text: await tool.run(args) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: `エラー: ${err.message}` }], isError: true };
      }
    },
  };
}
