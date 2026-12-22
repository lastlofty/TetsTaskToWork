PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
BEGIN IMMEDIATE;

CREATE TABLE IF NOT EXISTS products (
  code TEXT PRIMARY KEY
) STRICT;

CREATE TABLE IF NOT EXISTS operations (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('receipt', 'sale')),
  date TEXT NOT NULL CHECK(date(date, '+0 days') IS date),
  product TEXT NOT NULL REFERENCES products(code),
  qty INTEGER NOT NULL CHECK(qty > 0),
  price INTEGER NOT NULL CHECK(price > 0),
  market TEXT CHECK(market IN ('Ozon','WB')),
  CHECK((type = 'sale') = (market IS NOT NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS by_product ON operations(product, date, type, id);
CREATE INDEX IF NOT EXISTS by_date ON operations(date, type, id);

CREATE TABLE IF NOT EXISTS requests (
  request_id TEXT PRIMARY KEY,
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  operation_id INTEGER NOT NULL UNIQUE REFERENCES operations(id)
) STRICT;

-- One cost breakdown per sale in the demo dataset. All amounts in kopecks.
CREATE TABLE IF NOT EXISTS fees (
  sale INTEGER PRIMARY KEY REFERENCES operations(id),
  commission INTEGER NOT NULL CHECK(commission >= 0),
  logistics INTEGER NOT NULL CHECK(logistics >= 0),
  ads INTEGER NOT NULL CHECK(ads >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS allocations (
  sale INTEGER NOT NULL REFERENCES operations(id),
  receipt INTEGER NOT NULL REFERENCES operations(id),
  qty INTEGER NOT NULL CHECK(qty > 0),
  PRIMARY KEY(sale, receipt)
) STRICT;
CREATE INDEX IF NOT EXISTS by_receipt ON allocations(receipt);

CREATE INDEX IF NOT EXISTS sale_order ON operations(product,date,id) WHERE type='sale';
CREATE INDEX IF NOT EXISTS receipt_order ON operations(product,date,id) WHERE type='receipt';

-- Maintain one counter per document to avoid summing all past sales of a large
-- lot on every insert. Backfill pre-existing journals once, under the write lock.
CREATE TEMP TABLE migrating AS
SELECT 1 WHERE NOT EXISTS (
  SELECT 1 FROM sqlite_schema WHERE name='allocation_totals' AND type='table'
);

CREATE TABLE IF NOT EXISTS allocation_totals (
  operation_id INTEGER PRIMARY KEY REFERENCES operations(id),
  allocated INTEGER NOT NULL CHECK(allocated >= 0)
) STRICT;

INSERT INTO allocation_totals(operation_id, allocated)
SELECT o.id, coalesce(
  CASE o.type
    WHEN 'sale' THEN (SELECT sum(qty) FROM allocations WHERE sale=o.id)
    ELSE (SELECT sum(qty) FROM allocations WHERE receipt=o.id)
  END, 0)
FROM migrating CROSS JOIN operations o;

CREATE VIEW IF NOT EXISTS open_lots AS
SELECT o.id, o.product, o.date, o.qty-t.allocated AS qty, o.price
FROM operations o JOIN allocation_totals t ON t.operation_id=o.id
WHERE o.type='receipt' AND o.qty>t.allocated;

-- The journal is append-only. Reject REPLACE as well as in-place changes.
CREATE TRIGGER IF NOT EXISTS protect_operation_id BEFORE INSERT ON operations
WHEN EXISTS (SELECT 1 FROM operations WHERE id=NEW.id)
BEGIN
  SELECT RAISE(ABORT,'Operation already exists');
END;

CREATE TRIGGER IF NOT EXISTS immutable_operation BEFORE UPDATE ON operations
BEGIN
  SELECT RAISE(ABORT,'Immutable operation');
END;

CREATE TRIGGER IF NOT EXISTS keep_operation BEFORE DELETE ON operations
BEGIN
  SELECT RAISE(ABORT,'Immutable operation');
END;

CREATE TRIGGER IF NOT EXISTS initialize_allocation AFTER INSERT ON operations
BEGIN
  -- Older databases allowed a price of zero in the table CHECK.
  SELECT RAISE(ABORT,'Invalid operation price') WHERE NEW.price<=0;
  INSERT INTO allocation_totals VALUES(NEW.id,0);
END;

CREATE TRIGGER IF NOT EXISTS fees_insert AFTER INSERT ON fees
WHEN NOT EXISTS (SELECT 1 FROM operations WHERE id=NEW.sale AND type='sale')
BEGIN
  SELECT RAISE(ABORT,'Fees require a sale');
END;

CREATE TRIGGER IF NOT EXISTS fees_update AFTER UPDATE ON fees
WHEN NEW.sale<>OLD.sale OR NOT EXISTS (SELECT 1 FROM operations WHERE id=NEW.sale AND type='sale')
BEGIN
  SELECT RAISE(ABORT,'Fees require a sale');
END;

CREATE TRIGGER IF NOT EXISTS keep_fees BEFORE DELETE ON fees
BEGIN
  SELECT RAISE(ABORT,'Cannot remove sale fees');
END;

-- SQLite REPLACE may implicitly delete another row without firing its DELETE
-- trigger. Do not allow this to bypass the counter or move an existing pair.
CREATE TRIGGER IF NOT EXISTS unique_allocation_insert BEFORE INSERT ON allocations
WHEN EXISTS (SELECT 1 FROM allocations WHERE sale=NEW.sale AND receipt=NEW.receipt)
  OR EXISTS (SELECT 1 FROM allocations WHERE rowid=NEW.rowid)
BEGIN
  SELECT RAISE(ABORT,'Duplicate allocation');
END;

CREATE TRIGGER IF NOT EXISTS unique_allocation_update BEFORE UPDATE ON allocations
WHEN EXISTS (SELECT 1 FROM allocations WHERE sale=NEW.sale AND receipt=NEW.receipt
             AND rowid<>OLD.rowid)
  OR NEW.rowid<>OLD.rowid
BEGIN
  SELECT RAISE(ABORT,'Duplicate allocation');
END;

CREATE VIEW IF NOT EXISTS valid_allocations AS
SELECT a.sale, a.receipt
FROM allocations a
JOIN operations s ON s.id=a.sale AND s.type='sale'
JOIN operations r ON r.id=a.receipt AND r.type='receipt'
JOIN allocation_totals st ON st.operation_id=s.id AND st.allocated<=s.qty
JOIN allocation_totals rt ON rt.operation_id=r.id AND rt.allocated<=r.qty
WHERE s.product=r.product AND r.date<=s.date;

CREATE TRIGGER IF NOT EXISTS allocate_insert AFTER INSERT ON allocations
BEGIN
  UPDATE allocation_totals SET allocated=allocated+NEW.qty
    WHERE operation_id IN (NEW.sale,NEW.receipt);
  SELECT RAISE(ABORT,'Invalid allocation') WHERE NOT EXISTS (
    SELECT 1 FROM valid_allocations WHERE sale=NEW.sale AND receipt=NEW.receipt
  );
END;

CREATE TRIGGER IF NOT EXISTS allocate_update AFTER UPDATE ON allocations
BEGIN
  UPDATE allocation_totals SET allocated=allocated-OLD.qty
    WHERE operation_id IN (OLD.sale,OLD.receipt);
  UPDATE allocation_totals SET allocated=allocated+NEW.qty
    WHERE operation_id IN (NEW.sale,NEW.receipt);
  SELECT RAISE(ABORT,'Invalid allocation') WHERE NOT EXISTS (
    SELECT 1 FROM valid_allocations WHERE sale=NEW.sale AND receipt=NEW.receipt
  );
END;

CREATE TRIGGER IF NOT EXISTS allocate_delete AFTER DELETE ON allocations
BEGIN
  UPDATE allocation_totals SET allocated=allocated-OLD.qty
    WHERE operation_id IN (OLD.sale,OLD.receipt);
END;

-- Each sale must be fully covered, with each pair matching the exact
-- overlap of the receipt and sale ranges in the product's FIFO sequence.
CREATE TEMP TABLE migration_check (
  valid INTEGER CONSTRAINT invalid_legacy_ledger CHECK(valid=1)
);
CREATE VIEW IF NOT EXISTS ledger_integrity(valid) AS
SELECT
  NOT EXISTS (SELECT 1 FROM pragma_foreign_key_check)
  AND NOT EXISTS (
    SELECT 1 FROM operations o LEFT JOIN allocation_totals t ON o.id=t.operation_id
    LEFT JOIN fees f ON f.sale=o.id
    WHERE o.price<=0 OR t.operation_id IS NULL
      OR t.allocated<>coalesce(CASE o.type
        WHEN 'sale' THEN (SELECT sum(qty) FROM allocations WHERE sale=o.id)
        ELSE (SELECT sum(qty) FROM allocations WHERE receipt=o.id)
      END,0)
      OR (o.type='sale' AND (t.allocated<>o.qty OR f.sale IS NULL))
      OR (o.type='receipt' AND f.sale IS NOT NULL)
  )
  AND NOT EXISTS (
    WITH ranges AS (
      SELECT id, qty, sum(qty) OVER (PARTITION BY product,type ORDER BY date,id) AS last_unit
      FROM operations
    )
    SELECT 1 FROM allocations a
    LEFT JOIN valid_allocations v USING(sale,receipt)
    JOIN ranges s ON s.id=a.sale JOIN ranges r ON r.id=a.receipt
    WHERE v.sale IS NULL OR a.qty<>min(s.last_unit,r.last_unit)
      -max(s.last_unit-s.qty,r.last_unit-r.qty)
  );
INSERT OR ROLLBACK INTO migration_check
SELECT valid FROM migrating CROSS JOIN ledger_integrity;
DROP TABLE migration_check;
DROP TABLE migrating;
COMMIT;
