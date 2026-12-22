// 商品の引き当てと内訳金額の規則。checkout / webhook / 領収書 / 売上集計が同じものを使う。

// 設定にある商品だけを返す（`constructor` のような Object 由来の名前を商品と誤認しない）
export function findProduct(config, id) {
  const products = config?.products;
  return products && typeof id === 'string' && Object.hasOwn(products, id) ? products[id] : undefined;
}

// 注文の合計を商品ごとの金額に分ける。確かなときだけ返し、確かでなければ全件 null にする
// （領収書に「足しても合計にならない明細」を載せないため）。
//   - 1 商品なら、支払われた合計がそのまま内訳
//   - 複数商品なら、全商品の価格が分かり、その合計が支払額と一致するときだけ採用
export function itemAmounts(total, prices) {
  if (prices.length === 1) return [total];
  const matches = prices.every((p) => Number.isInteger(p)) && prices.reduce((a, b) => a + b, 0) === total;
  return matches ? [...prices] : prices.map(() => null);
}
