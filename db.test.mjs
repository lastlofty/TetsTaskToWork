import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLedger } from './db.mjs'

const sale = {
  type: 'sale',
  date: '2026-12-08',
  product: 'А',
  market: 'WB',
  qty: 1,
  price: 150001,
  commission: 15000,
  logistics: 5000,
  ads: 10000,
}

function ledger(t) {
  const db = openLedger()
  t.after(db.close)
  return db
}

test('Демо: списание из двух партий без повторного начисления расходов', (t) => {
  const { operations, totals, stock } = ledger(t).report()
  assert.deepEqual(totals, { revenue: 690000, cost: 400000, expenses: 129000, profit: 161000 })
  assert.deepEqual(operations[3].allocations, [
    { id: 1, date: '2026-12-01', qty: 1, price: 80000 },
    { id: 2, date: '2026-12-03', qty: 1, price: 100000 },
  ])
  assert.deepEqual(
    stock.map((x) => [x.product, x.qty, x.value]),
    [
      ['А', 1, 100000],
      ['Б', 3, 180000],
    ],
  )
})

test('Один день: учитываем более ранние списания со всех площадок и исключаем будущие', (t) => {
  const { operations, totals, stock } = ledger(t).report('2026-12-06', '2026-12-06')
  assert.equal(operations.length, 1)
  assert.equal(operations[0].market, 'WB')
  assert.deepEqual(totals, { revenue: 150000, cost: 100000, expenses: 30000, profit: 20000 })
  assert.deepEqual(
    stock.map((x) => x.qty),
    [1, 5],
  )
})

test('Поступление задним числом обновляет FIFO и прибыль с точностью до копейки', (t) => {
  const db = ledger(t)
  db.add({ type: 'receipt', date: '2026-12-02', product: 'А', qty: 1, price: 79999 })
  const { operations, totals } = db.report()
  assert.equal(operations[4].cost, 159999)
  assert.equal(totals.profit, 181001)
  db.add(sale)
  assert.equal(db.report().totals.profit, 201002)
})

test('Ранняя продажа создаёт дефицит на более позднюю дату и целиком откатывается', (t) => {
  const db = ledger(t)
  const before = db.report()
  assert.throws(() => db.add({ ...sale, date: '2026-12-03', qty: 2 }), /2026-12-06/)
  assert.deepEqual(db.report(), before)
  db.add(sale)
  assert.equal(db.report().stock[0].qty, 0)
})

test('Невалидные данные и переполнение не изменяют отчёт', (t) => {
  const db = ledger(t)
  const before = db.report()
  for (const patch of [
    { date: '2026-02-29' },
    { ads: -1 },
    { price: 0 },
    { type: 'receipt' },
    { qty: 1.5 },
    { price: Number.MAX_SAFE_INTEGER },
  ])
    assert.throws(() => db.add({ ...sale, ...patch }), RangeError)
  assert.throws(() => db.report('2026-12-07', '2026-12-01'), RangeError)
  assert.deepEqual(db.report(), before)
})

test('Ключ запроса сохраняется при перезапуске и защищает от двойной записи', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'expim-'))
  const path = join(dir, 'test.sqlite')
  const key = 'dd2ec413-f968-4d15-b832-e36ae696ef15'
  let db = openLedger(path)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true })
  })
  assert.throws(() => db.add(sale, 'invalid'), /UUID/)
  assert.throws(() => db.add({ ...sale, qty: 2 }, key), /Недостаточно/)
  const id = db.add(sale, key)
  const before = db.report()
  db.close()
  db = openLedger(path)
  const reversed = Object.fromEntries(Object.entries(sale).reverse())
  assert.equal(db.add(reversed, key.toUpperCase()), id)
  assert.throws(() => db.add({ ...sale, ads: 0 }, key), /уже использован/)
  assert.deepEqual(db.report(), before)
  assert.equal(before.operations.length, 7)
})

test('FIFO совпадает с поштучной моделью при перемешанном вводе и нескольких партиях за день', (t) => {
  const db = ledger(t)
  const dates = ['2026-11-28', '2026-11-29', '2026-11-30']
  const history = []
  function add(op) {
    history.push({ ...op, id: db.add(op) })
  }
  for (const product of ['А', 'Б']) {
    for (const day of [2, 0, 1, 0, 1, 2]) {
      add({ type: 'receipt', product, date: dates[day], qty: 3, price: 101 + history.length })
    }
    for (const day of [2, 0, 1]) {
      add({ ...sale, product, date: dates[day], qty: 4, price: 105 })
      add({ ...sale, product, date: dates[day], qty: 1, price: 999, market: 'Ozon' })
    }
  }
  for (const date of dates) {
    const { operations, stock, totals } = db.report(date, date)
    let expectedCost = 0
    for (const balance of stock) {
      // Rank individual units in chronological order independently of the SQL and lot queue.
      const rows = history
        .filter((op) => op.product === balance.product && op.date <= date)
        .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
      const units = rows.filter((op) => op.type === 'receipt').flatMap((op) => Array(op.qty).fill(op))
      let sold = 0
      for (const op of rows.filter((x) => x.type === 'sale')) {
        const batch = units.slice(sold, sold + op.qty)
        sold += op.qty
        if (op.date !== date) continue
        const line = operations.find((x) => x.id === op.id)
        assert.deepEqual(
          line.allocations.flatMap((lot) => Array(lot.qty).fill(lot.id)),
          batch.map((unit) => unit.id),
        )
        expectedCost += batch.reduce((sum, unit) => sum + unit.price, 0)
      }
      assert.equal(balance.qty, units.length - sold)
      assert.equal(
        balance.value,
        units.slice(sold).reduce((sum, unit) => sum + unit.price, 0),
      )
    }
    assert.equal(totals.cost, expectedCost)
    assert.equal(totals.profit, 2 * (4 * 105 + 999) - expectedCost - 4 * 30000)
  }
})
