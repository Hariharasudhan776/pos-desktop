'use strict';

/**
 * Creates the database if needed and applies the schema.
 *
 *   npm run migrate        # schema only
 *   npm run seed           # schema + a small catalogue with valid barcodes
 *
 * The schema is idempotent (CREATE TABLE IF NOT EXISTS), so re-running it is
 * safe. A real deployment would want numbered, tracked migrations; this is a
 * single-file schema because the app is one release old and pretending otherwise
 * would be theatre.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { createPool } = require('../src/data/pool');
const products = require('../src/data/products');
const inventory = require('../src/data/inventory');
const barcode = require('../src/domain/barcode');
const money = require('../src/domain/money');

const target = process.env.PGDATABASE || 'pos_desktop';

async function ensureDatabase(name) {
  const admin = new Client({
    host: process.env.PGHOST || '127.0.0.1',
    port: Number(process.env.PGPORT || 5432),
    database: 'postgres',
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || undefined,
  });
  await admin.connect();
  try {
    const { rows } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (rows.length) return false;
    await admin.query(`CREATE DATABASE "${name.replace(/"/g, '""')}"`);
    return true;
  } finally {
    await admin.end();
  }
}

// A tiny catalogue. Barcodes are generated with a real check digit so that
// scanning any of these in the app exercises the same validation a physical
// label would.
const CATALOGUE = [
  { sku: 'WTR-500', name: 'Bottled water 500ml', price: '0.100', tax: 0, stock: 240 },
  { sku: 'CFE-250', name: 'Ground coffee 250g', price: '2.750', tax: 0.05, stock: 60 },
  { sku: 'BRD-800', name: 'Wholemeal bread 800g', price: '0.550', tax: 0, stock: 40 },
  { sku: 'MLK-1L', name: 'Fresh milk 1L', price: '0.650', tax: 0, stock: 90 },
  { sku: 'DTS-200', name: 'Dates 200g box', price: '1.250', tax: 0.05, stock: 75 },
  { sku: 'CHC-100', name: 'Dark chocolate 100g', price: '0.900', tax: 0.05, stock: 120 },
  { sku: 'RCE-5KG', name: 'Basmati rice 5kg', price: '4.400', tax: 0, stock: 25 },
  { sku: 'OIL-1L', name: 'Sunflower oil 1L', price: '1.150', tax: 0, stock: 48 },
];

async function seed(pool) {
  for (const [i, item] of CATALOGUE.entries()) {
    const saved = await products.upsert(pool, {
      barcode: barcode.complete(`62912340000${i}`),
      sku: item.sku,
      name: item.name,
      unitPrice: money.parse(item.price),
      taxRate: item.tax,
    });
    const current = await inventory.onHand(pool, saved.id);
    if (current < item.stock) {
      await inventory.receive(pool, saved.id, item.stock - current, 'opening stock');
    }
    console.log(`  ${saved.barcode}  ${item.sku.padEnd(8)} ${item.name.padEnd(24)} ${money.format(saved.unit_price).padStart(8)}`);
  }
}

async function main() {
  const created = await ensureDatabase(target);
  console.log(created ? `created database "${target}"` : `database "${target}" already exists`);

  const pool = createPool();
  try {
    await pool.query(fs.readFileSync(path.join(__dirname, '001_schema.sql'), 'utf8'));
    console.log('schema applied');

    if (process.argv.includes('--seed')) {
      console.log('\nseeding catalogue:');
      await seed(pool);
    }
    console.log('\ndone');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('\nmigrate failed:', err.message);
  process.exit(1);
});
