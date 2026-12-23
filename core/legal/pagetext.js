// 特商法表記のページ（HTML またはコピーした文章）を、「項目名と内容」の並びに直す。
// 表・定義リスト・見出し・「項目名：内容」の行のどれで書かれていても、同じ形で取り出す。
// 他人のサイトの HTML を読むので、壊れたタグや巨大な入力でも、止まらず・遅くならずに終わること。
// ブラウザでも Node でも動くよう、依存も DOM も使わない。

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', shy: '', zwnj: '', zwj: '',
  yen: '¥', copy: '©', reg: '®', trade: '™', hellip: '…', middot: '·', bull: '•', ndash: '–', mdash: '—', times: '×', rarr: '→', larr: '←',
};
// strict = 属性値の中（「?a=1&copy=2」を壊さないよう、セミコロンで終わるものだけ直す）
const decode = (s, strict = false) =>
  s.replace(strict ? /&(?:#(\d+)|#x([\da-f]+)|([a-z]\w*));/gi : /&(?:#(\d+)|#x([\da-f]+)|([a-z]\w*));?/gi, (all, dec, hex, name) => {
    if (name) return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });

const set = (s) => new Set(s.split(' '));
const VOID = set('area base br col embed hr img input link meta param source track wbr');
const SKIP = set('script style template svg noscript iframe object canvas select datalist textarea audio video'); // 中身ごと読み飛ばす
const BLOCK = set('address article aside blockquote body button caption center dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr html legend li main nav ol p pre section summary table tbody td tfoot th thead tr ul');
const HEADING = set('h1 h2 h3 h4 h5 h6');
const PERIPHERY = set('header footer aside'); // 直前の項目の内容ではないもの
const OUTSIDE = set('table dl header footer aside'); // 終わったら、直前の項目とのつながりが切れるもの
const CELL = set('td th');
const TABLE_PART = set('table tbody thead tfoot tr td th caption');
const MAX_DEPTH = 150;

// 終了タグの省略：左のタグが始まったら閉じる要素と、それ以上は閉じない外枠
const IMPLIED = {
  li: [set('li'), set('ul ol')],
  dt: [set('dt dd'), set('dl')],
  dd: [set('dt dd'), set('dl')],
  td: [set('td th'), set('table')],
  th: [set('td th'), set('table')],
  tr: [set('tr td th'), set('table')],
  tbody: [set('tr td th tbody thead tfoot caption'), set('table')],
  tfoot: [set('tr td th tbody thead tfoot caption'), set('table')],
  p: [set('p'), set('div td th li dd dt section article main body table blockquote form header footer')],
};

// タグの終わり（>）の位置。引用符は「=」の直後だけ意味を持つ
function tagEnd(html, start) {
  let i = start;
  for (;;) {
    while (i < html.length && html[i] !== '>' && html[i] !== '"' && html[i] !== "'") i += 1;
    if (i >= html.length || html[i] === '>') return i;
    if (/=\s*$/.test(html.slice(Math.max(start, i - 8), i))) {
      const close = html.indexOf(html[i], i + 1);
      if (close < 0) {
        const gt = html.indexOf('>', i);
        return gt < 0 ? html.length : gt;
      }
      i = close;
    }
    i += 1;
  }
}

