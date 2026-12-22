// Fixed in-memory workload. Times exclude process startup, fixture setup and report verification.
import assert from 'node:assert/strict'
import { openLedger } from './db.mjs'

const count = 2000
const sales = Array.from({ length: count }, () => ({
  type: 'sale',
  date: '2027-01-02',
  qty: 1,
  product: 'А',
  price: 15000,
  market: 'WB',
  commission: 1000,
  logistics: 0,
  ads: 0,
}))
const keys = sales.map(() => crypto.randomUUID())

function run(batch) {
  const db = openLedger()
  try {
    db.add({ type: 'receipt', product: 'А', qty: count, price: 10000, date: '2027-01-01' })
    const start = performance.now()
    if (batch) db.addBatch(sales, keys)
    else sales.forEach((op, i) => db.add(op, keys[i]))
    const elapsed = performance.now() - start
    const report = db.report()
    // The first unit is the remaining demo lot, 1,000 ₽ instead of 100 ₽.
    assert.equal(report.totals.profit, 161000 + count * 4000 - 90000)
    assert.equal(report.stock[0].qty, 1)
    return { elapsed, report }
  } finally {
    db.close()
  }
}

const times = [[], []]
for (let i = 0; i < 5; i++) {
  const single = run(false)
  const batch = run(true)
  assert.deepEqual(batch.report, single.report)
  times[0].push(single.elapsed)
  times[1].push(batch.elapsed)
}
const [single, batch] = times.map((values) => values.sort((a, b) => a - b)[2])
console.log('2000 продаж, SQLite в памяти, медиана 5 прогонов')
console.log(
  'По одной, мс',
  single.toFixed(1),
  'Пакетом, мс',
  batch.toFixed(1),
  'Ускорение',
  (single / batch).toFixed(2),
)
