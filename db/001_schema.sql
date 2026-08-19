-- ---------------------------------------------------------------------------
-- pos-desktop : schema
--
-- Two decisions here are worth stating explicitly, because both are the kind of
-- thing that is very expensive to change once a shop has been trading on it.
--
-- 1. MONEY IS bigint MINOR UNITS, never numeric or double precision.
--    Oman trades in baisa (1 rial = 1000 baisa), so a price of 1.250 is stored
--    as 1250. `double precision` cannot represent 0.1 exactly and a till that
--    is out by a fraction of a baisa at close of business is a real problem for
--    a real person. `numeric` would be exact, but node-postgres returns it as a
--    string, which invites an accidental parseFloat somewhere downstream.
--
-- 2. STOCK IS AN APPEND-ONLY LEDGER, not a mutable counter on the product row.
--    `UPDATE products SET stock = stock - 1` throws away the reason the number
--    changed. When a count disagrees with the system -- and it always
--    eventually does -- a ledger can be replayed and audited, and a counter
--    cannot. Current stock is derived by summing movements, and kept fast with
--    an index rather than a denormalised column.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS products (
    id          bigserial PRIMARY KEY,
    barcode     text        NOT NULL UNIQUE,
    sku         text        NOT NULL UNIQUE,
    name        text        NOT NULL,
    unit_price  bigint      NOT NULL CHECK (unit_price >= 0),
    tax_rate    numeric(5,4) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 1),
    active      boolean     NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- Every movement of stock, ever. Positive quantity is stock in (delivery,
-- customer return, stock-count correction up); negative is stock out (sale,
-- wastage, correction down).
CREATE TABLE IF NOT EXISTS stock_movements (
    id          bigserial PRIMARY KEY,
    product_id  bigint      NOT NULL REFERENCES products (id),
    quantity    integer     NOT NULL CHECK (quantity <> 0),
    reason      text        NOT NULL CHECK (reason IN ('delivery', 'sale', 'return', 'wastage', 'count_adjustment')),
    sale_id     bigint,
    note        text,
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- PostgreSQL does not index the referencing side of a foreign key, and
-- "current stock for this product" is the single hottest query in the app.
CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements (product_id);

CREATE TABLE IF NOT EXISTS sales (
    id            bigserial PRIMARY KEY,
    -- Supplied by the client so a double-click, a retried IPC call, or a
    -- reconnect cannot ring up the same basket twice. See sales.checkout().
    idempotency_key text      NOT NULL UNIQUE,
    subtotal      bigint      NOT NULL CHECK (subtotal >= 0),
    discount      bigint      NOT NULL DEFAULT 0 CHECK (discount >= 0),
    tax           bigint      NOT NULL DEFAULT 0 CHECK (tax >= 0),
    total         bigint      NOT NULL CHECK (total >= 0),
    cashier       text        NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sale_lines (
    id          bigserial PRIMARY KEY,
    sale_id     bigint  NOT NULL REFERENCES sales (id) ON DELETE CASCADE,
    product_id  bigint  NOT NULL REFERENCES products (id),
    -- Denormalised on purpose: a receipt must still print correctly after the
    -- product is renamed or repriced. This is history, not a live reference.
    name        text    NOT NULL,
    quantity    integer NOT NULL CHECK (quantity > 0),
    unit_price  bigint  NOT NULL CHECK (unit_price >= 0),
    discount    bigint  NOT NULL DEFAULT 0 CHECK (discount >= 0),
    tax         bigint  NOT NULL DEFAULT 0 CHECK (tax >= 0),
    line_total  bigint  NOT NULL CHECK (line_total >= 0)
);

CREATE INDEX IF NOT EXISTS idx_sale_lines_sale ON sale_lines (sale_id);

CREATE TABLE IF NOT EXISTS payments (
    id       bigserial PRIMARY KEY,
    sale_id  bigint NOT NULL REFERENCES sales (id) ON DELETE CASCADE,
    method   text   NOT NULL CHECK (method IN ('cash', 'card', 'voucher', 'bank_transfer')),
    amount   bigint NOT NULL CHECK (amount > 0)
);

CREATE INDEX IF NOT EXISTS idx_payments_sale ON payments (sale_id);

-- Current stock, derived. A view rather than a column, so it cannot drift out
-- of agreement with the ledger it is supposed to summarise.
CREATE OR REPLACE VIEW product_stock AS
SELECT p.id            AS product_id,
       p.barcode,
       p.sku,
       p.name,
       p.unit_price,
       p.tax_rate,
       p.active,
       COALESCE(SUM(m.quantity), 0)::bigint AS on_hand
  FROM products p
  LEFT JOIN stock_movements m ON m.product_id = p.id
 GROUP BY p.id;
