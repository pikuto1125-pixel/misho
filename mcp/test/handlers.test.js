import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMcpHandlers } from '../src/handlers.js';
import { handleRpc } from '../src/server.js';

const SUMMARY = {
  orderCount: 3,
  revenue: 4500,
  currency: 'jpy',
  byProduct: { kit: { count: 3, revenue: 4500, name: 'WEBテスト解法の型キット' } },
};

function fakeFetch(routes) {
  return async (url, init) => {
    assert.match(init.headers.authorization, /^Bearer tok_/);
    for (const [prefix, data] of Object.entries(routes)) {
      if (String(url).includes(prefix)) return { ok: true, json: async () => data };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

test('misho_sales_summary：管理 API を叩いて日本語サマリを返す', async () => {
  const h = createMcpHandlers({
    baseUrl: 'https://w.test',
    adminToken: 'tok_1',
    fetchImpl: fakeFetch({ '/api/admin/summary': SUMMARY }),
  });
  const r = await h.callTool('misho_sales_summary', {});
  assert.equal(r.isError, undefined);
  assert.ok(r.content[0].text.includes('注文 3 件'));
  assert.ok(r.content[0].text.includes('¥4,500'));
});

test('misho_list_orders：注文行を整形して返す', async () => {
  const h = createMcpHandlers({
    baseUrl: 'https://w.test',
    adminToken: 'tok_1',
    fetchImpl: fakeFetch({
      '/api/admin/orders': {
        orders: [{ id: 'ord_1', productId: 'kit', amountTotal: 1500, email: 'a@b.c', paidAt: 1765500000000 }],
      },
    }),
  });
  const r = await h.callTool('misho_list_orders', { limit: 5 });
  assert.ok(r.content[0].text.includes('ord_1'));
  assert.ok(r.content[0].text.includes('¥1,500'));
});

test('未設定 env では明確なエラーメッセージ（isError）', async () => {
  const h = createMcpHandlers({});
  const r = await h.callTool('misho_sales_summary', {});
  assert.equal(r.isError, true);
  assert.ok(r.content[0].text.includes('MISHO_BASE_URL'));
});

test('misho_compliance_check：golden config は合格・不備 config は major を列挙', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'misho-'));
  try {
    const legal = {
      brandName: 'AI Hack Lab',
      siteUrl: 'https://store.test',
      contactEmail: 'c@store.test',
      descriptorSuffix: 'AIHACKLAB',
      seller: { disclosureMode: 'on_request', invoice: { qualified: false } },
      ai: { usesExternalAI: false, generatedContent: false },
      products: { kit: { name: 'キット', amountJpy: 1500 } },
    };
    const okPath = join(dir, 'ok.json');
    await writeFile(okPath, JSON.stringify({ legal }), 'utf8');
    const hOk = createMcpHandlers({ configPath: okPath });
    const rOk = await hOk.callTool('misho_compliance_check', {});
    assert.ok(rOk.content[0].text.includes('✅'), rOk.content[0].text);

    const ngPath = join(dir, 'ng.json');
    await writeFile(ngPath, JSON.stringify({ legal: { ...legal, descriptorSuffix: undefined } }), 'utf8');
    const hNg = createMcpHandlers({ configPath: ngPath });
    const rNg = await hNg.callTool('misho_compliance_check', {});
    assert.ok(rNg.content[0].text.includes('🔴'));
    assert.ok(rNg.content[0].text.includes('C2_DESCRIPTOR_MISSING'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('misho_compliance_check：販売に使う商品と計測の設定まで検査する', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'misho-'));
  try {
    const path = join(dir, 'config.json');
    const config = {
      brandName: 'サンプル商店',
      baseUrl: 'https://store.test',
      descriptorSuffix: 'SAMPLE',
      products: { kit: { name: 'キット', amountJpy: 1500.5, files: [{ id: 'pdf_main' }] } },
      files: {},
      storefront: { gaId: 'G-TESTID123' },
      legal: { contactEmail: 'c@store.test', seller: { disclosureMode: 'on_request' } },
    };
    await writeFile(path, JSON.stringify(config), 'utf8');
    const { content } = await createMcpHandlers({ configPath: path }).callTool('misho_compliance_check', {});
    assert.ok(content[0].text.includes('C4_JPY_NOT_INTEGER'), content[0].text);
    assert.ok(content[0].text.includes('C10_FILE_NOT_REGISTERED'), content[0].text);
    assert.ok(!content[0].text.includes('P6_ANALYTICS_DISCLOSURE'), '計測の開示は自動で入る');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('misho_check_page：公開中のページも、貼り付けた文章も調べる', async () => {
  const page = '<title>特定商取引法に基づく表記</title><dl><dt>販売業者</dt><dd>山田花子</dd><dt>所在地</dt><dd>東京都千代田区架空町1-1</dd><dt>お支払い方法</dt><dd>クレジットカード</dd><dt>返品</dt><dd>不可</dd></dl>';
  const h = createMcpHandlers({ fetchImpl: async () => new Response(page, { headers: { 'content-type': 'text/html' } }) });
  for (const args of [{ url: 'https://shop.example/law' }, { text: page }]) {
    const { content, isError } = await h.callTool('misho_check_page', args);
    assert.ok(!isError, content[0].text);
    assert.match(content[0].text, /❌ 見つからない \d+ 件\n {2}電話番号/);
    assert.match(content[0].text, /メールアドレス/);
    assert.doesNotMatch((await h.callTool('misho_check_page', { ...args, stripe: false })).content[0].text, /メールアドレス/);
  }
  for (const args of [undefined, {}, { url: 'https://shop.example/', text: page }, { url: 'file:///etc/passwd' }]) assert.equal((await h.callTool('misho_check_page', args)).isError, true);
});

test('MCP JSON-RPC：initialize / tools/list / tools/call / 不明 method', async () => {
  const h = createMcpHandlers({
    baseUrl: 'https://w.test',
    adminToken: 'tok_1',
    fetchImpl: fakeFetch({ '/api/admin/summary': SUMMARY }),
  });
  const init = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, h);
  const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(init.result.serverInfo, { name: 'misho-mcp', version });

  const list = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, h);
  assert.deepEqual(
    list.result.tools.map((t) => t.name),
    ['misho_sales_summary', 'misho_list_orders', 'misho_compliance_check', 'misho_check_page']
  );

  const call = await handleRpc(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'misho_sales_summary', arguments: {} } },
    h
  );
  assert.ok(call.result.content[0].text.includes('注文 3 件'));

  const notif = await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, h);
  assert.equal(notif, null);

  const unknown = await handleRpc({ jsonrpc: '2.0', id: 4, method: 'nope' }, h);
  assert.equal(unknown.error.code, -32601);
});
