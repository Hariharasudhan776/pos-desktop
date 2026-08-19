'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, reset, givenProduct } = require('./helper');
const sales = require('../../src/data/sales');
const inventory = require('../../src/data/inventory');
const products = require('../../src/data/products');
const money = require('../../src/domain/money');

let pool;

test.before(async () => {
  pool = await setup();
});

test.after(async () => {
  if (pool) await pool.end();
});

test.beforeEach(async () => {
  await reset(pool);
});

test('a sale is recorded and stock falls by the quantity sold', async () => {
  const water = await givenProduct(pool, { sku: 'W1', price: money.parse('0.100'), stock: 10 });

  const { sale, change, replayed } = await sales.checkout(pool, {
    idempotencyKey: 'sale-1',
    cashier: 'hari',
    lines: [{ productId: water.id, quantity: 3 }],
    payments: [{ method: 'cash', amount: money.parse('0.500') }],
  });

  assert.equal(replayed, false);
  assert.equal(money.format(sale.total), '0.300');
  assert.equal(money.format(change), '0.200');
  assert.equal(sale.lines.length, 1);
  assert.equal(sale.lines[0].quantity, 3);
  assert.equal(await inventory.onHand(pool, water.id), 7);
});

test('the ledger records the sale as a movement, not an overwrite', async () => {
  const item = await givenProduct(pool, { sku: 'L1', price: money.parse('1.000'), stock: 5 });
  await sales.checkout(pool, {
    idempotencyKey: 'sale-ledger',
    cashier: 'hari',
    lines: [{ productId: item.id, quantity: 2 }],
    payments: [{ method: 'card', amount: money.parse('2.000') }],
  });

  const movements = await inventory.history(pool, item.id);
  assert.equal(movements.length, 2, 'the opening delivery and the sale both survive');
  assert.deepEqual(
    movements.map((m) => [m.reason, m.quantity]),
    [['delivery', 5], ['sale', -2]]
  );
  // The reason the number changed is recoverable, which is the whole point.
  assert.ok(movements[1].sale_id);
});

test('prices come from the database, not from the caller', async () => {
  const tv = await givenProduct(pool, { sku: 'TV1', price: money.parse('249.000'), stock: 2 });

  const { sale } = await sales.checkout(pool, {
    idempotencyKey: 'sale-price',
    cashier: 'hari',
    // A compromised or buggy client tries to set its own price. It is ignored:
    // checkout only reads productId and quantity.
    lines: [{ productId: tv.id, quantity: 1, unitPrice: money.parse('0.001'), price: 1 }],
    payments: [{ method: 'card', amount: money.parse('249.000') }],
  });

  assert.equal(money.format(sale.total), '249.000');
  assert.equal(money.format(sale.lines[0].unit_price), '249.000');
});

test('tax is stored per line and the lines sum to the sale total', async () => {
  const coffee = await givenProduct(pool, { sku: 'C1', price: money.parse('2.750'), taxRate: 0.05, stock: 10 });
  const bread = await givenProduct(pool, { sku: 'B1', price: money.parse('0.550'), stock: 10 });

  const { sale } = await sales.checkout(pool, {
    idempotencyKey: 'sale-tax',
    cashier: 'hari',
    lines: [
      { productId: coffee.id, quantity: 2 },
      { productId: bread.id, quantity: 1 },
    ],
    payments: [{ method: 'card', amount: money.parse('6.325') }],
  });

  // 2 x 2.750 = 5.500, +5% tax = 0.275; bread 0.550 untaxed. Total 6.325.
  assert.equal(money.format(sale.tax), '0.275');
  assert.equal(money.format(sale.total), '6.325');
  const summed = sale.lines.reduce((acc, l) => acc + l.line_total, 0);
  assert.equal(summed, sale.total);
});