function parse(html) {
  const root = { tag: '#root', attrs: '', children: [] };
  const stack = [root];
  const unclosed = new Set();
  const add = (child) => stack[stack.length - 1].children.push(child);
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt !== i) add(decode(html.slice(i, lt < 0 ? html.length : lt)));
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const m = /^<(\/?)([a-z][a-z\d:-]*)/i.exec(html.slice(lt, lt + 40));
    if (!m) {
      const declaration = html[lt + 1] === '!' || html[lt + 1] === '?';
      const gt = declaration ? html.indexOf('>', lt) : lt;
      if (!declaration) add('<');
      i = gt < 0 ? html.length : gt + 1;
      continue;
    }
    const tag = m[2].toLowerCase();
    const end = tagEnd(html, lt + m[0].length);
    const attrs = html.slice(lt + m[0].length, end);
    i = end + 1;
    if (m[1]) {
      for (let k = stack.length - 1; k > 0; k -= 1) {
        if (stack[k].tag === tag) {
          stack.length = k;
          break;
        }
        if (CELL.has(stack[k].tag) && !TABLE_PART.has(tag)) break; // セルの中の閉じ忘れが、表の外まで及ばないように
      }
      continue;
    }
    if (SKIP.has(tag) && !attrs.endsWith('/')) {
      if (tag === 'canvas') add({ tag, attrs: '', children: [] }); // 中身は読めないが、何かが描かれていることは覚えておく
      if (unclosed.has(tag)) continue;
      const closer = new RegExp(`</${tag}[\\s>/]`, 'gi');
      closer.lastIndex = i;
      const found = closer.exec(html);
      if (found) i = tagEnd(html, found.index) + 1;
      else if (tag === 'script' || tag === 'style') i = html.length;
      else unclosed.add(tag);
      continue;
    }
    if (IMPLIED[tag]) {
      const [closes, fence] = IMPLIED[tag];
      for (let k = stack.length - 1; k > 0 && !fence.has(stack[k].tag); k -= 1) if (closes.has(stack[k].tag)) stack.length = k;
    }
    const node = { tag, attrs, children: [] };
    add(node);
    if (!VOID.has(tag) && !attrs.endsWith('/') && stack.length < MAX_DEPTH) stack.push(node);
  }
  return root;
}

const attr = (node, name) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(node.attrs);
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? '', true).trim() : '';
};

// Cloudflare がボット対策で隠したメールアドレスを元に戻す（ブラウザの画面には表示されているもの）
function cfEmail(hex) {
  if (!/^(?:[\da-f]{2}){4,}$/i.test(hex)) return '';
  const bytes = hex.match(/../g).map((h) => parseInt(h, 16));
  return bytes.slice(1).map((b) => String.fromCharCode(b ^ bytes[0])).join('');
}

// 全角と半角、数字の間のハイフンに見える記号をそろえる
export const unify = (s) => s.normalize('NFKC').replace(/(?<=\d)\s?[‐‑‒–—―−ー─]\s?(?=\d)/g, '-');
const tidy = (s) => s.replace(/[\u200b-\u200d\ufeff\u00ad]/g, '').replace(/\s+/g, ' ').trim();

// 要素の中の文字を 1 行にする
function textOf(node) {
  let out = '';
  (function walk(n) {
    for (const c of n.children) {
      if (typeof c === 'string') out += c;
      else if (c.tag === 'br' || BLOCK.has(c.tag)) {
        out += ' ';
        walk(c);
        out += ' ';
      } else if (c.tag === 'img') out += ` ${attr(c, 'alt')} `;
      else walk(c);
    }
  })(node);
  return tidy(out);
}

const contains = (node, tags) => node.children.some((c) => typeof c !== 'string' && (tags.has(c.tag) || contains(c, tags)));

