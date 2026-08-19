'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const split = require('../src/domain/split');
const money = require('../src/domain/money');

const line = (over = {}) => ({
  sku: 'SKU-1',
  name: 'Item',
  quantity: 1,
  unitPrice: money.parse('1.000'),
  ...over,
});

// --- split invoice: even and ratio ----------------------------------------

test('an even split preserves the total even when it does not divide', () => {
  const parts = split.splitEvenly(money.parse('10.000'), 3);
  assert.deepEqual(parts.map((p) => money.format(p)), ['3.334', '3.333', '3.333']);
  assert.equal(parts.reduce((a, b) => a + b, 0), money.parse('10.000'));
});

test('a ratio split preserves the total', () => {
  const total = money.parse('100.000');
  const parts = split.splitByRatio(total, [2, 1, 1]);
  assert.deepEqual(parts.map((p) => money.format(p)), ['50.000', '25.000', '25.000']);
  assert.equal(parts.reduce((a, b) => a + b, 0), total);
});

test('no split of any size ever loses or invents a minor unit', () => {
  for (let amount = 0; amount <= 300; amount += 7) {
    for (let payers = 1; payers <= 6; payers++) {
      const parts = split.splitEvenly(amount, payers);
      assert.equal(parts.reduce((a, b) => a + b, 0), amount, `${amount} across ${payers}`);
    }
  }
});

// --- split tender ---------------------------------------------------------

test('settles an invoice paid by several methods', () => {
  const total = money.parse('10.000');
  const result = split.settle(total, [
    { method: 'card', amount: money.parse('7.000') },
    { method: 'cash', amount: money.parse('3.000') },
  ]);
  assert.equal(result.settled, true);
  assert.equal(result.change, 0);
});

test('cash overpayment becomes change', () => {
  const result = split.settle(money.parse('9.500'), [{ method: 'cash', amount: money.parse('10.000') }]);
  assert.equal(money.format(result.change), '0.500');
});

test('card overpayment is refused, because you cannot give card change', () => {
  assert.throws(
    () => split.settle(money.parse('9.500'), [{ method: 'card', amount: money.parse('10.000') }]),
    /change cannot be given against a card payment/
  );
});

test('change is only given up to the cash actually tendered', () => {
  // 8.000 on the card plus 3.000 cash against a 10.000 bill: 1.000 change, and
  // it comes out of the cash. Allowed.
  const ok = split.settle(money.parse('10.000'), [
    { method: 'card', amount: money.parse('8.000') },
    { method: 'cash', amount: money.parse('3.000') },
  ]);
  assert.equal(money.format(ok.change), '1.000');

  // 9.500 on the card plus 1.000 cash against a 10.000 bill would need 0.500
  // change, which is fine -- there is enough cash.
  assert.equal(
    money.format(
      split.settle(money.parse('10.000'), [
        { method: 'card', amount: money.parse('9.500') },
        { method: 'cash', amount: money.parse('1.000') },
      ]).change
    ),
    '0.500'
  );
});

test('underpayment is refused', () => {
  assert.throws(
    () => split.settle(money.parse('10.000'), [{ method: 'cash', amount: money.parse('9.999') }]),
    /underpaid/
  );
});

test('rejects malformed payments', () => {
  const total = money.parse('1.000');
  assert.throws(() => split.settle(total, []), /at least one payment/);
  assert.throws(() => split.settle(total, [{ method: '', amount: 1000 }]), /method is required/);
  assert.throws(() => split.settle(total, [{ method: 'cash', amount: 0 }]), /must be positive/);
  assert.throws(() => split.settle(total, [{ method: 'cash', amount: -100 }]), /must be positive/);
  assert.throws(() => split.settle(total, [{ method: 'cash', amount: 1.5 }]), /integer minor units/);
});

// --- split invoice by line ----------------------------------------------

test('splits a basket into one invoice per payer', () => {
  const lines = [
    line({ sku: 'A', unitPrice: money.parse('3.000') }),
    line({ sku: 'B', unitPrice: money.parse('4.000') }),
    line({ sku: 'C', unitPrice: money.parse('5.000') }),
  ];
  const { invoices, total } = split.splitByLines(lines, [0, 1, 0], 2);
  assert.equal(invoices.length, 2);
  assert.equal(money.format(invoices[0].total), '8.000', 'payer 0 took A and C');
  assert.equal(money.format(invoices[1].total), '4.000', 'payer 1 took B');
  assert.equal(money.format(total), '12.000');
});

test('split invoices sum to the basket total even with per-line tax rounding', () => {
  const lines = [
    line({ sku: 'A', quantity: 3, unitPrice: 7, taxRate: 0.05 }),
    line({ sku: 'B', quantity: 1, unitPrice: 3, taxRate: 0.05 }),
    line({ sku: 'C', quantity: 7, unitPrice: 1, taxRate: 0.05 }),
    line({ sku: 'D', quantity: 2, unitPrice: 9, taxRate: 0.05, discountRate: 0.1 }),
  ];
  for (const assignment of [
    [0, 0, 0, 0],
    [0, 1, 0, 1],
    [1, 1, 0, 0],
    [0, 1, 2, 2],
  ]) {
    const payers = Math.max(...assignment) + 1;
    const { invoices, total } = split.splitByLines(lines, assignment, payers);
    const summed = invoices.reduce((acc, inv) => money.add(acc, inv.total), 0);
    assert.equal(summed, total, `assignment ${assignment.join('')} did not preserve the total`);
  }
});

test('rejects assignments that cannot produce a valid set of invoices', () => {
  const lines = [line({ sku: 'A' }), line({ sku: 'B' })];
  assert.throws(() => split.splitByLines(lines, [0], 1), /one entry per line/);
  assert.throws(() => split.splitByLines(lines, [0, 5], 2), /outside 0\.\.1/);
  assert.throws(() => split.splitByLines(lines, [0, 0], 2), /payer 1 was assigned no lines/);
  assert.throws(() => split.splitByLines(lines, [0, -1], 2), /outside/);
});
