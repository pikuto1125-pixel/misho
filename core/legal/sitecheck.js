// 公開中のサイトから特商法表記のページを探して調べる。
// 通信は、指定されたサイトのページを数回読むだけ（結果はどこにも送らない）。
import { VERSION } from '../src/version.js';
import { checkDisclosure } from './disclosure.js';

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 3_000_000;
const ENOUGH = 4; // 主な 8 項目のうち、これだけ項目名があれば特商法表記のページとみなす

const COPY_INSTEAD = 'ブラウザで開き、文章をすべてコピーしてファイルに保存すると調べられます';

const tryDecode = (bytes, charset) => {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return null; // 知らない文字コード名
  }
};

// 文字コードの指定に従って読む。指定が無く UTF-8 として壊れているときは、日本語のほかの文字コードも試す
export function decodeText(bytes, contentType = '') {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return tryDecode(bytes, 'utf-16le'); // Windows の PowerShell が保存したファイル
  const declared =
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(tryDecode(bytes.subarray(0, 4096), 'latin1'))?.[1];
  const text = (declared && tryDecode(bytes, declared)) ?? tryDecode(bytes, 'utf-8');
  if (declared || !text.includes('\ufffd')) return text;
  const broken = (s) => s.split('\ufffd').length;
  return [text, tryDecode(bytes, 'shift_jis'), tryDecode(bytes, 'euc-jp')].filter(Boolean).sort((x, y) => broken(x) - broken(y))[0];
}

async function readLimited(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_BYTES) break;
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

async function getPage(url, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': `misho-check/${VERSION} (+https://github.com/pikuto1125-pixel/misho)`, accept: 'text/html,text/plain;q=0.9,*/*;q=0.1', 'accept-language': 'ja' },
    });
  } catch (err) {
    throw new Error(`ページを開けません: ${url}（${err.name === 'TimeoutError' ? `${TIMEOUT_MS / 1000} 秒待っても応答がありません` : (err.cause?.code ?? err.message)}）`);
  }
  if (!res.ok) {
    const refused = [401, 403, 429, 503].includes(res.status);
    throw new Error(`ページを開けません: ${url}（HTTP ${res.status}）${refused ? `\n自動でのアクセスを断られました。${COPY_INSTEAD}` : ''}`);
  }
  const type = res.headers.get('content-type') ?? '';
  if (type && !/html|text|xml/i.test(type)) throw new Error(`HTML のページではありません: ${url}（${type}）`);
  return { url: res.url || url, html: decodeText(await readLimited(res), type) };
}

// リンク先の候補。文字で決まるものを、アドレスで推測したものより先に並べる
function linksTo(page, textPattern, hrefPattern) {
  const found = new Map();
  for (const [pattern, key] of [[textPattern, 'text'], [hrefPattern, 'href']]) {
    for (const link of page.links) {
      if (!pattern.test(link[key].normalize('NFKC'))) continue;
      let to;
      try {
        to = new URL(link.href, page.url);
      } catch {
        continue;
      }
      to.hash = '';
      if (/^https?:$/.test(to.protocol) && to.href !== page.url.replace(/#.*$/, '')) found.set(to.href, true);
    }
  }
  return [...found.keys()];
}

const usesAnalytics = (html) => /googletagmanager\.com\/gtag\/js\?id=(?:G|UA)-|google-analytics\.com\/(?:analytics|ga)\.js|gtag\(\s*['"]config['"]\s*,\s*['"](?:G|UA)-/.test(html);

// Google アナリティクスの利用規約（第 7 条）は、利用していることとデータの扱いの開示を求めている
async function checkAnalytics(pages, fetchImpl) {
  if (!pages.some((p) => usesAnalytics(p.html))) return null;
  const item = { id: 'ANALYTICS', name: 'Google アナリティクスの開示', by: ['google'], how: 'プライバシーポリシーに、利用していることとデータの扱いを書きます', value: '' };
  const url = pages.flatMap((p) => linksTo(p, /プライバシー|個人情報|privacy/i, /privacy/i))[0];
  if (!url) return { ...item, status: 'review', note: 'Google アナリティクスを使っていますが、プライバシーポリシーへのリンクが見つかりません' };
  let html;
  try {
    ({ html } = await getPage(url, fetchImpl));
  } catch {
    return { ...item, status: 'review', note: `プライバシーポリシーを開けませんでした（${url}）` };
  }
  if (/Google\s*アナリティクス|グーグル・?アナリティクス|Google\s*Analytics/i.test(html.normalize('NFKC'))) return { ...item, status: 'ok', note: '' };
  return { ...item, status: 'review', note: `Google アナリティクスを使っていますが、プライバシーポリシーに記載が見つかりません（${url}）` };
}

const isDisclosurePage = (result) => result.recognized >= ENOUGH && result.items.find((i) => i.id === 'TITLE')?.status !== 'review'; // BASE と STORES の店では、見出しの項目が無い

// 指定されたページが特商法表記でなければ、そこからリンクをたどって探す。
// 戻り値は checkDisclosure の結果に、調べたページの url と、リンク元の from（直接指定なら null）を足したもの
export async function checkSite(target, { fetchImpl = fetch, stripe } = {}) {
  if (!/^https?:$/.test(URL.parse(target)?.protocol)) throw new Error(`サイトのアドレス（https://…）を指定してください: ${target}`);
  const read = async (url) => {
    const page = await getPage(url, fetchImpl);
    const result = checkDisclosure(page.html, { stripe });
    return { ...page, result, links: result.links };
  };
  const first = await read(target);
  let best = first;
  let candidates = [];
  if (!isDisclosurePage(first.result)) {
    candidates = linksTo(first, /特定商取引|特商法|通信販売に関する表示/, /tokus|tokutei|commercial|commerce\b|mail-?order|asct|\/(?:law|legal)\b/i).slice(0, 3);
    for (const url of candidates) {
      let page;
      try {
        page = await read(url);
      } catch (err) {
        if (candidates.length === 1) throw err;
        continue;
      }
      if (page.result.recognized > best.result.recognized) best = page;
      if (isDisclosurePage(page.result)) break;
    }
  }
  if (best.result.recognized < ENOUGH) {
    const unreadable = candidates.length > 0 || (best.result.textLength < 300 && /<script/i.test(best.html));
    throw new Error(
      unreadable
        ? `特商法表記の内容を読み取れません: ${candidates[0] ?? first.url}\nJavaScript で表示するページは読めません。${COPY_INSTEAD}`
        : `特商法表記のページが見つかりません: ${first.url}\nページのアドレスが分かる場合は、直接指定してください`,
    );
  }
  const { links, ...result } = best.result;
  const analytics = await checkAnalytics(best === first ? [first] : [first, best], fetchImpl);
  return { url: best.url, from: best === first ? null : first.url, ...result, items: analytics ? [...result.items, analytics] : result.items };
}