function htmlLines(html, itemsOf) {
  // kind: label（項目名のセル・dt）/ heading（見出し。level つき）/ cell（内容のセル・dd）/ text / end（表やリストの終わり）
  // box: その行が入っている要素。項目がまとまっている場所を探すのに使う
  const lines = [];
  const page = { title: '', links: [] };
  let parts = []; // いまの行。null はインライン要素の境目
  const flush = (ctx) => {
    const text = tidy(parts.map((p) => p?.text ?? '').join(''));
    const image = parts.some((p) => p?.image);
    if (text) {
      const words = parts.filter((p) => p && tidy(p.text));
      const first = [];
      for (const p of parts) {
        if (p === null && tidy(first.join(''))) break;
        if (p) first.push(p.text);
      }
      lines.push({ kind: ctx.cell ? 'cell' : 'text', text, lead: tidy(first.join('')), link: words.every((p) => p.link), image, box: ctx.box });
    } else if (image) lines.push({ kind: 'image', text: '', image, box: ctx.box });
    parts = [];
  };

  function row(tr, ctx) {
    const cells = tr.children.filter((c) => CELL.has(c.tag)).map((node) => ({ node, text: textOf(node) }));
    while (cells.length && !cells[0].text) cells.shift(); // 余白用の空のセル
    const labelLike = (c) => c.text.length <= 60 && !contains(c.node, set('table dl ul ol'));
    const { table, box } = ctx;
    // 1 行目に項目名が横に並ぶ表（商品ごとに価格・支払時期などをまとめたもの）
    if (table && !table.header && cells.length >= 3 && cells.filter((c) => itemsOf(c.text).length).length >= 2) {
      table.header = cells.map((c) => c.text);
    } else if (table?.header?.length === cells.length) {
      cells.forEach((c, k) => lines.push({ kind: 'label', text: table.header[k], box }, { kind: 'cell', text: c.text, box }));
    } else if (cells.length === 1 && cells[0].node.tag === 'th' && labelLike(cells[0])) {
      lines.push({ kind: 'heading', level: 7, text: cells[0].text, box });
    } else if (cells.length >= 2 && labelLike(cells[0])) {
      // 「項目名・内容」が横に 2 組以上並ぶ表にも対応する
      const paired = cells.length >= 4 && cells.every((c, k) => (c.node.tag === 'th') === (k % 2 === 0));
      cells.forEach((c, k) => {
        if (k === 0 || (paired && k % 2 === 0)) lines.push({ kind: 'label', text: c.text, box });
        else {
          walk(c.node, { ...ctx, cell: true });
          flush({ ...ctx, cell: true });
        }
      });
    } else {
      for (const c of cells) {
        walk(c.node, ctx);
        flush(ctx);
      }
    }
  }

  function walk(node, ctx) {
    for (const c of node.children) {
      if (typeof c === 'string') {
        if (ctx.pre) {
          c.split(/\r?\n/).forEach((s, k) => {
            if (k) flush(ctx);
            parts.push({ text: s, link: ctx.link });
          });
        } else parts.push({ text: c.replace(/\s+/g, ' '), link: ctx.link });
      } else if (c.tag === 'br') flush(ctx);
      else if (c.tag === 'title') page.title ||= textOf(c);
      else if (c.tag === 'nav') flush(ctx); // 案内メニューの「料金」などを項目名と取り違えない
      else if (c.tag === 'img') parts.push({ text: ` ${attr(c, 'alt')} `, link: ctx.link, image: !attr(c, 'alt') });
      else if (c.tag === 'canvas') parts.push({ text: '', link: ctx.link, image: true });
      else if (!ctx.cell && HEADING.has(c.tag)) {
        flush(ctx);
        const text = textOf(c);
        if (text) lines.push({ kind: 'heading', level: Number(c.tag[1]), text, box: ctx.box });
      } else if (!ctx.cell && c.tag === 'dt') {
        flush(ctx);
        lines.push({ kind: 'label', text: textOf(c), box: ctx.box });
      } else if (!ctx.cell && c.tag === 'tr') {
        flush(ctx);
        row(c, ctx);
      } else if (BLOCK.has(c.tag)) {
        flush(ctx);
        if (!ctx.cell && PERIPHERY.has(c.tag)) lines.push({ kind: 'end' });
        const inner = { ...ctx, box: { up: ctx.box, depth: ctx.box.depth + 1 }, cell: ctx.cell || c.tag === 'dd', pre: ctx.pre || c.tag === 'pre', link: ctx.link || c.tag === 'button' };
        if (c.tag === 'table') inner.table = {};
        walk(c, inner);
        flush(inner);
        if (!ctx.cell && OUTSIDE.has(c.tag)) lines.push({ kind: 'end' });
      } else {
        parts.push(null);
        const href = c.tag === 'a' ? attr(c, 'href') : '';
        walk(c, { ...ctx, link: ctx.link || Boolean(href) });
        const mail = cfEmail(attr(c, 'data-cfemail') || (/email-protection#([\da-f]+)/i.exec(href)?.[1] ?? '')) || (/^mailto:([^?]+)/i.exec(href)?.[1] ?? '');
        if (mail && !tidy(textOf(c)).includes('@')) parts.push({ text: ` ${mail} `, link: false });
        parts.push(null);
      }
    }
  }

  const root = parse(html);
  const outer = { box: { up: null, depth: 0 } };
  walk(root, outer);
  flush(outer);
  (function collect(n) {
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      if (c.tag === 'a' && attr(c, 'href')) page.links.push({ href: attr(c, 'href'), text: textOf(c) });
      collect(c);
    }
  })(root);
  return { ...page, lines };
}

const textLines = (text) =>
  text.split(/\r?\n/).flatMap((raw) => {
    // 画面の表をコピーすると、セルの間はタブになる
    const [head, ...rest] = raw.split('\t').map(tidy).filter(Boolean);
    if (rest.length && head.length <= 60) return [{ kind: 'label', text: head }, { kind: 'cell', text: rest.join(' ') }];
    return head ? [{ kind: 'text', text: tidy(raw), lead: '', link: false }] : [];
  });

// HTML か、コピーした文章か。文章の中に「<span>」のような字が混ざっているだけのものは、文章として読む
export function isHtml(input) {
  if (/<(?:!doctype|html|head|body)\b/i.test(input)) return true;
  const tags = input.match(/<\/?(?:main|section|article|div|table|tr|td|th|dl|dt|dd|ul|ol|li|p|h[1-6]|br|span)\b[^<>]*>/gi)?.length ?? 0;
  return tags * 3 >= input.split('\n').filter((l) => l.trim()).length && tags > 0;
}

// 照合用の形：全角と半角、空白、行頭の記号、番号、かっこの違いをなくす
export const labelKey = (s) =>
  s
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/^[■□●○◆◇▼▽▲△►▶★☆◎•・*※#>_\-–—‐―]+/, '')
    .replace(/^(?:第?\d{1,2}[.)、．:条項]|\(\d{1,2}\))/, '')
    .replace(/^[【[「『〔<《〈(]+/, '')
    .replace(/[】\]」』〕>》〉]*[:;。]?$/, '')
    .replace(/^([^(]*)\)$/, '$1');

// 見た目だけで項目名を書いている行を、項目名と内容に分ける。
// itemsOf(文字列, bare) は、その文字列がどの項目の名前かを答える関数（項目名でなければ空）。bare は、コロンなどの手がかりが無い場合
function splitLabel({ text, lead, link }, itemsOf) {
  const s = text.normalize('NFKC');
  const isLabel = (label, bare) => itemsOf(label, bare).length > 0;
  if (link) return null;
  if (isLabel(s, true)) return { label: text, value: '', bare: true };
  // 「■商品発送までの期間」「【お客様都合の返品】」：記号で見出しにした短い行は、ほかの言葉が混ざっていても項目名とみなす
  if (/^(?:[■□●◆◇▼▶★◎].{2,30}|[【[〔《][^】\]〕》]{2,30}[】\]〕》])$/.test(s) && !/[。、!?:]/.test(s) && isLabel(s)) return { label: text, value: '', bare: true };
  const colon = /^([^:]{1,30}?)\s*:\s*(.*)$/.exec(s);
  if (colon && !/[。!?]|\([^)]*$/.test(colon[1]) && isLabel(colon[1])) return { label: colon[1], value: colon[2], bare: isLabel(colon[1], true) };
  if (lead && lead !== text && isLabel(lead, true)) return { label: lead, value: tidy(text.slice(lead.length)), bare: true };
  const bracket = /^[■□●○◆◇▼▽•・*※\s]*[【[「『〔<《〈]([^】\]」』〕>》〉]{1,30})[】\]」』〕>》〉]\s*(.+)$/.exec(s);
  if (bracket && isLabel(bracket[1], true)) return { label: bracket[1], value: bracket[2], bare: true };
  // 「販売業者 山田太郎」「住 所 東京都…」：項目名とみなせる、いちばん長い先頭部分で分ける
  const words = s.split(/\s+|[/|→=]/);
  for (let n = Math.min(words.length - 1, 6); n > 0; n -= 1) {
    const head = words.slice(0, n).join('');
    if (isLabel(head, true)) {
      let k = 0;
      for (let left = head.length; left > 0; k += 1) if (!/[\s/|→=]/.test(s[k])) left -= 1;
      return { label: s.slice(0, k), value: s.slice(k).replace(/^[\s/|→=]+/, ''), bare: true };
    }
  }
  return null;
}

