import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openLedger } from './db.mjs'
import { margin, money, breakdown } from './public/metrics.js'

test('Маржа округляется от точной дроби, включая убыток и нулевую выручку', () => {
  assert.equal(margin({ profit: 23, revenue: 2000 }), '1,2 %')
  assert.equal(margin({ profit: -23, revenue: 2000 }), '−1,2 %')
  assert.equal(margin({ profit: 0, revenue: 0 }), '—')
  assert.equal(money(-1), '-0,01 ₽')
  assert.equal(money(Number.MAX_SAFE_INTEGER).replaceAll(/\s/g, ''), '90071992547409,91₽')
})
test('Сводка по товарам и площадкам использует суммы продаж, а не среднюю маржу', (t) => {
  const db = openLedger()
  t.after(db.close)
  const { operations, totals } = db.report()
  const sales = operations.filter((x) => x.type === 'sale')
  const rows = (key) =>
    breakdown(sales, key).map((x) => [x.name, x.qty, x.revenue, x.cost, x.expenses, x.profit, margin(x)])
  assert.deepEqual(rows('product'), [
    ['Товар А', 3, 450000, 280000, 85000, 85000, '18,9 %'],
    ['Товар Б', 2, 240000, 120000, 44000, 76000, '31,7 %'],
  ])
  assert.deepEqual(rows('market'), [
    ['Ozon', 4, 540000, 300000, 99000, 141000, '26,1 %'],
    ['Wildberries', 1, 150000, 100000, 30000, 20000, '13,3 %'],
  ])
  assert.equal(margin(totals), '23,3 %')
})
