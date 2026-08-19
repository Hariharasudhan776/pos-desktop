'use strict';

/**
 * Integration tests run against a real PostgreSQL instance, in their own
 * database, so a failing test can never touch development data.
 *
 * They are deliberately not mocked. The behaviour under test here IS the
 * database behaviour -- row locks, transaction rollback, unique constraints --
 * and a mock would only assert that the mock works.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { createPool } = require('../../src/data/pool');
const products = require('../../src/data/products');
const inventory = require('../../src/data/inventory');
const barcode = require('../../src/domain/barcode');

const TEST_DB = process.env.PGDATABASE_TEST || 'pos_desktop_test';

async function ensureTestDatabase() {
  const admin = new Client({
    host: process.env.PGHOST || '127.0.0.1',
    port: Number(process.env.PGPORT || 5432),
    database: 'postgres',
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || undefined,
  });
  await admin.connect();
  try {
    const { rows } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DB]);
    if (!rows.length) await admin.query(`CREATE DATABASE "${TEST_DB}"`);
  } finally {
    await admin.end();
  }
}

async function setup() {
  await ensureTestDatabase();
  const pool = createPool({ database: TEST_DB });
  await pool.query(fs.readFileSync(path.join(__dirname, '..', '..', 'db', '001_schema.sql'), 'utf8'));
  await reset(pool);
  return pool;
}

/** Truncate between tests so each one starts from a known state. */
async function reset(pool) {
  await pool.query('TRUNCATE payments, sale_lines, stock_movements, sales, products RESTART IDENTITY CASCADE');
}

let barcodeSeq = 0;

/** Create a product with a valid generated barcode and an opening stock level. */
async function givenProduct(pool, { sku, name = 'Test item', price, taxRate = 0, stock = 0, active = true }) {
  barcodeSeq += 1;
  const product = await products.upsert(pool, {
    barcode: barcode.complete(String(700000000000 + barcodeSeq).slice(0, 12)),
    sku,
    name,
    unitPrice: price,
    taxRate,
    active,
  });
  if (stock > 0) await inventory.receive(pool, product.id, stock, 'test opening stock');
  return product;
}

module.exports = { TEST_DB, setup, reset, givenProduct };
