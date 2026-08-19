'use strict';

/**
 * IPC handlers. Everything the renderer can ask for goes through here, and
 * every handler returns a plain `{ok, data}` / `{ok, error}` envelope.
 *
 * Errors are translated rather than forwarded: an Error thrown across the IPC
 * boundary loses its properties and arrives as an opaque string, and the
 * renderer needs the `code` to decide whether to say "scan again" or "out of
 * stock". Stack traces stay in the main process.
 */

const { ipcMain } = require('electron');
const { createPool } = require('../data/pool');
const products = require('../data/products');
const sales = require('../data/sales');

let pool = null;

const getPool = () => (pool ||= createPool());

const ok = (data) => ({ ok: true, data });
const fail = (err) => ({ ok: false, error: { message: err.message, code: err.code || 'ERROR' } });

async function handle(fn) {
  try {
    return ok(await fn());
  } catch (err) {
    console.error('[ipc]', err.message);
    return fail(err);
  }
}

function registerIpc() {
  ipcMain.handle('products:list', () => handle(() => products.list(getPool())));
  ipcMain.handle('products:scan', (_event, barcode) => handle(() => products.findByBarcode(getPool(), barcode)));
  ipcMain.handle('sales:checkout', (_event, request) => handle(() => sales.checkout(getPool(), request)));
  ipcMain.handle('sales:get', (_event, saleId) => handle(() => sales.getSale(getPool(), saleId)));
}

async function disposeIpc() {
  if (pool) {
    await pool.end().catch(() => {});
    pool = null;
  }
}

module.exports = { registerIpc, disposeIpc };
