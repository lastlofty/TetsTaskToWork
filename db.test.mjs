import test from 'node:test'
import assert from 'node:assert/strict'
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
    { qty: 1.5 },
    { price: Number.MAX_SAFE_INTEGER },
  ])
    assert.throws(() => db.add({ ...sale, ...patch }), RangeError)
  assert.throws(() => db.report('2026-12-07', '2026-12-01'), RangeError)
  assert.deepEqual(db.report(), before)
})
