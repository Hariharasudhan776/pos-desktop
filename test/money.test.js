'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const money = require('../src/domain/money');

test('parse accepts exact decimal strings', () => {
  assert.equal(money.parse('12.345'), 12345);
  assert.equal(money.parse('0.001'), 1);
  assert.equal(money.parse('1'), 1000);
  assert.equal(money.parse('1.5'), 1500);
  assert.equal(money.parse('-0.500'), -500);
  assert.equal(money.parse('  7.000  '), 7000);
});

test('parse rejects more precision than the currency has', () => {
  // Silently rounding 12.3456 would hide a data-entry mistake.
  assert.throws(() => money.parse('12.3456'), /decimal places/);
});

test('parse rejects floats, because the caller has already lost precision', () => {
  assert.throws(() => money.parse(0.1), /refusing to parse the float/);
  assert.equal(money.parse(12), 12000, 'integers are unambiguous and accepted');
});

test('parse rejects junk', () => {
  for (const bad of ['', 'abc', '1.2.3', '1,200', '--1', {}, null]) {
    assert.throws(() => money.parse(bad), /not a valid amount|cannot parse/);
  }
});

test('format round-trips through parse', () => {
  for (const text of ['0.000', '0.001', '12.345', '999.999', '-4.500']) {
    assert.equal(money.format(money.parse(text)), text);
  }
});

test('the float problem this module exists to avoid', () => {
  // 0.1 + 0.2 !== 0.3 in IEEE-754. In minor units it is just 100 + 200 === 300.
  assert.notEqual(0.1 + 0.2, 0.3);
  assert.equal(money.add(money.parse('0.100'), money.parse('0.200')), money.parse('0.300'));
});

test('arithmetic rejects non-integer inputs', () => {
  assert.throws(() => money.add(1.5, 1), /integer minor units/);
  assert.throws(() => money.multiply(1000, 2.5), /quantity must be an integer/);
});

test('applyRate rounds half-up and is symmetric across zero', () => {
  assert.equal(money.applyRate(100, 0.05), 5);
  assert.equal(money.applyRate(7, 0.5), 4, '3.5 rounds up to 4');
  assert.equal(money.applyRate(-7, 0.5), -4, 'and -3.5 to -4, so refunds mirror sales');
  assert.equal(money.applyRate(-7, 0.5), -money.applyRate(7, 0.5));
});

test('allocate preserves the total exactly', () => {
  // 10.000 three ways cannot be done in equal parts; the total must survive anyway.
  const parts = money.allocateEvenly(10000, 3);
  assert.equal(parts.reduce((a, b) => a + b, 0), 10000);
  assert.deepEqual(parts, [3334, 3333, 3333]);
});

test('allocate handles the remainder deterministically and by weight', () => {
  assert.deepEqual(money.allocate(100, [1, 1]), [50, 50]);
  assert.deepEqual(money.allocate(101, [1, 1]), [51, 50]);
  assert.deepEqual(money.allocate(100, [3, 1]), [75, 25]);
  assert.deepEqual(money.allocate(10, [1, 1, 1]), [4, 3, 3]);
  // Same input, same output -- an allocation that shuffled would be unauditable.
  assert.deepEqual(money.allocate(10, [1, 1, 1]), money.allocate(10, [1, 1, 1]));
});

test('allocate never loses or invents a minor unit, across many shapes', () => {
  for (let amount = 0; amount <= 200; amount++) {
    for (let n = 1; n <= 7; n++) {
      const parts = money.allocateEvenly(amount, n);
      assert.equal(parts.length, n);
      assert.equal(
        parts.reduce((a, b) => a + b, 0),
        amount,
        `allocating ${amount} into ${n} parts did not preserve the total`
      );
      assert.ok(parts.every(Number.isInteger));
      // Even splits must never differ by more than one unit.
      assert.ok(Math.max(...parts) - Math.min(...parts) <= 1);
    }
  }
});

test('allocate preserves the total for negative amounts too (refunds)', () => {
  const parts = money.allocateEvenly(-10000, 3);
  assert.equal(parts.reduce((a, b) => a + b, 0), -10000);
  assert.ok(parts.every((p) => p <= 0));
});

test('allocate rejects unusable weights', () => {
  assert.throws(() => money.allocate(100, []), /at least one weight/);
  assert.throws(() => money.allocate(100, [0, 0]), /sum to more than zero/);
  assert.throws(() => money.allocate(100, [1, -1]), /non-negative/);
});
