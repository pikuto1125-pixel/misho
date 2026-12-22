// DB の更新手順（wrangler d1 migrations apply）が、既存の店のデータを壊さないことを固定する
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMigrations, makeD1, MIGRATIONS } from './support/d1.js';
import { D1Store } from '../src/d1store.js';

test('既存の注文がある DB に適用しても、注文はそのまま読め、新しい注文には控えが残る', async (t) => {
  const { db, d1 } = makeD1({ migrations: MIGRATIONS.slice(0, 1) });
  t.after(() => db.close());
  db.exec(`INSERT INTO orders VALUES ('ord_old','cs_old','a','buyer@example.com',3500,'jpy',1000);
           INSERT INTO order_items VALUES ('ord_old','a','PACK-A',1000), ('ord_old','b',NULL,1000);`);

  applyMigrations(db, MIGRATIONS.slice(1));
  const store = new D1Store(d1);
  assert.deepEqual(await store.getOrderItems('ord_old'), [
    { productId: 'a', licenseKey: 'PACK-A', issuedAt: 1000, productName: null, amount: null },
    { productId: 'b', licenseKey: null, issuedAt: 1000, productName: null, amount: null },
  ]);

  await store.putOrder({ id: 'ord_new', sessionId: 'cs_new', productId: 'a', email: null, amountTotal: 1500, currency: 'jpy', paidAt: 2000 });
  const item = { productId: 'a', licenseKey: 'PACK-B', issuedAt: 2000, productName: '商品A', amount: 1500 };
  assert.deepEqual(await store.putOrderItem('ord_new', item), item);
});

test('最初の移行は、schema.sql で作った v0.1 の DB にもそのまま適用できる（何度でも同じ結果）', (t) => {
  const { db } = makeD1({ migrations: [] });
  t.after(() => db.close());
  // v0.1.0 の schema.sql が作っていた表のうち、注文に関わる部分
  db.exec(`CREATE TABLE orders (id TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE, product_id TEXT NOT NULL, email TEXT,
             amount_total INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'jpy', paid_at INTEGER NOT NULL);
           INSERT INTO orders VALUES ('ord_v01','cs_v01','a',NULL,1500,'jpy',1000);`);
  applyMigrations(db, [MIGRATIONS[0], MIGRATIONS[0], ...MIGRATIONS.slice(1)]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_items').get().n, 0);
});
