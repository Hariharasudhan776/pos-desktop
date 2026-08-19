'use strict';

const barcode = require('../domain/barcode');

class ProductError extends Error {}

/**
 * Look a product up by scanned barcode.
 *
 * The check digit is validated before the query, not after. A misread scan
 * should be reported as a misread, not as "product not found" -- those are
 * different problems and only one of them means "scan it again".
 *
 * UPC-A labels may be reported by the scanner in either 12- or 13-digit form,
 * so both are tried.
 */
async function findByBarcode(pool, scanned) {
  const check = barcode.validate(scanned);
  if (!check.valid) throw new ProductError(`bad scan: ${check.reason}`);

  const candidates = [check.digits];
  if (check.format === 'UPC-A') candidates.push(barcode.toEan13(check.digits));
  if (check.format === 'EAN-13' && check.digits.startsWith('0')) candidates.push(check.digits.slice(1));

  const { rows } = await pool.query(
    'SELECT * FROM product_stock WHERE barcode = ANY($1::text[]) LIMIT 1',
    [candidates]
  );
  return rows[0] || null;
}

async function list(pool, { activeOnly = true } = {}) {
  const { rows } = await pool.query(
    `SELECT * FROM product_stock ${activeOnly ? 'WHERE active' : ''} ORDER BY name`
  );
  return rows;
}

/** Insert or update by sku. Rejects a barcode whose check digit is wrong. */
async function upsert(pool, product) {
  const check = barcode.validate(product.barcode);
  if (!check.valid) throw new ProductError(`cannot save product with invalid barcode: ${check.reason}`);

  const { rows } = await pool.query(
    `INSERT INTO products (barcode, sku, name, unit_price, tax_rate, active)
          VALUES ($1, $2, $3, $4, $5, COALESCE($6, true))
     ON CONFLICT (sku) DO UPDATE
            SET barcode = EXCLUDED.barcode,
                name = EXCLUDED.name,
                unit_price = EXCLUDED.unit_price,
                tax_rate = EXCLUDED.tax_rate,
                active = EXCLUDED.active
       RETURNING *`,
    [check.digits, product.sku, product.name, product.unitPrice, product.taxRate || 0, product.active]
  );
  return rows[0];
}

module.exports = { ProductError, findByBarcode, list, upsert };