// 特商法の項目がまとまっている、いちばん内側の要素。ヘッダーの「お問い合わせ」や、ほかの欄の「送料」と区別するのに使う
const ENOUGH = 4; // これより少ない種類しか無いページでは、場所をしぼらない
function mainBox(entries) {
  const boxes = [];
  for (const { items, box } of entries) {
    for (let b = box; b; b = b.up) {
      if (!b.found) boxes.push(b);
      b.found ??= new Set();
      const before = b.found.size;
      for (const id of items) b.found.add(id);
      if (b.found.size === before) break; // 外側の要素にも、もう入っている
    }
  }
  const all = Math.max(0, ...boxes.filter((b) => !b.up).map((b) => b.found.size));
  const enough = boxes.filter((b) => b.found.size >= Math.max(ENOUGH, all * 0.7));
  return enough.reduce((deep, b) => (deep && deep.depth >= b.depth ? deep : b), null);
}
function isWithin(box, main) {
  const path = [];
  let b = box;
  for (; b && b.within === undefined && b !== main; b = b.up) path.push(b);
  const answer = b === main || Boolean(b?.within);
  for (const x of path) x.within = answer;
  return answer;
}

// 貼り付けた文章では、「特定商取引法に基づく表記」という行のあと（メニューやフッターの同じ言葉は、項目が続かないので選ばれない）
function mainLine(lines, entries) {
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const { text = '' } = lines[at];
    if (text.length > 40 || !/特定商取引|通信販売に関する表示/.test(text)) continue;
    if (new Set(entries.filter((e) => e.at > at).flatMap((e) => e.items)).size >= ENOUGH) return at;
  }
  return -1;
}

