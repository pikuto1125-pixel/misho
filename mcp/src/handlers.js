// MCP ツール実装（transport 非依存・テスト可能）
// 接続先 = デプロイ済み worker の管理 API（Bearer ADMIN_TOKEN）+ ローカル config と、公開中の特商法表記のページの機械チェック
import { readFile } from 'node:fs/promises';
import { checkDisclosure } from '../../core/legal/disclosure.js';
import { complianceReport, disclosureReport } from '../../core/legal/report.js';
import { checkSite } from '../../core/legal/sitecheck.js';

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
      description: 'ローカルの config.json に対して機械チェック（特商法表記・利用規約・プライバシーポリシーの記載漏れと、決済・配信の設定ミス）を実行する',
      inputSchema: { type: 'object', properties: {} },
      async run() {
        if (!configPath) throw new Error('MISHO_CONFIG（config.json への path）が未設定です');
        return complianceReport(JSON.parse(await readFile(configPath, 'utf8'))).text;
      },
    },
    {
      name: 'misho_check_page',
      description: '特商法表記のページに、特定商取引法と Stripe が求める項目が書いてあるかを調べる（Misho で作った店でなくてもよい）。url を渡すとサイトから探し、text を渡すと貼り付けた文章や HTML を調べる',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'サイトのトップページか、特商法表記のページのアドレス' },
          text: { type: 'string', description: 'ページの文章か HTML（JavaScript で表示するページなど、url で読めないとき）' },
          stripe: { type: 'boolean', description: '自分の Stripe アカウントで決済を受けているか。false にすると、Stripe だけが求める項目を外す。省くと、BASE と STORES の店のページだけ false とみなす' },
        },
      },
      async run({ url, text, stripe } = {}) {
        if (Boolean(url) === Boolean(text)) throw new Error('url か text の、どちらか一方を指定してください');
        return disclosureReport(text ? checkDisclosure(text, { stripe }) : await checkSite(url, { fetchImpl, stripe }));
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
