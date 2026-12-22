-- 最初のスキーマ。v0.1 の schema.sql で作った DB にもそのまま適用できる（すべて IF NOT EXISTS）
-- UNIQUE(session_id) が二重 webhook 防御の最終層（アプリ層 check-then-act に依存しない）
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  product_id TEXT NOT NULL,
  email TEXT,
  amount_total INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'jpy',
  paid_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS licenses (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  license_key TEXT NOT NULL UNIQUE,
  product_id TEXT NOT NULL,
  issued_at INTEGER NOT NULL
);

-- カート（複数商品まとめ買い）：1 注文に複数の (product, license)。
-- additive のみ（既存 orders/licenses は不変）。既存の単一商品注文は order_items 空 → app が legacy fallback。
CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL REFERENCES orders(id),
  product_id TEXT NOT NULL,
  license_key TEXT,
  issued_at INTEGER NOT NULL,
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS downloads (
  order_id TEXT NOT NULL REFERENCES orders(id),
  file_id TEXT NOT NULL,
  remaining INTEGER NOT NULL,
  PRIMARY KEY (order_id, file_id)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload TEXT
);

CREATE INDEX IF NOT EXISTS idx_events_type_at ON events (type, at);
