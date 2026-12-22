import { openLedger } from './db.mjs'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')
// Only the original tables, without counters, guards or views.
const legacy =
  schema.split('CREATE INDEX IF NOT EXISTS sale_order')[0].replace('price > 0', 'price >= 0') + 'COMMIT;'

function fixture(t, sql = schema) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(sql)
  db.exec(`
    INSERT INTO products VALUES ('А'), ('Б');
    INSERT INTO operations VALUES
      (1,'receipt','2026-12-01','А',2,800,NULL),
      (2,'receipt','2026-12-02','А',3,900,NULL),
      (3,'receipt','2026-12-03','А',1,950,NULL),
      (4,'receipt','2026-12-01','Б',3,600,NULL),
      (5,'sale',   '2026-12-02','А',3,1500,'WB'),
      (6,'sale',   '2026-12-02','А',1,1700,'Ozon');
    INSERT INTO fees VALUES (5,10,20,30),(6,20,30,40);
    INSERT INTO allocations VALUES (5,1,2),(5,2,1),(6,2,1);
  `)
  return db
}

function counts(db) {
  return db
    .prepare('SELECT allocated FROM allocation_totals ORDER BY operation_id')
    .all()
    .map((row) => row.allocated)
}
const expected = [2, 2, 0, 0, 3, 1]

test('SQL: запрещены неверные типы, даты, товары и превышения по продаже или партии', (t) => {
  const db = fixture(t)
  db.exec('DELETE FROM allocations WHERE sale=6')
  for (const pair of ['1,2,1', '6,5,1', '6,3,1', '6,4,1', '6,1,1', '6,2,2']) {
    assert.throws(() => db.exec('INSERT INTO allocations VALUES (' + pair + ')'), /Invalid allocation/)
  }
  db.exec('INSERT INTO allocations VALUES (6,2,1)')
  for (const change of ['sale=1', 'receipt=5', 'receipt=3', 'receipt=4', 'receipt=1', 'qty=2']) {
    assert.throws(
      () => db.exec('UPDATE allocations SET ' + change + ' WHERE sale=6'),
      /Invalid allocation/,
    )
  }
  assert.deepEqual(counts(db), expected)
  db.exec('UPDATE allocations SET qty=1 WHERE sale=5 AND receipt=1')
  db.exec('UPDATE allocations SET receipt=1 WHERE sale=6')
  assert.deepEqual(counts(db), [2, 1, 0, 0, 2, 1])
})

test('SQL: REPLACE не обходит защиту, расходы принадлежат продаже, документы неизменны', (t) => {
  const db = fixture(t)
  for (const sql of [
    'INSERT INTO fees VALUES(1,1,1,1)',
    'UPDATE fees SET sale=1 WHERE sale=6',
    'DELETE FROM fees WHERE sale=5',
    'UPDATE operations SET qty=1 WHERE id=5',
    "UPDATE operations SET product='Б' WHERE id=1",
    'DELETE FROM operations WHERE id=2',
    "REPLACE INTO operations VALUES(1,'receipt','2026-12-01','А',8,20,NULL)",
    'REPLACE INTO allocations VALUES(5,1,1)',
    'UPDATE OR REPLACE allocations SET receipt=2 WHERE sale=5 AND receipt=1',
    'REPLACE INTO allocations(rowid,sale,receipt,qty) SELECT rowid,6,1,1 FROM allocations WHERE sale=5 AND receipt=1',
    'UPDATE OR REPLACE allocations SET rowid=(SELECT rowid FROM allocations WHERE sale=6) WHERE sale=5 AND receipt=1',
  ])
    assert.throws(() => db.exec(sql), /Fees|fees|Immutable|already exists|Duplicate allocation/)
  assert.deepEqual(counts(db), expected)
})

test('Миграция: старые партии и продажи получают корректные счётчики ровно один раз', (t) => {
  const db = fixture(t, legacy)
  db.exec(schema)
  db.exec(schema)
  assert.deepEqual(counts(db), expected)
  assert.deepEqual(
    db
      .prepare('SELECT id,qty FROM open_lots ORDER BY id')
      .all()
      .map((row) => [row.id, row.qty]),
    [
      [2, 1],
      [3, 1],
      [4, 3],
    ],
  )
  assert.throws(() => db.exec('UPDATE allocations SET receipt=4 WHERE sale=6'), /Invalid allocation/)
  assert.throws(
    () => db.exec("INSERT INTO operations VALUES (7,'receipt','2026-12-01','А',1,0,NULL)"),
    /price/,
  )
})

test('Миграция: некорректный старый журнал отклоняется без частичного изменения схемы', (t) => {
  for (const corrupt of [
    'DELETE FROM allocations WHERE sale=6',
    'UPDATE allocations SET receipt=4 WHERE sale=6',
    'UPDATE allocations SET receipt=3 WHERE sale=6',
    'UPDATE allocations SET qty=2 WHERE sale=6',
    'DELETE FROM fees WHERE sale=6',
    'INSERT INTO fees VALUES (1,0,0,0)',
    // Quantities balance but the first sale skipped an older unit.
    'UPDATE allocations SET qty=1 WHERE sale=5 AND receipt=1; UPDATE allocations SET qty=2 WHERE sale=5 AND receipt=2; UPDATE allocations SET receipt=1 WHERE sale=6',
  ]) {
    const db = fixture(t, legacy)
    db.exec(corrupt)
    assert.throws(() => db.exec(schema), /invalid_legacy_ledger/)
    assert.equal(db.isTransaction, false)
    assert.equal(
      db.prepare("SELECT name FROM sqlite_schema WHERE name='allocation_totals'").get(),
      undefined,
    )
  }
})

test('Внешнее изменение распределений блокирует ошибочный отчёт и запись до восстановления', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'expim-audit-'))
  const path = join(dir, 'journal.sqlite')
  const ledger = openLedger(path)
  const other = new DatabaseSync(path)
  t.after(() => {
    other.close()
    ledger.close()
    rmSync(dir, { recursive: true })
  })
  const before = ledger.report()
  other.exec('DELETE FROM allocations WHERE sale=4 AND receipt=1')
  assert.throws(() => ledger.report('2026-12-06'), /целостность/)
  assert.throws(
    () => ledger.add({ type: 'receipt', product: 'А', qty: 1, price: 200, date: '2026-12-08' }),
    /целостность/,
  )
  other.exec('INSERT INTO allocations VALUES (4,1,1)')
  assert.deepEqual(ledger.report(), before)
  other.exec('UPDATE allocation_totals SET allocated=0 WHERE operation_id=1')
  assert.throws(() => ledger.report(), /целостность/)
})