// itemsOf については splitLabel を参照。
// nests(外側の項目, 内側の項目) は、1 つの欄の中に並んだ「会社名」「電話番号」などを、別の項目として読み取ってよいかを答える関数
export function readPage(input, itemsOf, nests = () => false) {
  const html = isHtml(input);
  const page = html ? htmlLines(input, itemsOf) : { title: '', links: [], lines: textLines(input) };
  const entries = [];
  let current = null;
  let parent = null; // 内容が小見出しに分かれている項目（「販売価格」の下に、プランごとの見出しが並ぶなど）
  let inner = null; // 1 つの欄の中に並んでいる項目（「事業者の名称および連絡先」の欄の中の「会社名」など）
  const add = (text) => {
    if (!text) return;
    current?.value.push(text);
    parent?.value.push(text);
    inner?.value.push(text);
  };
  const entry = (label, items, line, at, extra) => {
    const e = { label: tidy(label), items, value: [], image: false, box: line.box, at, ...extra };
    entries.push(e);
    return e;
  };
  const open = (label, value, level, line, at) => {
    const items = itemsOf(label);
    inner = null;
    if (items.length || (parent && level && level <= parent.level)) parent = null;
    if (!items.length && !parent && current?.level && current.items.length && !current.value.length && !(level <= current.level)) parent = current;
    current = entry(label, items, line, at, { level, inline: Boolean(value) });
    parent?.value.push(current.label);
    add(value);
  };
  // ページの下にある決まり文句。コピーした文章では、直前の項目の内容と区別がつかないので、ここで切る
  const foot = html ? /^(?:©|\(c\)|copyright\b)/i : /^(?:©|\(c\)|copyright\b|powered by\b|(?:プライバシーポリシー|個人情報保護方針|利用規約|特定商取引(?:法|に関する法律)に基づく表[記示])$)/i;
  page.lines.forEach((line, at) => {
    if (line.kind === 'end' || foot.test(line.text)) {
      current = null;
      inner = null;
      return;
    }
    if (line.image) for (const e of [current, inner]) if (e) e.image = true;
    if (!line.text) return;
    if (line.kind === 'label' || line.kind === 'heading') return open(line.text, '', line.level, line, at);
    const split = splitLabel(line, itemsOf);
    if (line.kind === 'cell') {
      const content = split?.value || /cell|image/.test(page.lines[at + 1]?.kind); // 「[住所]」とだけ書いた欄は、項目名ではなく内容
      if (split?.bare && content && current && nests(current.items, itemsOf(split.label))) {
        inner = null;
        add(line.text);
        current.own ??= current.value.length - 1;
        inner = entry(split.label, itemsOf(split.label), line, at);
        if (split.value) inner.value.push(split.value);
      } else add(line.text);
      return;
    }
    // 項目名だけの行のあとに続く次のものは、項目名に見えても内容とみなす
    //   「必要な料金」の次の行の「送料」（同じ項目の言葉）、「支払時期」の次の行の「月額プラン：前月末まで」（項目名以外の言葉を含む）
    const inside =
      split && current && !current.inline && (split.bare ? !split.value && !current.value.length && itemsOf(split.label).some((id) => current.items.includes(id)) : true);
    if (split && !inside) open(split.label, split.value, 8, line, at);
    else add(line.text);
  });

  const main = html ? mainBox(entries) : null;
  const start = html ? -1 : mainLine(page.lines, entries);
  const inMain = (x, at) => (html ? !main || isWithin(x.box, main) : at > start);
  const join = (lines) => unify(lines.filter((l) => l.text).map((l) => l.text).join('\n'));

  // 内容の 1 行目。「支払方法：」のように項目名だけの行は飛ばし、「支払方法：カード」なら「カード」を返す
  // （料金の名前は、それ自体が内容なので、「配送料」も「送料：500円」もそのまま返す）
  const firstWords = ({ items, value }) => {
    for (const v of value) {
      const split = splitLabel({ text: v }, itemsOf);
      const names = split ? itemsOf(split.label, true) : [];
      if (!names.length || (names.includes('extraFee') && !/[:：]\s*$/.test(v))) return v;
      if (split.value) return names.some((id) => items.includes(id)) ? v.replace(/^[^:：]{1,30}[:：]\s*/, '') : v;
    }
    return value.find((v) => v.trim()) ?? '';
  };
  return {
    title: page.title,
    // 見出し。見出しタグを使わないページもあるので、リンクではない短い行も候補に入れる
    headings: page.lines.filter((l) => l.kind === 'heading' || (l.kind === 'text' && !l.link && l.text.length <= 40)).map((l) => l.text),
    links: page.links,
    // value は照合用（表記の揺れをそろえたもの）、shown はページに書いてあるとおりの 1 行目。
    // own は、欄の中に別の項目が並んでいるとき、その手前までの内容。image は、読めない画像があること。main は、項目がまとまっている場所にあること
    entries: entries.map((e) => ({
      label: e.label,
      items: e.items,
      value: unify(e.value.join('\n')),
      own: unify(e.value.slice(0, e.own ?? e.value.length).join('\n')),
      shown: firstWords(e),
      lines: e.value,
      image: e.image,
      main: inMain(e, e.at),
    })),
    text: join(page.lines),
    mainText: join(page.lines.filter(inMain)),
  };
}