test('overselling is refused and nothing is written', async () => {
  const item = await givenProduct(pool, { sku: 'S1', price: money.parse('1.000'), stock: 2 });

  await assert.rejects(
    sales.checkout(pool, {
      idempotencyKey: 'sale-oversell',
      cashier: 'hari',
      lines: [{ productId: item.id, quantity: 3 }],
      payments: [{ method: 'cash', amount: money.parse('3.000') }],
    }),
    (err) => {
      assert.equal(err.code, 'INSUFFICIENT_STOCK');
      assert.match(err.message, /3 requested, 2 on hand/);
      return true;
    }
  );

  assert.equal(await inventory.onHand(pool, item.id), 2, 'stock untouched');
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM sales');
  assert.equal(rows[0].n, 0, 'no sale row was left behind');
});

test('quantities of the same product across lines are summed before the stock check', async () => {
  // Two lines of 2 against 3 on hand is an oversell, even though neither line
  // exceeds stock on its own.
  const item = await givenProduct(pool, { sku: 'S2', price: money.parse('1.000'), stock: 3 });
  await assert.rejects(
    sales.checkout(pool, {
      idempotencyKey: 'sale-split-lines',
      cashier: 'hari',
      lines: [
        { productId: item.id, quantity: 2 },
        { productId: item.id, quantity: 2 },
      ],
      payments: [{ method: 'cash', amount: money.parse('4.000') }],
    }),
    /insufficient stock/
  );
  assert.equal(await inventory.onHand(pool, item.id), 3);
});

test('underpayment rolls the whole transaction back', async () => {
  const item = await givenProduct(pool, { sku: 'U1', price: money.parse('5.000'), stock: 10 });

  await assert.rejects(
    sales.checkout(pool, {
      idempotencyKey: 'sale-underpaid',
      cashier: 'hari',
      lines: [{ productId: item.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: money.parse('4.000') }],
    }),
    /underpaid/
  );

  assert.equal(await inventory.onHand(pool, item.id), 10);
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM stock_movements WHERE reason = $1', ['sale']);
  assert.equal(rows[0].n, 0);
});

test('replaying an idempotency key returns the original sale and charges once', async () => {
  const item = await givenProduct(pool, { sku: 'I1', price: money.parse('1.500'), stock: 10 });
  const request = {
    idempotencyKey: 'double-click',
    cashier: 'hari',
    lines: [{ productId: item.id, quantity: 2 }],
    payments: [{ method: 'card', amount: money.parse('3.000') }],
  };

  const first = await sales.checkout(pool, request);
  const second = await sales.checkout(pool, request);

  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(second.sale.id, first.sale.id, 'the same sale, not a new one');
  assert.equal(await inventory.onHand(pool, item.id), 8, 'stock moved once, not twice');

  const { rows } = await pool.query('SELECT count(*)::int AS n FROM sales');
  assert.equal(rows[0].n, 1);
});

test('two tills racing for the last unit: exactly one wins', async () => {
  const item = await givenProduct(pool, { sku: 'R1', price: money.parse('1.000'), stock: 1 });

  const attempt = (key) =>
    sales.checkout(pool, {
      idempotencyKey: key,
      cashier: key,
      lines: [{ productId: item.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: money.parse('1.000') }],
    });

  // Fired together on purpose. SELECT ... FOR UPDATE makes the second wait for
  // the first to commit, after which it sees zero stock and is refused. Without
  // the lock this is a read-modify-write race and both would succeed.
  const results = await Promise.allSettled([attempt('till-a'), attempt('till-b')]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');

  assert.equal(fulfilled.length, 1, 'exactly one sale should succeed');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'INSUFFICIENT_STOCK');
  assert.equal(await inventory.onHand(pool, item.id), 0, 'stock cannot go negative');
});

