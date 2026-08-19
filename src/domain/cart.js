'use strict';

/**
 * Cart totalling.
 *
 * The ordering of discount and tax is a business rule, not a detail: taxing
 * before discounting collects tax on money the customer never paid. This module
 * discounts first, then taxes the discounted amount, and rounds tax per line
 * rather than on the total -- which is what a printed receipt has to show, since
 * each line displays its own tax and the lines must add up to the footer.
 *
 * Rounding tax on the total instead would be off by a unit or two against the
 * sum of the printed lines, and a customer adding up a receipt by hand should
 * always arrive at the total.
 */

const money = require('./money');

class CartError extends Error {}

/**
 * @typedef {object} CartLine
 * @property {string} sku
 * @property {string} name
 * @property {number} quantity integer units
 * @property {number} unitPrice minor units
 * @property {number} [discountRate] 0..1, applied to the line subtotal
 * @property {number} [taxRate] 0..1, applied after discount
 */

function validateLine(line, index) {
  const where = `line ${index} (${line && line.sku ? line.sku : 'unknown sku'})`;
  if (!line || typeof line !== 'object') throw new CartError(`${where}: not an object`);
  if (!line.sku) throw new CartError(`${where}: sku is required`);
  if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
    throw new CartError(`${where}: quantity must be a positive integer, got ${line.quantity}`);
  }
  money.assertUnits(line.unitPrice);
  if (line.unitPrice < 0) throw new CartError(`${where}: unitPrice cannot be negative`);
  for (const field of ['discountRate', 'taxRate']) {
    const value = line[field];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new CartError(`${where}: ${field} must be between 0 and 1, got ${value}`);
    }
  }
}

/**
 * @param {CartLine[]} lines
 * @returns {{lines: object[], subtotal: number, discount: number, tax: number, total: number, itemCount: number}}
 */
function total(lines) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new CartError('a sale needs at least one line');
  }
  lines.forEach(validateLine);

  const priced = lines.map((line) => {
    const gross = money.multiply(line.unitPrice, line.quantity);
    const discount = line.discountRate ? money.applyRate(gross, line.discountRate) : 0;
    const net = money.sub(gross, discount);
    const tax = line.taxRate ? money.applyRate(net, line.taxRate) : 0;
    return {
      sku: line.sku,
      name: line.name,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      gross,
      discount,
      net,
      tax,
      lineTotal: money.add(net, tax),
    };
  });

  const sum = (key) => priced.reduce((acc, l) => money.add(acc, l[key]), 0);

  return {
    lines: priced,
    itemCount: lines.reduce((a, l) => a + l.quantity, 0),
    subtotal: sum('gross'),
    discount: sum('discount'),
    net: sum('net'),
    tax: sum('tax'),
    total: sum('lineTotal'),
  };
}

module.exports = { CartError, total, validateLine };
