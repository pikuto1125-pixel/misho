// 店の設定（config.json）全体から、法表記の生成と機械チェックに渡す設定を作る。
// 店名・URL・商品などは、実際に販売へ使う値をそのまま引き継ぐ。legal 側に写しを書かせて検査すると、
// 「写しは正しいが、売っている商品は不備」という状態を見逃すため。
export function legalConfigFrom(config) {
  if (!config?.legal) return null;
  const { legal } = config;
  return {
    ...legal,
    brandName: legal.brandName ?? config.brandName,
    siteUrl: legal.siteUrl ?? config.baseUrl,
    descriptorSuffix: config.descriptorSuffix ?? legal.descriptorSuffix,
    products: config.products ?? {},
    files: config.files,
    enableKonbini: Boolean(config.enableKonbini),
    keyPrefix: config.keyPrefix,
    maxDownloads: config.maxDownloads,
    downloadTtlMs: config.downloadTtlMs,
    // 計測タグを入れたら、プライバシーポリシーの開示も必ず付いてくるようにする
    analytics: { ...legal.analytics, googleAnalytics: Boolean(config.storefront?.gaId || legal.analytics?.googleAnalytics) },
  };
}
