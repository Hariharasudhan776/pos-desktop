'use strict';

/**
 * Stock movements. Nothing in this module ever updates or deletes a row --
 * corrections are recorded as further movements, so the ledger stays a complete
 * history of why the number is what it is.
 */

class InventoryError extends Error {}

const REASONS = new Set(['delivery', 'sale', 'return', 'wastage', 'count_adjustment']);

async function record(executor, { productId, quantity, reason, saleId = null, note = null }) {
  if (!Number.isInteger(quantity) || quantity === 0) {
    throw new InventoryError(`quantity must be a non-zero integer, got ${quantity}`);
  }
  if (!REASONS.has(reason)) {
    throw new InventoryError(`unknown reason "${reason}" (expected one of ${[...REASONS].join(', ')})`);
  }
  const { rows } = await executor.query(
    `INSERT INTO stock_movements (product_id, quantity, reason, sale_id, note)
          VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
    [productId, quantity, reason, saleId, note]
  );
  return rows[0];
}

const receive = (executor, productId, quantity, note) =>
  record(executor, { productId, quantity: Math.abs(quantity), reason: 'delivery', note });

/**
 * Reconcile against a physical count by recording the difference, not by
 * overwriting the total. If the shelf says 8 and the system says 10, the ledger
 * gains a -2 count_adjustment and the reason survives.
 */
async function reconcile(executor, productId, countedQuantity, note) {
  if (!Number.isInteger(countedQuantity) || countedQuantity < 0) {
    throw new InventoryError(`counted quantity must be a non-negative integer, got ${countedQuantity}`);
  }
  const current = await onHand(executor, productId);
  const delta = countedQuantity - current;
  if (delta === 0) return null;
  return record(executor, {
    productId,
    quantity: delta,
    reason: 'count_adjustment',
    note: note || `physical count ${countedQuantity}, system ${current}`,
  });
}

async function onHand(executor, productId) {
  const { rows } = await executor.query(
    'SELECT COALESCE(SUM(quantity), 0)::bigint AS on_hand FROM stock_movements WHERE product_id = $1',
    [productId]
  );
  return rows[0].on_hand;
}

async function history(executor, productId) {
  const { rows } = await executor.query(
    'SELECT * FROM stock_movements WHERE product_id = $1 ORDER BY id',
    [productId]
  );
  return rows;
}

module.exports = { InventoryError, REASONS, record, receive, reconcile, onHand, history };
