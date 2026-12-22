// ストア interface。
// テストでは MemoryStore、本番は同一メソッドを持つ D1 アダプタ（packages/worker 側で実装）。
// 重要：getOrderBySession → putOrder の冪等パスが唯一の二重発行ガードなので、
// D1 実装では orders.session_id に UNIQUE 制約を張り INSERT OR IGNORE で原子化すること
// （アプリ層 check-then-act だけに頼らない。RMW race 教訓 2026-06-05）。

export class MemoryStore {
  constructor() {
    this.ordersBySession = new Map();
    this.orders = new Map();
    this.licensesByOrder = new Map();
    this.orderItems = new Map(); // orderId -> Map(productId -> 明細)（カート多商品）
    this.grants = new Map(); // `${orderId}|${fileId}` -> { remaining }
    this.events = [];
  }

  async getOrderBySession(sessionId) {
    return this.ordersBySession.get(sessionId) ?? null;
  }

  async putOrder(order) {
    // UNIQUE(session_id) 相当：既存があれば挿入せず既存を返す（原子性は D1 の制約で担保）
    const existing = this.ordersBySession.get(order.sessionId);
    if (existing) return { inserted: false, order: existing };
    this.ordersBySession.set(order.sessionId, order);
    this.orders.set(order.id, order);
    return { inserted: true, order };
  }

  async getOrder(orderId) {
    return this.orders.get(orderId) ?? null;
  }

  async putLicense(orderId, license) {
    if (!this.licensesByOrder.has(orderId)) this.licensesByOrder.set(orderId, license);
    return this.licensesByOrder.get(orderId);
  }

  async getLicenseByOrder(orderId) {
    return this.licensesByOrder.get(orderId) ?? null;
  }

  // カート多商品：1 注文に複数の (product, license)。同一 productId は冪等（上書きしない）。
  // productName / amount は購入時の控え（控えが無い過去の注文では null）。
  async putOrderItem(orderId, item) {
    if (!this.orderItems.has(orderId)) this.orderItems.set(orderId, new Map());
    const m = this.orderItems.get(orderId);
    if (!m.has(item.productId)) {
      m.set(item.productId, {
        productId: item.productId,
        licenseKey: item.licenseKey ?? null,
        issuedAt: item.issuedAt,
        productName: item.productName ?? null,
        amount: item.amount ?? null,
      });
    }
    return m.get(item.productId);
  }

  async getOrderItems(orderId) {
    return [...(this.orderItems.get(orderId)?.values() ?? [])];
  }

  async grantDownload(orderId, fileId, maxDownloads) {
    const k = `${orderId}|${fileId}`;
    if (!this.grants.has(k)) this.grants.set(k, { remaining: maxDownloads });
    return this.grants.get(k);
  }

  async consumeDownload(orderId, fileId) {
    const g = this.grants.get(`${orderId}|${fileId}`);
    if (!g) return { ok: false, reason: 'no_grant' };
    if (g.remaining <= 0) return { ok: false, reason: 'exhausted' };
    g.remaining -= 1;
    return { ok: true, remaining: g.remaining };
  }

  // 配信に失敗した場合の枠返却。consumeDownload 成功後の失敗経路でのみ呼ぶこと
  // （それ以外で呼ぶと remaining が初期値を超える）
  async restoreDownload(orderId, fileId) {
    const g = this.grants.get(`${orderId}|${fileId}`);
    if (!g) return { ok: false, reason: 'no_grant' };
    g.remaining += 1;
    return { ok: true, remaining: g.remaining };
  }

  async listOrders({ limit = 100, sinceMs = 0 } = {}) {
    return [...this.orders.values()]
      .filter((o) => o.paidAt >= sinceMs)
      .sort((a, b) => b.paidAt - a.paidAt)
      .slice(0, limit);
  }

  async appendEvent(event) {
    this.events.push({ at: Date.now(), ...event });
  }
}
