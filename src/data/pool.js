'use strict';

require('dotenv').config();
const { Pool, types } = require('pg');

/**
 * node-postgres returns bigint (OID 20) as a STRING, because a Postgres bigint
 * can exceed Number.MAX_SAFE_INTEGER. Every money column in this schema is
 * bigint, so without this parser `total` arrives as "9450" and the first bit of
 * arithmetic that touches it produces string concatenation instead of addition.
 *
 * Converting to Number is safe here and checked: baisa amounts stay far below
 * 2^53, and anything that somehow did not would throw rather than silently
 * losing precision.
 */
types.setTypeParser(types.builtins.INT8, (value) => {
  if (value === null) return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`bigint ${value} exceeds the safe integer range and would lose precision`);
  }
  return n;
});

/** numeric(5,4) tax rates also arrive as strings; a rate is safe as a float. */
types.setTypeParser(types.builtins.NUMERIC, (value) => (value === null ? null : Number(value)));

function createPool(overrides = {}) {
  return new Pool({
    host: process.env.PGHOST || '127.0.0.1',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || 'pos_desktop',
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || undefined,
    max: Number(process.env.PGPOOL_MAX || 10),
    ...overrides,
  });
}

/**
 * Run `fn` inside a transaction, committing on success and rolling back on any
 * throw. Callers get a dedicated client, which matters: BEGIN on a pooled
 * connection and COMMIT on a different one is a bug that only shows up under
 * load.
 */
async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The connection is already broken; the original error is the useful one.
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { createPool, withTransaction };
