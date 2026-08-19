'use strict';

/**
 * Barcode validation for EAN-13, UPC-A (12), and EAN-8.
 *
 * A barcode scanner is just a keyboard: it types digits and presses Enter. It
 * has no idea whether it read the label correctly, and a partial or smudged
 * read produces digits that look perfectly plausible. The check digit is the
 * only thing standing between a misread and the wrong product being sold, so it
 * is validated on every scan rather than trusted.
 *
 * All three symbologies use the same mod-10 weighted checksum; they differ only
 * in length and therefore in which end the weight-3 positions fall on. Weights
 * alternate 3,1,3,1... counting from the check digit leftwards, which handles
 * every length uniformly without a special case per format.
 */

const FORMATS = {
  8: 'EAN-8',
  12: 'UPC-A',
  13: 'EAN-13',
};

class BarcodeError extends Error {}

/** Strip the separators people paste in, without accepting arbitrary junk. */
function normalise(input) {
  if (typeof input !== 'string' && typeof input !== 'number') {
    throw new BarcodeError(`barcode must be a string or number, got ${typeof input}`);
  }
  return String(input).trim().replace(/[\s-]/g, '');
}

/**
 * Compute the check digit for a barcode body (i.e. without its check digit).
 * @param {string} body digits only
 * @returns {number} 0-9
 */
function checkDigit(body) {
  if (!/^\d+$/.test(body)) throw new BarcodeError(`barcode body must be digits only: ${body}`);

  // Weight 3 applies to the position immediately left of the check digit, then
  // alternates. Indexing from the right makes this length-independent.
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const digit = Number(body[body.length - 1 - i]);
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * @param {string|number} input full barcode including check digit
 * @returns {{valid: boolean, format?: string, digits?: string, reason?: string}}
 */
function validate(input) {
  let digits;
  try {
    digits = normalise(input);
  } catch (err) {
    return { valid: false, reason: err.message };
  }

  if (!/^\d+$/.test(digits)) {
    return { valid: false, reason: 'contains non-digit characters' };
  }
  const format = FORMATS[digits.length];
  if (!format) {
    return {
      valid: false,
      reason: `length ${digits.length} is not a supported barcode (expected 8, 12, or 13 digits)`,
    };
  }

  const body = digits.slice(0, -1);
  const given = Number(digits.slice(-1));
  const expected = checkDigit(body);
  if (given !== expected) {
    return {
      valid: false,
      format,
      digits,
      reason: `check digit is ${given} but should be ${expected} -- likely a misread`,
    };
  }
  return { valid: true, format, digits };
}

/** Throwing variant, for call sites where an invalid scan is a hard error. */
function assertValid(input) {
  const result = validate(input);
  if (!result.valid) throw new BarcodeError(`invalid barcode: ${result.reason}`);
  return result;
}

/** Append the correct check digit to a body -- used to generate seed data. */
const complete = (body) => `${body}${checkDigit(String(body))}`;

/**
 * UPC-A can be represented as EAN-13 by prefixing a zero. Useful because a
 * scanner may report either form for the same physical label.
 */
function toEan13(input) {
  const { digits, format } = assertValid(input);
  if (format === 'EAN-13') return digits;
  if (format === 'UPC-A') return `0${digits}`;
  throw new BarcodeError(`${format} has no EAN-13 equivalent`);
}

module.exports = { FORMATS, BarcodeError, normalise, checkDigit, validate, assertValid, complete, toEan13 };
