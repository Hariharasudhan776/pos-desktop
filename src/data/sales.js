'use strict';

/**
 * Checkout: the one operation in a POS that absolutely must not be wrong.
 *
 * Three things it has to get right, all of which only bite in production:
 *
 *   PRICES COME FROM THE DATABASE. The caller sends product ids and quantities,
 *   never prices. A renderer process is not a trusted source of what something
 *   costs; treating it as one is how you get a till that can be talked into
 *   selling a television for one baisa.
 *
 *   IT CANNOT OVERSELL. Two tills scanning the last unit at the same moment
 *   must not both succeed. Reading stock and then writing it is a
 *   read-modify-write race, so the product rows are locked FOR UPDATE first,
 *   which serialises concurrent sales of the same product.
 *
 *   IT IS IDEMPOTENT. Tills get double-clicked and IPC calls get retried. The
 *   caller supplies an idempotency key; replaying it returns the original sale
 *   instead of ringing the basket up twice.
 */

const cart = require('../domain/cart');
const split = require('../domain/split');
const { withTransaction } = require('./pool');

class CheckoutError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const UNIQUE_VIOLATION = '23505';

async function findByIdempotencyKey(client, key) {
  const { rows } = await client.query('SELECT * FROM sales WHERE idempotency_key = $1', [key]);
  return rows[0] || null;
}

/**
 * Sequential, not Promise.all: a single pg client multiplexes nothing. Issuing
 * concurrent queries on one client is deprecated and, inside a transaction,
 * meaningless -- the statements share one session and must run in order anyway.
 */
async function loadSale(client, saleId) {
  const sale = await client.query('SELECT * FROM sales WHERE id = $1', [saleId]);
  if (!sale.rows[0]) return null;
  const lines = await client.query('SELECT * FROM sale_lines WHERE sale_id = $1 ORDER BY id', [saleId]);
  const payments = await client.query('SELECT * FROM payments WHERE sale_id = $1 ORDER BY id', [saleId]);
  return { ...sale.rows[0], lines: lines.rows, payments: payments.rows };
}

/**
 * @param {import('pg').Pool} pool
 * @param {object} request
 * @param {string} request.idempotencyKey
 * @param {string} request.cashier
 * @param {{productId: number, quantity: number, discountRate?: number}[]} request.lines
 * @param {{method: string, amount: number}[]} request.payments
 * @returns {Promise<{sale: object, change: number, replayed: boolean}>}
 */
async function checkout(pool, request) {
  const { idempotencyKey, cashier, lines, payments } = request || {};

  if (!idempotencyKey || typeof idempotencyKey !== 'string') {
    throw new CheckoutError('idempotencyKey is required', 'BAD_REQUEST');
  }
  if (!cashier || typeof cashier !== 'string') {
    throw new CheckoutError('cashier is required', 'BAD_REQUEST');
  }
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new CheckoutError('a sale needs at least one line', 'BAD_REQUEST');
  }

  try {
    return await withTransaction(pool, async (client) => {
      const existing = await findByIdempotencyKey(client, idempotencyKey);
      if (existing) {
        return { sale: await loadSale(client, existing.id), change: 0, replayed: true };
      }

      const productIds = [...new Set(lines.map((l) => l.productId))];
      if (productIds.some((id) => !Number.isInteger(id))) {
        throw new CheckoutError('every line needs an integer productId', 'BAD_REQUEST');
      }

      // Lock the product rows before reading stock, so a concurrent checkout of
      // the same product waits here instead of racing us to the last unit.
      //
      // ORDER BY id is load-bearing: two transactions taking the same locks in
      // opposite orders deadlock, and a deadlock under load is far harder to
      // diagnose than a wait.
      const { rows: products } = await client.query(
        `SELECT id, sku, name, unit_price, tax_rate, active
           FROM products
          WHERE id = ANY($1::bigint[])
          ORDER BY id
            FOR UPDATE`,
        [productIds]
      );

      const byId = new Map(products.map((p) => [p.id, p]));
      for (const id of productIds) {
        const product = byId.get(id);
        if (!product) throw new CheckoutError(`product ${id} does not exist`, 'UNKNOWN_PRODUCT');
        if (!product.active) {
          throw new CheckoutError(`product ${product.sku} is not on sale`, 'INACTIVE_PRODUCT');
        }
      }

      // Stock is read after the lock, so it cannot change underneath us.
      const { rows: stockRows } = await client.query(
        `SELECT product_id, COALESCE(SUM(quantity), 0)::bigint AS on_hand
           FROM stock_movements
          WHERE product_id = ANY($1::bigint[])
          GROUP BY product_id`,
        [productIds]
      );
      const onHand = new Map(stockRows.map((r) => [r.product_id, r.on_hand]));

      const wanted = new Map();
      for (const l of lines) {
        wanted.set(l.productId, (wanted.get(l.productId) || 0) + l.quantity);
      }
      for (const [productId, quantity] of wanted) {
        const available = onHand.get(productId) || 0;
        if (quantity > available) {
          const product = byId.get(productId);
          throw new CheckoutError(
            `insufficient stock for ${product.sku}: ${quantity} requested, ${available} on hand`,
            'INSUFFICIENT_STOCK'
          );
        }
      }

      // Prices and tax rates come from the rows just read, never from the caller.
      const priced = cart.total(
        lines.map((l) => {
          const product = byId.get(l.productId);
          return {
            sku: product.sku,
            name: product.name,
            quantity: l.quantity,
            unitPrice: product.unit_price,
            taxRate: product.tax_rate,
            discountRate: l.discountRate,
          };
        })
      );

      // Throws on underpayment, or on overpayment that would need card change.
      const settlement = split.settle(priced.total, payments);

      const { rows: saleRows } = await client.query(
        `INSERT INTO sales (idempotency_key, subtotal, discount, tax, total, cashier)
              VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
        [idempotencyKey, priced.subtotal, priced.discount, priced.tax, priced.total, cashier]
      );
      const saleId = saleRows[0].id;

      for (const [i, line] of priced.lines.entries()) {
        const productId = lines[i].productId;
        await client.query(
          `INSERT INTO sale_lines (sale_id, product_id, name, quantity, unit_price, discount, tax, line_total)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [saleId, productId, line.name, line.quantity, line.unitPrice, line.discount, line.tax, line.lineTotal]
        );
        await client.query(
          `INSERT INTO stock_movements (product_id, quantity, reason, sale_id)
                VALUES ($1, $2, 'sale', $3)`,
          [productId, -line.quantity, saleId]
        );
      }

      for (const payment of payments) {
        await client.query('INSERT INTO payments (sale_id, method, amount) VALUES ($1, $2, $3)', [
          saleId,
          payment.method,
          payment.amount,
        ]);
      }

      return { sale: await loadSale(client, saleId), change: settlement.change, replayed: false };
    });
  } catch (err) {
    // Two identical keys arriving at once: one commits, the other trips the
    // unique index. That is a successful replay, not a failure.
    if (err.code === UNIQUE_VIOLATION && err.constraint === 'sales_idempotency_key_key') {
      const client = await pool.connect();
      try {
        const existing = await findByIdempotencyKey(client, idempotencyKey);
        if (existing) {
          return { sale: await loadSale(client, existing.id), change: 0, replayed: true };
        }
      } finally {
        client.release();
      }
    }
    throw err;
  }
}

async function getSale(pool, saleId) {
  const client = await pool.connect();
  try {
    return await loadSale(client, saleId);
  } finally {
    client.release();
  }
}

module.exports = { CheckoutError, checkout, getSale };
