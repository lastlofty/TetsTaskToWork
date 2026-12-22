import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, strFromU8 } from 'fflate'
import { openLedger } from './db.mjs'
import { exportWorkbook } from './excel.mjs'

async function workbook(t, from, to) {
  const db = openLedger()
  t.after(db.close)
  const bytes = await exportWorkbook(db.report(from, to), from, to)
  assert.ok(Buffer.isBuffer(bytes))
  const files = unzipSync(bytes)
  return (name) => strFromU8(files['xl/' + name + '.xml'])
}

function numeric(xml, address) {
  const match = xml.match(new RegExp('<c r="' + address + '"(?: s="[0-9]+")?><v>([^<]+)</v>'))
  assert.ok(match, 'Нет числового значения в ' + address)
  return Number(match[1])
}

test('Excel сохраняет числовые показатели и расшифровки на шести листах', async (t) => {
  const xml = await workbook(t)
  const names = [...xml('workbook').matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((x) => x[1])
  assert.deepEqual(names, ['Итоги', 'Товары', 'Площадки', 'Операции', 'FIFO', 'Остатки'])
  const [summary, products, markets, ops, fifo, stock] = names.map((_, i) =>
    xml('worksheets/sheet' + (i + 1)),
  )
  assert.equal(numeric(summary, 'B3'), 1610)
  assert.equal(numeric(summary, 'B4'), 1610 / 6900)
  assert.equal(numeric(summary, 'B13'), 2800)
  assert.equal(numeric(products, 'F2'), 850)
  assert.equal(numeric(markets, 'F2'), 1410)
  assert.equal(numeric(ops, 'K5'), 300)
  assert.equal(numeric(ops, 'O5'), 650)
  assert.equal(numeric(fifo, 'I2') + numeric(fifo, 'I3'), 1800)
  assert.equal(numeric(stock, 'F3'), 1800)
  assert.match(ops, /autoFilter ref="A1:P7"/)
  assert.match(xml('styles'), /cellStyle name="Normal"/)
})

test('Экспорт за день без продаж сохраняет склад и не подменяет маржу нулём', async (t) => {
  const xml = await workbook(t, '2026-12-02', '2026-12-02')
  assert.match(xml('sharedStrings'), /с 02\.12\.2026 по 02\.12\.2026/)
  assert.match(xml('sharedStrings'), /—/)
  assert.equal(numeric(xml('worksheets/sheet1'), 'B13'), 800)
  assert.doesNotMatch(xml('worksheets/sheet4'), /<row r="2"/)
})
