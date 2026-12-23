// 貼り付けた特商法表記を、その場で調べて表に書き込む。通信はしない（index.html の Content-Security-Policy でも禁じている）
import { SOURCES } from '../core/legal/disclosure.js';
import { look, SAMPLE } from './view.js';

const $ = (id) => document.getElementById(id);
const el = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};
const source = $('source');

function row({ id, name, by, how, status, note, value }, index) {
  const cell = el('td');
  if (status === 'missing') {
    cell.append(el('strong', 'stamp', '未記入'), el('span', '', note === '見つかりません' ? '' : `${note}。`, `${how}。`));
  } else if (status === 'na') {
    cell.append(el('span', 'small', `見当たりません。${note}だけ必要です。`));
  } else if (status) {
    if (value) cell.append(el('span', 'pen', value));
    if (status === 'review') cell.append(el('span', 'sticky', note));
    else if (note || !value) cell.append(el('span', 'small', note || '書いてあります'));
  } else {
    cell.append(el('span', 'guide', how));
  }
  const heading = el('th', '', name, ' ', el('span', 'by', by.map((k) => SOURCES[k].name).join('・')));
  heading.scope = 'row';
  const line = el('tr', status ?? '', heading, cell);
  line.id = id;
  line.style.setProperty('--i', index);
  return line;
}

// 「未記入の欄: 電話番号」。押すと、その行へ移る
const jump = (label, items) =>
  items.length ? [el('span', '', `${label}: `, ...items.flatMap(({ id, name }, k) => [k ? '、' : '', Object.assign(el('a', '', name), { href: `#${id}` })]))] : [];

let pasted = [''];
let chosen; // Stripe を使っているかを、利用者が自分で選んだときだけ入る

function show(text, html) {
  pasted = [text, html];
  const { message, note, stripe, missing, review, rows } = look(text, html, { stripe: chosen });
  $('stripe').checked = stripe;
  $('rows').replaceChildren(...rows.map(row));
  $('summary').replaceChildren(message, ...jump('未記入の欄', missing), ...jump('確認する欄', review), ...(note ? [el('span', 'small', note)] : []));
  $('clear').hidden = !text;
}

function fill(text, html) {
  source.value = text;
  show(text, html);
  // 画面が狭いと結果は下に出るので、そこまで動かす
  if ($('sheet').getBoundingClientRect().top > innerHeight / 2) $('sheet').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

source.addEventListener('paste', (event) => {
  const text = event.clipboardData?.getData('text/plain');
  if (!text) return;
  event.preventDefault();
  fill(text, event.clipboardData.getData('text/html'));
});
source.addEventListener('input', () => show(source.value));
$('stripe').addEventListener('change', () => {
  chosen = $('stripe').checked;
  show(...pasted);
});
$('sample').addEventListener('click', () => fill(SAMPLE));
$('clear').addEventListener('click', () => {
  source.value = '';
  show('');
  source.focus();
});

// スマートフォンでは、入力欄を長押しするより、ボタンのほうが早い
if (navigator.clipboard?.read) {
  $('paste').hidden = false;
  $('paste').addEventListener('click', async () => {
    try {
      const [item] = await navigator.clipboard.read();
      const read = async (type) => (item.types.includes(type) ? (await item.getType(type)).text() : '');
      const text = await read('text/plain');
      if (text) fill(text, await read('text/html'));
      else $('summary').textContent = 'コピーした文章がありません。ページの文章をコピーしてから、もう一度押してください。';
    } catch {
      source.focus(); // 許可されなかったときは、手で貼り付けてもらう
    }
  });
}

show('');
if (location.hash === '#sample') fill(SAMPLE);
