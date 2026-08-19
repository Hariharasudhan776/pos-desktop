'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const barcode = require('../src/domain/barcode');

test('accepts real barcodes with correct check digits', () => {
  // Well-known published examples of each symbology.
  for (const [code, format] of [
    ['4006381333931', 'EAN-13'],
    ['5901234123457', 'EAN-13'],
    ['036000291452', 'UPC-A'],
    ['96385074', 'EAN-8'],
  ]) {
    const result = barcode.validate(code);
    assert.equal(result.valid, true, `${code} should be valid: ${result.reason}`);
    assert.equal(result.format, format);
  }
});

test('rejects a single-digit misread', () => {
  // The whole reason the check digit exists: change one digit and it fails.
  const good = '4006381333931';
  const bad = '4006381333932';
  assert.equal(barcode.validate(good).valid, true);
  const result = barcode.validate(bad);
  assert.equal(result.valid, false);
  assert.match(result.reason, /check digit/);
});

test('catches every single-digit substitution in a valid code', () => {
  const good = '5901234123457';
  let caught = 0;
  let total = 0;
  for (let i = 0; i < good.length; i++) {
    for (let d = 0; d <= 9; d++) {
      if (String(d) === good[i]) continue;
      total++;
      const mutated = good.slice(0, i) + d + good.slice(i + 1);
      if (!barcode.validate(mutated).valid) caught++;
    }
  }
  // A mod-10 checksum catches 100% of single-digit substitutions.
  assert.equal(caught, total, `missed ${total - caught} of ${total} substitutions`);
});

test('rejects wrong lengths and non-digits', () => {
  assert.match(barcode.validate('123').reason, /length 3/);
  assert.match(barcode.validate('12345678901234').reason, /length 14/);
  assert.match(barcode.validate('40063813339ab').reason, /non-digit/);
});

test('normalises the separators people paste in', () => {
  assert.equal(barcode.validate(' 4006381333931 ').valid, true);
  assert.equal(barcode.validate('4-006381-333931').valid, true);
});

test('complete() appends the correct check digit', () => {
  assert.equal(barcode.complete('400638133393'), '4006381333931');
  assert.equal(barcode.complete('9638507'), '96385074');
  // Anything it generates must validate -- this is how seed data is built.
  for (let i = 0; i < 500; i++) {
    const body = String(400000000000 + i);
    assert.equal(barcode.validate(barcode.complete(body)).valid, true);
  }
});

test('UPC-A maps onto EAN-13 by zero-prefixing', () => {
  const ean = barcode.toEan13('036000291452');
  assert.equal(ean, '0036000291452');
  // The zero-prefixed form must itself be a valid EAN-13, or scanners that
  // report the long form would be rejected for the same physical label.
  assert.equal(barcode.validate(ean).valid, true);
});

test('assertValid throws on a bad scan', () => {
  assert.throws(() => barcode.assertValid('4006381333932'), /invalid barcode/);
});
