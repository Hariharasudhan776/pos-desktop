'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cart = require('../src/domain/cart');
const money = require('../src/domain/money');

const line = (over = {}) => ({
  sku: 'SKU-1',
  name: 'Bottled water 500ml',
  quantity: 1,
  unitPrice: money.parse('1.500'),
  ...over,
});

test('totals a simple basket', () => {
  const result = cart.total([
    line({ sku: 'A', quantity: 2, unitPrice: money.parse('1.500') }),
    line({ sku: 'B', quantity: 1, unitPrice: money.parse('4.250') }),
  ]);
  assert.equal(money.format(result.subtotal), '7.250');
  assert.equal(money.format(result.total), '7.250');
  assert.equal(result.itemCount, 3);
});

test('discount is applied before tax, not after', () => {
  // 10.000 less 10% is 9.000; 5% tax on 9.000 is 0.450, so the total is 9.450.
  // Taxing first would charge 5% on 10.000 and collect tax on money the
  // customer never paid.
  const result = cart.total([
    line({ quantity: 1, unitPrice: money.parse('10.000'), discountRate: 0.1, taxRate: 0.05 }),
  ]);
  assert.equal(money.format(result.discount), '1.000');
  assert.equal(money.format(result.net), '9.000');
  assert.equal(money.format(result.tax), '0.450');
  assert.equal(money.format(result.total), '9.450');
});

test('line totals always sum to the footer total', () => {
  // A customer adding up a printed receipt by hand must reach the total. That
  // only holds if tax is rounded per line, the same way it is printed.
  const lines = [
    line({ sku: 'A', quantity: 3, unitPrice: 7, taxRate: 0.05 }),
    line({ sku: 'B', quantity: 1, unitPrice: 3, taxRate: 0.05 }),
    line({ sku: 'C', quantity: 7, unitPrice: 1, taxRate: 0.05 }),
  ];
  const result = cart.total(lines);
  const summed = result.lines.reduce((acc, l) => money.add(acc, l.lineTotal), 0);
  assert.equal(summed, result.total);
  assert.equal(
    result.lines.reduce((acc, l) => money.add(acc, l.tax), 0),
    result.tax
  );
});

test('awkward rounding stays internally consistent across many baskets', () => {
  for (let unitPrice = 1; unitPrice <= 60; unitPrice++) {
    for (let quantity = 1; quantity <= 5; quantity++) {
      const result = cart.total([line({ quantity, unitPrice, discountRate: 0.15, taxRate: 0.05 })]);
      const [l] = result.lines;
      assert.equal(l.net, money.sub(l.gross, l.discount));
      assert.equal(l.lineTotal, money.add(l.net, l.tax));
      assert.equal(result.total, l.lineTotal);
      assert.ok(Number.isInteger(result.total));
    }
  }
});

test('rejects baskets that are not sales', () => {
  assert.throws(() => cart.total([]), /at least one line/);
  assert.throws(() => cart.total(null), /at least one line/);
});

test('rejects impossible lines', () => {
  assert.throws(() => cart.total([line({ quantity: 0 })]), /positive integer/);
  assert.throws(() => cart.total([line({ quantity: 1.5 })]), /positive integer/);
  assert.throws(() => cart.total([line({ quantity: -1 })]), /positive integer/);
  assert.throws(() => cart.total([line({ unitPrice: -100 })]), /cannot be negative/);
  assert.throws(() => cart.total([line({ sku: '' })]), /sku is required/);
  assert.throws(() => cart.total([line({ taxRate: 1.5 })]), /between 0 and 1/);
  assert.throws(() => cart.total([line({ discountRate: -0.1 })]), /between 0 and 1/);
});

test('a float unit price is refused rather than silently truncated', () => {
  assert.throws(() => cart.total([line({ unitPrice: 1.5 })]), /integer minor units/);
});
