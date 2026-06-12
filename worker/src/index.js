// Cloudflare Workers エントリ：環境バインディングを純関数 app に注入するだけの薄い層
// 必要バインディング（wrangler.toml.example 参照）：
//   - DB: D1 / FILES: R2 / 環境 secret: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, DOWNLOAD_TOKEN_SECRET
import { createApp } from './app.js';
import { D1Store } from './d1store.js';
import config from '../config.json';

let app = null;

export default {
  async fetch(request, env) {
    if (!app) {
      app = createApp({
        store: new D1Store(env.DB),
        config,
        secrets: {
          stripeSecretKey: env.STRIPE_SECRET_KEY,
          stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET,
          downloadTokenSecret: env.DOWNLOAD_TOKEN_SECRET,
          adminToken: env.ADMIN_TOKEN, // 未設定なら admin ルートは無効
        },
        files: {
          async get(fileId) {
            const meta = config.files?.[fileId];
            if (!meta) return null;
            const obj = await env.FILES.get(meta.r2Key);
            if (!obj) return null;
            return { body: obj.body, contentType: meta.contentType, filename: meta.filename };
          },
        },
      });
    }
    return app.fetch(request);
  },
};
