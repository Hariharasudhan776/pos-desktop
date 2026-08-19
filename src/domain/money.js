'use strict';

/**
 * Money as integer minor units (fils, cents, paise) -- never a float.
 *
 * `0.1 + 0.2 !== 0.3` in IEEE-754, and a till that is out by a fraction of a
 * fils at close of business is a real problem someone has to reconcile by hand.
 * Every amount in this application is an integer number of minor units from the
 * moment it is parsed until the moment it is formatted for display.
 *
 * PostgreSQL columns are `bigint` for the same reason: `numeric` would be
 * correct too, but it arrives in node-postgres as a string and invites an
 * accidental `parseFloat` somewhere downstream.
 */

/** Oman uses 3 decimal places (1 rial = 1000 baisa), not 2. Configurable. */
const DEFAULT_SCALE = 3;

class MoneyError extends Error {}

/**
 * Parse a human-entered decimal string into minor units.
 * Rejects anything it cannot represent exactly rather than rounding silently.
 *
 * @param {string|number} input e.g. "12.345", "-0.500", 12
 * @param {number} scale decimal places
 * @returns {number} integer minor units
 */
function parse(input, scale = DEFAULT_SCALE) {
  if (typeof input === 'number') {
    if (!Number.isInteger(input)) {
      throw new MoneyError(
        `refusing to parse the float ${input} as money -- pass a string like "${input.toFixed(scale)}" so the intended precision is explicit`
      );
    }
    return input * 10 ** scale;
  }
  if (typeof input !== 'string') throw new MoneyError(`cannot parse ${typeof input} as money`);

  const text = input.trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new MoneyError(`not a valid amount: ${JSON.stringify(input)}`);

  const [, sign, whole, frac = ''] = m;
  if (frac.length > scale) {
    throw new MoneyError(
      `${text} has ${frac.length} decimal places but the currency has ${scale} -- rounding here would hide a data-entry error`
    );
  }
  const padded = frac.padEnd(scale, '0');
  const units = Number(whole) * 10 ** scale + Number(padded || '0');
  if (!Number.isSafeInteger(units)) throw new MoneyError(`amount out of safe integer range: ${text}`);
  return sign === '-' ? -units : units;
}

/** Format minor units back to a decimal string. Never lossy. */
function format(units, scale = DEFAULT_SCALE) {
  assertUnits(units);
  const negative = units < 0;
  const abs = Math.abs(units);
  const divisor = 10 ** scale;
  const whole = Math.floor(abs / divisor);
  const frac = String(abs % divisor).padStart(scale, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

function assertUnits(units) {
  if (!Number.isInteger(units)) {
    throw new MoneyError(`money must be integer minor units, got ${units}`);
  }
  if (!Number.isSafeInteger(units)) {
    throw new MoneyError(`money out of safe integer range: ${units}`);
  }
  return units;
}

const add = (...amounts) => assertUnits(amounts.reduce((a, b) => a + assertUnits(b), 0));
const sub = (a, b) => assertUnits(assertUnits(a) - assertUnits(b));

/** Multiply by an integer quantity. Quantity is a count, so it must be integral. */
function multiply(units, quantity) {
  assertUnits(units);
  if (!Number.isInteger(quantity)) throw new MoneyError(`quantity must be an integer, got ${quantity}`);
  return assertUnits(units * quantity);
}

/**
 * Apply a rate (tax, discount percentage) with explicit half-up rounding.
 *
 * Rounding has to happen somewhere -- 5% of 7 baisa is 0.35 baisa and there is
 * no such coin. Doing it here, once, in a named function, means the rule is
 * stated in one place instead of being implied by whatever `Math.round` happened
 * to be nearest.
 *
 * Half-up on the absolute value, so -0.5 rounds to -1 rather than to 0. That
 * keeps `applyRate(-x, r) === -applyRate(x, r)`, which matters for refunds.
 */
function applyRate(units, rate) {
  assertUnits(units);
  if (typeof rate !== 'number' || !Number.isFinite(rate)) {
    throw new MoneyError(`rate must be a finite number, got ${rate}`);
  }
  const exact = units * rate;
  const rounded = Math.sign(exact) * Math.round(Math.abs(exact));
  return assertUnits(rounded);
}

/**
 * Split an amount into `weights.length` parts that sum EXACTLY to the original.
 *
 * The naive approach -- round each share independently -- loses or invents minor
 * units. Splitting 10.000 three ways gives 3.333 x 3 = 9.999, and the missing
 * baisa has to go somewhere. This distributes each remainder unit one at a time
 * to the largest remainders first, so the total is always preserved and the
 * allocation is deterministic. (The algorithm is Fowler's, from
 * *Patterns of Enterprise Application Architecture*.)
 *
 * @param {number} units total to split, in minor units
 * @param {number[]} weights relative shares; [1,1,1] splits evenly
 * @returns {number[]} parts, summing to `units`
 */
function allocate(units, weights) {
  assertUnits(units);
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new MoneyError('allocate needs at least one weight');
  }
  if (weights.some((w) => typeof w !== 'number' || !Number.isFinite(w) || w < 0)) {
    throw new MoneyError('weights must be finite and non-negative');
  }
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) throw new MoneyError('weights must sum to more than zero');

  const negative = units < 0;
  const abs = Math.abs(units);

  // Floor every share, then hand out the leftover units by largest fractional
  // part. Ties go to the earlier index, which makes the result stable.
  const exact = weights.map((w) => (abs * w) / total);
  const parts = exact.map(Math.floor);
  let remainder = abs - parts.reduce((a, b) => a + b, 0);

  const order = exact
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);

  for (let i = 0; remainder > 0; i = (i + 1) % order.length) {
    parts[order[i].index] += 1;
    remainder -= 1;
  }

  return negative ? parts.map((p) => -p) : parts;
}

/** Split as evenly as possible into n parts, preserving the total. */
const allocateEvenly = (units, n) => {
  if (!Number.isInteger(n) || n < 1) throw new MoneyError(`n must be a positive integer, got ${n}`);
  return allocate(units, new Array(n).fill(1));
};

module.exports = {
  DEFAULT_SCALE,
  MoneyError,
  parse,
  format,
  assertUnits,
  add,
  sub,
  multiply,
  applyRate,
  allocate,
  allocateEvenly,
};
