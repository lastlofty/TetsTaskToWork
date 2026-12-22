import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from './server.mjs'
import { openLedger } from './db.mjs'

async function start(t) {
  const ledger = openLedger()
  const server = createApp(ledger).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    ledger.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port
  return {
    get: (path) => fetch(base + path),
    batch: (rows) =>
      fetch(base + '/api/operations/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(rows),
      }),
    post: (body, headers = {}) =>
      fetch(base + '/api/operations', {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
        body,
      }),
  }
}
const sale = JSON.stringify({
  type: 'sale',
  date: '2026-12-08',
  product: 'А',
  qty: 1,
  price: 150001,
  market: 'WB',
  ads: 300,
  commission: 250,
  logistics: 0,
})
test('HTTP: повтор доставки одной продажи списывает только одну единицу', async (t) => {
  const { get, post } = await start(t)
  const headers = { 'Idempotency-Key': crypto.randomUUID() }
  const responses = await Promise.all([post(sale, headers), post(sale, headers)])
  for (const res of responses) {
    assert.equal(res.status, 201)
    assert.deepEqual(await res.json(), { id: 7 })
  }
  const report = await (await get('/api/report?from=2026-12-08')).json()
  assert.equal(report.stock[0].qty, 0)
  assert.deepEqual(report.totals, { revenue: 150001, cost: 100000, expenses: 550, profit: 49451 })
  assert.equal((await post(sale)).status, 400)
  const history = await (await get('/api/report?to=2026-12-07')).json()
  assert.equal(history.stock[0].qty, 1)
  assert.equal(history.totals.profit, 161000)
})
test('HTTP: ошибки данных и протокола не изменяют журнал', async (t) => {
  const { get, post } = await start(t)
  assert.equal((await get('/')).status, 200)
  assert.equal((await get('/expim.sqlite')).status, 404)
  assert.equal((await get('/api/report?from=2026-03-32')).status, 400)
  assert.equal((await post(sale, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post(sale, { origin: 'https://example.org' })).status, 403)
  assert.equal((await post('я'.repeat(2100))).status, 413)
  for (const body of ['{', 'null', '[]', '{}', sale.replace('150001', '1.25')]) {
    const res = await post(body)
    assert.equal(res.status, 400)
    assert.ok((await res.json()).error)
  }
  assert.equal((await (await get('/api/report')).json()).operations.length, 6)
})

test('HTTP: пакет обрабатывается целиком, повтор не меняет остатки', async (t) => {
  const { get, batch } = await start(t)
  const report = async () => (await get('/api/report')).json()
  const before = await report()
  const receipt = {
    type: 'receipt',
    product: 'А',
    qty: 1,
    price: 20000,
    date: '2026-12-08',
    requestId: crypto.randomUUID(),
  }
  const order = { ...JSON.parse(sale), qty: 2, requestId: crypto.randomUUID() }
  for (const invalid of [
    [],
    [receipt, { ...order, qty: 3 }],
    [receipt, JSON.parse(sale)],
    Array(2001).fill(null),
  ]) {
    assert.equal((await batch(invalid)).status, 400)
    assert.deepEqual(await report(), before)
  }
  // Input order differs from FIFO order. Only the complete batch has sufficient stock.
  for (let i = 0; i < 2; i++) {
    const response = await batch([order, receipt])
    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), { ids: [7, 8] })
  }
  const after = await report()
  assert.equal(after.operations.length, 8)
  assert.equal(after.stock[0].qty, 0)
  assert.equal(after.totals.cost, 520000)
  assert.equal(
    (
      await batch([
        { ...receipt, requestId: crypto.randomUUID() },
        { ...order, qty: 1 },
      ])
    ).status,
    400,
  )
  assert.deepEqual(await report(), after)
})

test('HTTP: файл Excel использует проверенные границы отчёта', async (t) => {
  const { get } = await start(t)
  for (const [query, name] of [
    ['', 'all'],
    ['?from=2026-12-06&to=2026-12-06', '2026-12-06_2026-12-06'],
    ['?to=2025-01-01', 'start_2025-01-01'],
  ]) {
    const response = await get('/api/report.xlsx' + query)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /spreadsheetml\.sheet/)
    assert.equal(
      response.headers.get('content-disposition'),
      'attachment; filename="EXPIM-' + name + '.xlsx"',
    )
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(bytes.length, Number(response.headers.get('content-length')))
    assert.equal(bytes.readUInt32LE(0), 0x04034b50)
  }
  assert.equal((await get('/api/report.xlsx?from=2026-12-10&to=2026-12-01')).status, 400)
})
