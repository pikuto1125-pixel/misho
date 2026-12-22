// 実生 MCP server（stdio・依存ゼロ）
// 登録例:
//   claude mcp add misho -- node mcp/src/server.js
//   env: MISHO_BASE_URL=https://your-worker.workers.dev  MISHO_ADMIN_TOKEN=...  MISHO_CONFIG=worker/config.json
import { createInterface } from 'node:readline';
import { VERSION } from '../../core/src/version.js';
import { createMcpHandlers } from './handlers.js';

export function handleRpc(msg, handlers) {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });

  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'misho-mcp', version: VERSION },
      });
    case 'notifications/initialized':
      return null; // notification には応答しない
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: handlers.listTools() });
    case 'tools/call':
      return handlers
        .callTool(msg.params?.name, msg.params?.arguments ?? {})
        .then((result) => reply(result));
    default:
      return msg.id === undefined ? null : fail(-32601, `method not found: ${msg.method}`);
  }
}

export function startStdioServer(handlers, { input = process.stdin, output = process.stdout } = {}) {
  const rl = createInterface({ input });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // 不正行は無視（stdio ノイズ耐性）
    }
    const res = await handleRpc(msg, handlers);
    if (res) output.write(JSON.stringify(res) + '\n');
  });
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  startStdioServer(
    createMcpHandlers({
      baseUrl: process.env.MISHO_BASE_URL,
      adminToken: process.env.MISHO_ADMIN_TOKEN,
      configPath: process.env.MISHO_CONFIG,
    })
  );
}