test('concurrent identical idempotency keys produce one sale, not a crash', async () => {
  const item = await givenProduct(pool, { sku: 'R2', price: money.parse('1.000'), stock: 10 });
  const request = () => ({
    idempotencyKey: 'same-key-twice',
    cashier: 'hari',
    lines: [{ productId: item.id, quantity: 1 }],
    payments: [{ method: 'cash', amount: money.parse('1.000') }],
  });

  const results = await Promise.allSettled([
    sales.checkout(pool, request()),
    sales.checkout(pool, request()),
  ]);

  // One inserts; the other trips the unique index and recovers by returning the
  // committed sale. Neither should surface a raw constraint violation.
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 2, results.map((r) => r.reason?.message).join('; '));
  const ids = new Set(results.map((r) => r.value.sale.id));
  assert.equal(ids.size, 1, 'both callers see the same sale');
  assert.equal(await inventory.onHand(pool, item.id), 9, 'charged once');
});

test('an inactive product cannot be sold', async () => {
  const item = await givenProduct(pool, { sku: 'X1', price: money.parse('1.000'), stock: 5, active: false });
  await assert.rejects(
    sales.checkout(pool, {
      idempotencyKey: 'sale-inactive',
      cashier: 'hari',
      lines: [{ productId: item.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: money.parse('1.000') }],
    }),
    (err) => err.code === 'INACTIVE_PRODUCT'
  );
});

test('an unknown product id is reported as such', async () => {
  await assert.rejects(
    sales.checkout(pool, {
      idempotencyKey: 'sale-unknown',
      cashier: 'hari',
      lines: [{ productId: 999999, quantity: 1 }],
      payments: [{ method: 'cash', amount: money.parse('1.000') }],
    }),
    (err) => err.code === 'UNKNOWN_PRODUCT'
  );
});

test('split tender is stored as separate payment rows summing to the total', async () => {
  const item = await givenProduct(pool, { sku: 'P1', price: money.parse('10.000'), stock: 5 });
  const { sale } = await sales.checkout(pool, {
    idempotencyKey: 'sale-split-tender',
    cashier: 'hari',
    lines: [{ productId: item.id, quantity: 1 }],
    payments: [
      { method: 'card', amount: money.parse('7.000') },
      { method: 'cash', amount: money.parse('3.000') },
    ],
  });

  assert.equal(sale.payments.length, 2);
  assert.equal(
    sale.payments.reduce((a, p) => a + p.amount, 0),
    sale.total
  );
  assert.deepEqual(sale.payments.map((p) => p.method).sort(), ['card', 'cash']);
});

test('a barcode scan finds the product; a misread is reported as a misread', async () => {
  const item = await givenProduct(pool, { sku: 'S3', price: money.parse('1.000'), stock: 4 });
  const { rows } = await pool.query('SELECT barcode FROM products WHERE id = $1', [item.id]);
  const scanned = rows[0].barcode;

  const found = await products.findByBarcode(pool, scanned);
  assert.equal(found.sku, 'S3');
  assert.equal(found.on_hand, 4, 'the stock view is derived from the ledger');

  // Flip one digit: this must not come back as "not found", because the right
  // response is "scan it again", not "we do not stock that".
  const lastDigit = Number(scanned.slice(-1));
  const misread = scanned.slice(0, -1) + ((lastDigit + 1) % 10);
  await assert.rejects(products.findByBarcode(pool, misread), /bad scan/);
});

test('a physical count is reconciled by recording the difference', async () => {
  const item = await givenProduct(pool, { sku: 'A1', price: money.parse('1.000'), stock: 10 });

  const adjustment = await inventory.reconcile(pool, item.id, 8, 'monthly count');
  assert.equal(adjustment.quantity, -2, 'the delta is recorded, not the new total');
  assert.equal(adjustment.reason, 'count_adjustment');
  assert.equal(await inventory.onHand(pool, item.id), 8);

  // Counting again with no discrepancy should not add a no-op row.
  assert.equal(await inventory.reconcile(pool, item.id, 8), null);
  assert.equal((await inventory.history(pool, item.id)).length, 2);
});
