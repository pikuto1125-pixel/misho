#!/usr/bin/env node
// misho check <URL | ファイル | ->
//   公開中の特商法表記のページ（URL・保存した HTML・コピーした文章）や、店の設定（config.json）を調べる。
//   終了コード: 0 = 見つからない項目なし / 1 = 見つからない項目あり / 2 = 調べられなかった
import { existsSync, readFileSync } from 'node:fs';
import { checkDisclosure } from '../core/legal/disclosure.js';
import { complianceReport, disclosureReport } from '../core/legal/report.js';
import { checkSite, decodeText } from '../core/legal/sitecheck.js';
import { VERSION } from '../core/src/version.js';

const USAGE = `使い方:
  misho check <URL>          サイトの特商法表記のページを探して調べる
  misho check <ファイル>     保存した HTML や、コピーした文章を調べる（- で標準入力）
  misho check <config.json>  Misho の店の設定を調べる

オプション:
  --no-stripe  Stripe だけが求める項目を調べない（BASE と STORES の店では、付けなくても外す）
  --json       結果を JSON で出す
  --version    バージョンを表示する
  --help       この説明を表示する`;

function readInput(target) {
  const bytes = readFileSync(target === '-' ? 0 : target);
  return decodeText(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

async function check(target, options) {
  if (target !== '-' && !existsSync(target)) {
    if (/^https?:\/\//i.test(target)) return checkSite(target, options);
    if (/^[\w-]+(?:\.[\w-]+)+(?:[/:?#]|$)/.test(target)) return checkSite(`https://${target}`, options);
    throw new Error(`ファイルが見つかりません: ${target}`);
  }
  const { links, ...result } = checkDisclosure(readInput(target), options);
  return result;
}

const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith('--'));
const [command, target, ...rest] = args.filter((a) => !a.startsWith('--'));
const unknown = flags.find((f) => !['--no-stripe', '--json', '--version', '--help'].includes(f));

try {
  if (flags.includes('--version')) console.log(VERSION);
  else if (flags.includes('--help') || !command) console.log(USAGE);
  else if (command !== 'check' || !target || rest.length || unknown) throw new Error(`${unknown ? `知らないオプションです: ${unknown}\n` : ''}${USAGE}`);
  else if (/\.json$/i.test(target) && existsSync(target)) {
    const { ok, text } = complianceReport(JSON.parse(readInput(target)));
    console.log(flags.includes('--json') ? JSON.stringify({ ok, text }, null, 2) : text);
    process.exitCode = ok ? 0 : 1;
  } else {
    const result = await check(target, flags.includes('--no-stripe') ? { stripe: false } : {});
    console.log(flags.includes('--json') ? JSON.stringify(result, null, 2) : disclosureReport(result));
    process.exitCode = result.ok ? 0 : 1;
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 2;
}
