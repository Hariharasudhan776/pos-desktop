# pos-desktop

**A point-of-sale till: Electron + Node.js + PostgreSQL. 55 tests, including the ones that matter — two cashiers racing for the last unit in stock, and a double-clicked payment button.**

A POS is a small application with unforgiving requirements. It handles money, so
it cannot round badly. It runs on several tills at once, so it cannot oversell.
It is operated at speed by someone with a queue in front of them, so it cannot
charge twice when a button is pressed twice. This repo is built around those
three problems rather than around the screen.

```bash
cp .env.example .env      # PGPASSWORD if your PostgreSQL needs one
npm install
npm run seed              # create the database, apply the schema, load a catalogue
npm start                 # launch the till
```

| command | what it does |
|---|---|
| `npm test` | 40 unit tests — money, barcodes, cart totalling, splitting |
| `npm run test:all` | the above plus 15 integration tests against real PostgreSQL |
| `npm run smoke` | boots Electron headless, asserts the renderer mounted, exits 0/1 |
| `npm run migrate` | schema only, no seed data |

## The three problems

### Money is never a float

`0.1 + 0.2 !== 0.3` in IEEE-754. Every amount is an integer count of minor units
— Oman trades in baisa, so 1.250 rial is the integer `1250` — from parse to
display, and the database columns are `bigint` to match.

The interesting part is not the representation, it is the **rounding policy**.
Splitting 10.000 three ways cannot be done in equal parts, and rounding each
share independently gives 3.333 × 3 = 9.999. One baisa vanishes. Every split in
this codebase goes through `money.allocate()`, which distributes the remainder
one unit at a time and is [tested against all 1,407 combinations of amount and
divisor](test/money.test.js) to prove nothing is ever lost or invented.

`money.parse()` also **refuses a float**: `parse(0.1)` throws rather than
guessing, because by the time a float reaches it the precision is already gone.

### It cannot oversell

Reading stock and then writing it is a read-modify-write race. Two tills
scanning the last unit at the same moment will both see "1 available" and both
sell it.

`checkout()` takes `SELECT ... FROM products WHERE id = ANY($1) ORDER BY id FOR
UPDATE` **before** reading stock, so the second transaction waits for the first
to commit and then correctly finds zero. The `ORDER BY id` is load-bearing: two
transactions grabbing the same locks in opposite orders deadlock, and a deadlock
under load is much harder to diagnose than a wait.

[The test fires both checkouts simultaneously](test/integration/checkout.test.js)
and asserts exactly one succeeds, the other fails with `INSUFFICIENT_STOCK`, and
stock lands on zero rather than going negative.

### A double-click must not charge twice

The caller supplies an `idempotencyKey`. Replaying it returns the original sale
instead of creating a second one. Two *concurrent* requests with the same key are
also handled: one commits, the other trips the unique index and recovers by
returning the committed sale, so neither caller ever sees a raw constraint
violation.

## Other decisions worth the words

**Stock is an append-only ledger, not a counter.** `UPDATE products SET stock =
stock - 1` throws away *why* the number changed. When a physical count disagrees
with the system — and eventually it always does — a ledger can be replayed and
audited. A counter can only be overwritten. Current stock is a view
(`product_stock`) that sums movements, so it cannot drift out of agreement with
its own history. Reconciling a count records the *difference* as a
`count_adjustment`, preserving the discrepancy instead of hiding it.

**Prices come from the database, never from the caller.** `checkout()` accepts
product ids and quantities only. A renderer is not a trusted source of what
something costs; [a test passes a forged `unitPrice` and asserts it is
ignored](test/integration/checkout.test.js).

**Discount before tax, and tax rounded per line.** Taxing before discounting
collects tax on money the customer never paid. Rounding tax on the total instead
of per line leaves the printed lines not adding up to the printed total, and a
customer checking a receipt by hand should always reach the footer.

**Every barcode scan is check-digit validated.** A scanner is a keyboard that
types digits; it has no idea whether it read the label correctly, and a smudged
read produces plausible-looking digits. A misread is reported as *a misread*, not
as "product not found" — only one of those means "scan it again". A test mutates
every digit of a valid EAN-13 to every other value and confirms all 117
single-digit substitutions are caught.

**The renderer is sandboxed.** `nodeIntegration: false`,
`contextIsolation: true`, `sandbox: true`, and a strict CSP with no remote
origins. The renderer reaches four named IPC channels and nothing else —
there is deliberately no `query(sql)` on the bridge. `npm run smoke` asserts
`window.require` is unreachable, so the guarantee is tested rather than assumed.

**Overpayment is refused on cards.** You cannot hand back card change, so a card
overpayment is an error rather than a silent rounding gain. Change is only given
up to the cash actually tendered.

## Layout

```
src/domain/      pure logic, no database: money, barcode, cart, split
src/data/        pool (with the bigint parser), products, inventory, sales
src/main/        Electron main process, preload bridge, IPC handlers
renderer/        dependency-free UI
db/001_schema.sql  schema, with the reasoning in comments
test/            40 unit tests
test/integration/  15 tests against real PostgreSQL
```

`src/domain` has no knowledge of PostgreSQL or Electron, which is why the money
and splitting rules can be tested exhaustively in milliseconds. The integration
tests are deliberately **not** mocked: the behaviour under test is the database's
— row locks, rollback, unique constraints — and a mock would only prove the mock
works.

## What is not here

Being explicit, since a portfolio project that pretends to be a product is
worse than one that doesn't:

- **No authentication.** `cashier` is a string the caller supplies. Real tills
  need operator login and an audit trail tied to it.
- **No refunds or voids.** The ledger is designed for them — a return is just a
  positive movement — but the flow is not built.
- **No receipt printing or cash-drawer control.** Both mean ESC/POS over
  serial or USB, which needs hardware to develop against.
- **One schema file, not tracked migrations.** The app is one release old;
  numbered migrations for a schema that has never been deployed would be theatre.
- **The integration tests need a live PostgreSQL** and create their own
  `pos_desktop_test` database. They are excluded from `npm test` for that reason.

## License

MIT
