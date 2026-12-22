PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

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
