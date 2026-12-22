// D1（Cloudflare SQLite）アダプタ — MemoryStore と同一 interface
// 原子性の要：
//   - orders.session_id UNIQUE + INSERT OR IGNORE → 二重 webhook の check-then-act race を DB 制約で閉じる
//   - downloads の残回数は UPDATE ... WHERE remaining > 0 の条件付き減算 → RMW race なし
// スキーマは worker/migrations/。統合テストは worker/test/d1store.integration.test.js（実 SQLite）
export class D1Store {
  constructor(db) {
    this.db = db;
  }

  #toOrder(row) {
    return row
      ? {
          id: row.id,
          sessionId: row.session_id,
          productId: row.product_id,
          email: row.email,
          amountTotal: row.amount_total,
          currency: row.currency,
          paidAt: row.paid_at,
        }
      : null;
  }

  async getOrderBySession(sessionId) {
    const row = await this.db.prepare('SELECT * FROM orders WHERE session_id = ?1').bind(sessionId).first();
    return this.#toOrder(row);
  }

  async getOrder(orderId) {
    const row = await this.db.prepare('SELECT * FROM orders WHERE id = ?1').bind(orderId).first();
    return this.#toOrder(row);
  }

  async putOrder(order) {
    const r = await this.db
      .prepare(
        'INSERT OR IGNORE INTO orders (id, session_id, product_id, email, amount_total, currency, paid_at) VALUES (?1,?2,?3,?4,?5,?6,?7)'
      )
      .bind(order.id, order.sessionId, order.productId, order.email, order.amountTotal, order.currency, order.paidAt)
      .run();
    if ((r.meta?.changes ?? 0) === 0) {
      return { inserted: false, order: await this.getOrderBySession(order.sessionId) };
    }
    return { inserted: true, order };
  }

  async putLicense(orderId, license) {
    await this.db
      .prepare('INSERT OR IGNORE INTO licenses (order_id, license_key, product_id, issued_at) VALUES (?1,?2,?3,?4)')
      .bind(orderId, license.key, license.productId, license.issuedAt)
      .run();
    return this.getLicenseByOrder(orderId);
  }

  async getLicenseByOrder(orderId) {
    const row = await this.db.prepare('SELECT * FROM licenses WHERE order_id = ?1').bind(orderId).first();
    return row ? { key: row.license_key, productId: row.product_id, issuedAt: row.issued_at } : null;
  }

  #toItem(row) {
    return row
      ? {
          productId: row.product_id,
          licenseKey: row.license_key ?? null,
          issuedAt: row.issued_at,
          productName: row.product_name ?? null,
          amount: row.amount ?? null,
        }
      : null;
  }

  // カート多商品：order_items（INSERT OR IGNORE で冪等・同一 product_id は最初を保つ）
  async putOrderItem(orderId, item) {
    await this.db
      .prepare(
        'INSERT OR IGNORE INTO order_items (order_id, product_id, license_key, issued_at, product_name, amount) VALUES (?1,?2,?3,?4,?5,?6)'
      )
      .bind(orderId, item.productId, item.licenseKey ?? null, item.issuedAt, item.productName ?? null, item.amount ?? null)
      .run();
    const row = await this.db
      .prepare('SELECT * FROM order_items WHERE order_id = ?1 AND product_id = ?2')
      .bind(orderId, item.productId)
      .first();
    return this.#toItem(row);
  }

  async getOrderItems(orderId) {
    const { results } = await this.db
      .prepare('SELECT * FROM order_items WHERE order_id = ?1 ORDER BY rowid')
      .bind(orderId)
      .all();
    return (results ?? []).map((row) => this.#toItem(row));
  }

  async grantDownload(orderId, fileId, maxDownloads) {
    await this.db
      .prepare('INSERT OR IGNORE INTO downloads (order_id, file_id, remaining) VALUES (?1,?2,?3)')
      .bind(orderId, fileId, maxDownloads)
      .run();
    const row = await this.db
      .prepare('SELECT remaining FROM downloads WHERE order_id = ?1 AND file_id = ?2')
      .bind(orderId, fileId)
      .first();
    return { remaining: row?.remaining ?? 0 };
  }

  async consumeDownload(orderId, fileId) {
    const r = await this.db
      .prepare('UPDATE downloads SET remaining = remaining - 1 WHERE order_id = ?1 AND file_id = ?2 AND remaining > 0')
      .bind(orderId, fileId)
      .run();
    if ((r.meta?.changes ?? 0) === 0) {
      const row = await this.db
        .prepare('SELECT remaining FROM downloads WHERE order_id = ?1 AND file_id = ?2')
        .bind(orderId, fileId)
        .first();
      return { ok: false, reason: row ? 'exhausted' : 'no_grant' };
    }
    const row = await this.db
      .prepare('SELECT remaining FROM downloads WHERE order_id = ?1 AND file_id = ?2')
      .bind(orderId, fileId)
      .first();
    return { ok: true, remaining: row?.remaining ?? 0 };
  }

  // 配信に失敗した場合の枠返却。consumeDownload 成功後の失敗経路でのみ呼ぶこと
  // （それ以外で呼ぶと remaining が初期値を超える）
  async restoreDownload(orderId, fileId) {
    const r = await this.db
      .prepare('UPDATE downloads SET remaining = remaining + 1 WHERE order_id = ?1 AND file_id = ?2')
      .bind(orderId, fileId)
      .run();
    return { ok: (r.meta?.changes ?? 0) > 0 };
  }

  async listOrders({ limit = 100, sinceMs = 0 } = {}) {
    const { results } = await this.db
      .prepare('SELECT * FROM orders WHERE paid_at >= ?1 ORDER BY paid_at DESC LIMIT ?2')
      .bind(sinceMs, limit)
      .all();
    return (results ?? []).map((row) => this.#toOrder(row));
  }

  async appendEvent(event) {
    await this.db
      .prepare('INSERT INTO events (at, type, payload) VALUES (?1,?2,?3)')
      .bind(Date.now(), event.type ?? 'unknown', JSON.stringify(event))
      .run();
  }
}
