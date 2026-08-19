'use strict';

/**
 * Split invoicing and split tender.
 *
 * Two different things that both get called "splitting a bill":
 *
 *   Split TENDER  -- one invoice, several payment methods. "300 baisa on the
 *                    card, the rest cash." The amounts must sum to the invoice
 *                    total exactly, or the till does not balance.
 *
 *   Split INVOICE -- one basket, several invoices, because the customers are
 *                    paying separately. Every line must land on exactly one
 *                    invoice, and the invoice totals must sum to the basket
 *                    total.
 *
 * Both are places where a rounding shortcut silently loses money, so both are
 * built on money.allocate(), which is guaranteed to preserve the total.
 */

const money = require('./money');
const cart = require('./cart');

class SplitError extends Error {}

/**
 * Split an invoice total evenly across n payers, preserving the total.
 * @returns {number[]} amounts in minor units
 */
function splitEvenly(totalUnits, payers) {
  if (!Number.isInteger(payers) || payers < 1) {
    throw new SplitError(`payers must be a positive integer, got ${payers}`);
  }
  return money.allocateEvenly(totalUnits, payers);
}

/**
 * Split by explicit relative shares, e.g. [2, 1] for a 2:1 split.
 */
function splitByRatio(totalUnits, weights) {
  if (!Array.isArray(weights) || weights.length < 1) {
    throw new SplitError('splitByRatio needs at least one weight');
  }
  return money.allocate(totalUnits, weights);
}

/**
 * Split tender: check that a set of payments settles an invoice exactly.
 *
 * Overpayment is legitimate for cash -- the difference is change. Overpayment on
 * a card is not; you cannot hand back card change, so it is rejected rather than
 * quietly turned into a rounding gain.
 *
 * @param {number} totalUnits invoice total
 * @param {{method: string, amount: number}[]} payments
 * @returns {{tendered: number, change: number, settled: true}}
 */
function settle(totalUnits, payments) {
  money.assertUnits(totalUnits);
  if (!Array.isArray(payments) || payments.length === 0) {
    throw new SplitError('a sale needs at least one payment');
  }

  const CASH_LIKE = new Set(['cash']);
  let tendered = 0;
  let cashTendered = 0;

  for (const [i, payment] of payments.entries()) {
    if (!payment || typeof payment.method !== 'string' || !payment.method) {
      throw new SplitError(`payment ${i}: method is required`);
    }
    money.assertUnits(payment.amount);
    if (payment.amount <= 0) {
      throw new SplitError(`payment ${i} (${payment.method}): amount must be positive, got ${payment.amount}`);
    }
    tendered = money.add(tendered, payment.amount);
    if (CASH_LIKE.has(payment.method)) cashTendered = money.add(cashTendered, payment.amount);
  }

  if (tendered < totalUnits) {
    throw new SplitError(
      `underpaid: tendered ${money.format(tendered)} against a total of ${money.format(totalUnits)}`
    );
  }

  const change = money.sub(tendered, totalUnits);
  if (change > 0 && change > cashTendered) {
    throw new SplitError(
      `overpaid by ${money.format(change)} but only ${money.format(cashTendered)} was cash -- ` +
        'change cannot be given against a card payment'
    );
  }

  return { tendered, change, settled: true };
}

/**
 * Split a basket into several invoices by assigning each line to a payer.
 *
 * @param {import('./cart').CartLine[]} lines
 * @param {number[]} assignment assignment[i] is the payer index for lines[i]
 * @param {number} payers how many invoices to produce
 * @returns {{invoices: object[], total: number}}
 */
function splitByLines(lines, assignment, payers) {
  if (!Array.isArray(assignment) || assignment.length !== lines.length) {
    throw new SplitError(
      `assignment must have one entry per line (${lines.length} lines, ${
        Array.isArray(assignment) ? assignment.length : 'not an array'
      } assignments)`
    );
  }
  if (!Number.isInteger(payers) || payers < 1) {
    throw new SplitError(`payers must be a positive integer, got ${payers}`);
  }
  for (const [i, payer] of assignment.entries()) {
    if (!Number.isInteger(payer) || payer < 0 || payer >= payers) {
      throw new SplitError(`line ${i} is assigned to payer ${payer}, which is outside 0..${payers - 1}`);
    }
  }

  const buckets = Array.from({ length: payers }, () => []);
  lines.forEach((line, i) => buckets[assignment[i]].push(line));

  const empty = buckets.findIndex((b) => b.length === 0);
  if (empty !== -1) {
    throw new SplitError(`payer ${empty} was assigned no lines -- an empty invoice is not a sale`);
  }

  const invoices = buckets.map((bucketLines, index) => ({ payer: index, ...cart.total(bucketLines) }));

  // Totalling per invoice and totalling the whole basket both round per line, so
  // these agree by construction. Asserted anyway: if a future change to cart
  // rounding breaks that, it should fail loudly here and not on a receipt.
  const basket = cart.total(lines);
  const sum = invoices.reduce((acc, inv) => money.add(acc, inv.total), 0);
  if (sum !== basket.total) {
    throw new SplitError(
      `split invoices sum to ${money.format(sum)} but the basket totals ${money.format(basket.total)}`
    );
  }

  return { invoices, total: basket.total };
}

module.exports = { SplitError, splitEvenly, splitByRatio, settle, splitByLines };
