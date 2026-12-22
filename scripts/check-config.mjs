// 店の設定を公開前に機械チェックする。不備（major）があれば終了コード 1。
//   npm run check                          worker/config.json（まだ無ければ、見本の config.example.json）
//   npm run check -- path/to/config.json   指定したファイル
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { complianceReport } from '../core/legal/report.js';

const local = (name) => fileURLToPath(new URL(`../worker/${name}`, import.meta.url));
const path = process.argv[2] ?? (existsSync(local('config.json')) ? local('config.json') : local('config.example.json'));

try {
  const { ok, text } = complianceReport(JSON.parse(readFileSync(path, 'utf8')));
  console.log(`${path}\n${text}`);
  process.exitCode = ok ? 0 : 1;
} catch (err) {
  console.error(`設定を読めません: ${path}\n${err.message}`);
  process.exitCode = 1;
}
