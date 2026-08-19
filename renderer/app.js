'use strict';

/**
 * Renderer. Deliberately dependency-free and deliberately thin.
 *
 * It formats, it collects input, and it calls the bridge. It does NOT decide
 * what anything costs -- the displayed totals are a preview, and the figures
 * that end up on the receipt are the ones checkout() computed from the database
 * rows. Two places computing money independently is two places to disagree.
 */

const SCALE = 3;

/** Format integer minor units for display. Mirrors src/domain/money.format. */
function format(units) {
  const negative = units < 0;
  const abs = Math.abs(units);
  const divisor = 10 ** SCALE;
  return `${negative ? '-' : ''}${Math.floor(abs / divisor)}.${String(abs % divisor).padStart(SCALE, '0')}`;
}

function parseAmount(text) {
  const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(String(text).trim());
  if (!m) return null;
  return Number(m[1]) * 10 ** SCALE + Number((m[2] || '').padEnd(SCALE, '0') || '0');
}

const el = (id) => document.getElementById(id);
const cart = new Map(); // productId -> {product, quantity}

function setStatus(text) {
  el('status').textContent = text;
}

function showError(id, message) {
  el(id).textContent = message || '';
}

function addToCart(product) {
  const existing = cart.get(product.product_id);
  const quantity = (existing ? existing.quantity : 0) + 1;
  if (quantity > product.on_hand) {
    showError('scan-error', `${product.name}: only ${product.on_hand} in stock`);
    return;
  }
  cart.set(product.product_id, { product, quantity });
  showError('scan-error', '');
  render();
}

function render() {
  const body = el('cart-body');
  body.replaceChildren();

  let subtotal = 0;
  let tax = 0;

  for (const [productId, { product, quantity }] of cart) {
    const lineNet = product.unit_price * quantity;
    // Preview only; checkout recomputes from the database rows.
    const lineTax = Math.round(lineNet * (product.tax_rate || 0));
    subtotal += lineNet;
    tax += lineTax;

    const row = document.createElement('tr');
    for (const [text, cls] of [
      [product.name, ''],
      [String(quantity), 'num'],
      [format(product.unit_price), 'num'],
      [format(lineNet + lineTax), 'num'],
    ]) {
      const cell = document.createElement('td');
      // textContent, never innerHTML: product names come from the database and
      // are not markup.
      cell.textContent = text;
      if (cls) cell.className = cls;
      row.append(cell);
    }

    const actions = document.createElement('td');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Remove ${product.name}`);
    remove.addEventListener('click', () => {
      cart.delete(productId);
      render();
    });
    actions.append(remove);
    row.append(actions);
    body.append(row);
  }

  el('cart-empty').hidden = cart.size > 0;
  el('t-subtotal').textContent = format(subtotal);
  el('t-tax').textContent = format(tax);
  el('t-total').textContent = format(subtotal + tax);
  el('pay').disabled = cart.size === 0;
}

async function loadCatalogue() {
  const result = await window.pos.listProducts();
  if (!result.ok) {
    setStatus(`catalogue unavailable: ${result.error.message}`);
    return;
  }
  const list = el('catalogue');
  list.replaceChildren();
  for (const product of result.data) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${product.name} — ${format(product.unit_price)} (${product.on_hand})`;
    button.addEventListener('click', () => addToCart(product));
    item.append(button);
    list.append(item);
  }
  setStatus(`${result.data.length} products loaded`);
}

el('scan-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = el('scan');
  const value = input.value.trim();
  input.value = '';
  input.focus();
  if (!value) return;

  const result = await window.pos.scan(value);
  if (!result.ok) {
    // A misread and an unstocked item are different problems; say which.
    showError('scan-error', result.error.message);
    return;
  }
  if (!result.data) {
    showError('scan-error', `no product with barcode ${value}`);
    return;
  }
  addToCart(result.data);
});

el('pay-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  showError('pay-error', '');
  el('receipt').textContent = '';

  const method = el('method').value;
  const tendered = parseAmount(el('tendered').value);
  if (tendered === null) {
    showError('pay-error', 'enter an amount like 12.500');
    return;
  }

  const button = el('pay');
  button.disabled = true;
  try {
    const result = await window.pos.checkout({
      // A fresh key per attempt, so a retry of THIS attempt replays rather than
      // ringing the basket up twice.
      idempotencyKey: crypto.randomUUID(),
      cashier: 'till-1',
      lines: [...cart.values()].map(({ product, quantity }) => ({
        productId: product.product_id,
        quantity,
      })),
      payments: [{ method, amount: tendered }],
    });

    if (!result.ok) {
      showError('pay-error', result.error.message);
      return;
    }

    const { sale, change } = result.data;
    el('receipt').textContent =
      `Sale #${sale.id} — total ${format(sale.total)}` +
      (change > 0 ? `, change ${format(change)}` : '');
    cart.clear();
    el('tendered').value = '';
    render();
    await loadCatalogue();
  } finally {
    button.disabled = cart.size === 0;
  }
});

render();
loadCatalogue();
