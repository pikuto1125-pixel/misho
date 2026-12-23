// 貼り付けた文章を調べ、画面に出す内容を決める（画面の部品には触らない。test/page.test.js で確かめる）
import { checkDisclosure, DISCLOSURE_ITEMS } from '../core/legal/disclosure.js';

const ENOUGH = 4; // 主な 8 項目のうち、これだけ項目名があれば特商法表記とみなす

export const SAMPLE = `特定商取引法に基づく表記
販売業者\t山田花子
運営統括責任者\t山田花子
所在地\t請求があれば遅滞なく開示します
メールアドレス\tshop@hanako.example
販売価格\t1,500円
商品代金以外の必要料金\tなし
支払方法・時期\tクレジットカード（ご注文時）
引渡時期\t決済完了後、すぐにダウンロードできます
返品\tデジタル商品のため、返品はお受けできません
動作環境\tPDF を表示できる端末`;

const missingIn = (result) => result.items.filter((i) => i.status === 'missing').length;

// stripe: 自分の Stripe で決済を受けているか（省くと、ページから判断する）
// 戻り値: { message, note, stripe, missing, review, rows }。rows は表の行で、調べていないときは status が無い
export function look(text, html = '', { stripe } = {}) {
  const guide = DISCLOSURE_ITEMS.filter((i) => i.id !== 'KONBINI' && (stripe !== false || i.by.includes('law')));
  const blank = (message) => ({ message, note: '', stripe: stripe ?? true, missing: [], review: [], rows: guide });
  if (!text.trim()) return blank('それぞれの欄には、次のことを書きます。');
  if (/^\s*(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?:[/?#]\S*)?\s*$/.test(text)) return blank('アドレスではなく、そのページを開いて、中の文章を貼り付けてください。');
  // 表の構造が残っている HTML と、画面どおりの文章の、項目をよく読み取れたほうを使う
  const [result] = [html, text].filter(Boolean).map((input) => checkDisclosure(input, { stripe })).sort((a, b) => b.recognized - a.recognized || missingIn(a) - missingIn(b));
  if (result.recognized < ENOUGH) return blank('特商法表記の項目が、ほとんど見つかりません。別のページではないか、文章がすべてコピーできているか、確かめてください。');
  const of = (status) => result.items.filter((i) => i.status === status);
  const missing = of('missing');
  const review = of('review');
  return {
    message: missing.length || review.length ? '' : '書きもれは見つかりませんでした。',
    note: result.host && !result.stripe ? `${result.host} の店のページなので、Stripe だけが求める項目は外しています。` : '',
    stripe: result.stripe,
    missing,
    review,
    rows: result.items,
  };
}
