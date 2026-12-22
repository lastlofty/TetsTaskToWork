import writeExcelFile from 'write-excel-file/node'
import { insertElementMarkupAccordingToOrderOfSiblings as insertStyle } from 'write-excel-file/utility'
import { breakdown, sum, money } from './public/metrics.js'

// Excel stores only 15 significant decimal digits. Preserve exceptional amounts as text.
const integer = (n) => (Math.abs(n) >= 1e15 ? String(n) : n)
const rub = (n) =>
  Math.abs(n) >= 1e15
    ? money(n)
    : { value: n / 100, format: '#,##0.00 "₽";[Red](#,##0.00 "₽");0.00 "₽"' }
const ratio = (x) =>
  x.revenue ? { value: x.profit / x.revenue, format: '0.0%;[Red](0.0%);0.0%' } : '—'
const product = (x) => 'Товар ' + x.product
const localDate = (iso) => iso.split('-').reverse().join('.')
function date(iso) {
  // Excel represents 1900 as a leap year. Use an explicit UTC serial to avoid timezone shifts.
  if (iso < '1900-01-01') return iso
  return {
    value: Date.parse(iso) / 86400000 + (iso < '1900-03-01' ? 25568 : 25569),
    format: 'dd.mm.yyyy',
  }
}

const header = { textColor: '#FFFFFF', backgroundColor: '#153A51', fontWeight: 'bold', height: 25 }
function table(sheet, labels, rows) {
  if (rows.length >= 1048576)
    throw new RangeError('Слишком много строк для Excel. Сократите период.')
  return {
    sheet,
    columns: labels.map((label) => ({ width: Math.max(label.length + 6, 21) })),
    showGridLines: false,
    stickyRowsCount: 1,
    autoFilter:
      rows.length > 0
        ? { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: labels.length } }
        : false,
    orientation: 'landscape',
    data: [
      labels.map((value) => ({ value, ...header })),
      ...rows.map((row, i) =>
        row.map((cell) => ({
          height: 20,
          backgroundColor: i % 2 ? '#EFF5F8' : '#FFFFFF',
          ...(cell && typeof cell === 'object' ? cell : { value: cell }),
        })),
      ),
    ],
  }
}

function overview({ stock, totals }, sales, from, to) {
  const period = [from && 'с ' + localDate(from), to && 'по ' + localDate(to)]
    .filter(Boolean)
    .join(' ')
  const rows = [
    ['Период', period || 'Весь период'],
    ['Прибыль', rub(totals.profit)],
    ['Маржинальность', ratio(totals)],
    ['Выручка', rub(totals.revenue)],
    ['Себестоимость FIFO', rub(totals.cost)],
    ['Расходы', rub(totals.expenses)],
    ['Комиссия', rub(sum(sales, 'commission'))],
    ['Логистика', rub(sum(sales, 'logistics'))],
    ['Реклама', rub(sum(sales, 'ads'))],
    ['Продано, шт.', integer(sum(sales, 'qty'))],
    ['Остаток на конец, шт.', integer(sum(stock, 'qty'))],
    ['Стоимость остатка', rub(sum(stock, 'value'))],
    ...stock.map((x) => [product(x) + ' · остаток', rub(x.value)]),
  ]
  const summary = table('Итоги', ['EXPIM', 'Управленческий отчёт'], rows)
  summary.columns = [{ width: 34 }, { width: 40 }]
  summary.autoFilter = false
  for (const i of [2, 3, 12]) {
    for (const cell of summary.data[i])
      Object.assign(cell, { backgroundColor: '#D8F4EA', textColor: '#10594D', fontWeight: 'bold' })
  }
  return summary
}

function groups(sales, dimension) {
  const byProduct = dimension === 'product'
  return table(
    byProduct ? 'Товары' : 'Площадки',
    [
      byProduct ? 'Товар' : 'Площадка',
      'Продано, шт.',
      'Выручка',
      'Себестоимость',
      'Расходы',
      'Прибыль',
      'Маржинальность',
    ],
    breakdown(sales, dimension).map((x) => [
      x.name,
      integer(x.qty),
      rub(x.revenue),
      rub(x.cost),
      rub(x.expenses),
      rub(x.profit),
      ratio(x),
    ]),
  )
}

// Provide Excel's named Normal style for readers that require a default cell style.
function withNormalStyle(xml) {
  if (xml.includes('<cellStyles ')) return xml
  const base =
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  const name =
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
  for (const style of [base, name]) xml = insertStyle(xml, 'xl/styles.xml', 'styleSheet', style)
  return xml
}

export async function exportWorkbook(report, from, to) {
  const { operations, stock } = report
  const sales = operations.filter((x) => x.type === 'sale')
  const sheets = [
    overview(report, sales, from, to),
    groups(sales, 'product'),
    groups(sales, 'market'),
    table(
      'Операции',
      [
        '№ операции',
        'Дата',
        'Тип',
        'Товар',
        'Площадка',
        'Количество, шт.',
        'Цена за шт.',
        'Сумма закупки',
        'Выручка',
        'Себестоимость',
        'Комиссия',
        'Логистика',
        'Реклама',
        'Расходы',
        'Прибыль',
        'Маржинальность',
      ],
      operations.map((x) => {
        const sale = x.type === 'sale'
        return [
          integer(x.id),
          date(x.date),
          sale ? 'Продажа' : 'Поступление',
          product(x),
          x.market ?? '',
          integer(x.qty),
          rub(x.price),
          sale ? null : rub(x.qty * x.price),
          ...(sale
            ? [
                rub(x.revenue),
                rub(x.cost),
                rub(x.commission),
                rub(x.logistics),
                rub(x.ads),
                rub(x.expenses),
                rub(x.profit),
                ratio(x),
              ]
            : Array(8).fill(null)),
        ]
      }),
    ),
    table(
      'FIFO',
      [
        '№ продажи',
        'Дата продажи',
        'Товар',
        'Площадка',
        '№ поступления',
        'Дата поступления',
        'Списано, шт.',
        'Цена закупки',
        'Себестоимость',
      ],
      sales.flatMap((x) =>
        x.allocations.map((lot) => [
          integer(x.id),
          date(x.date),
          product(x),
          x.market,
          integer(lot.id),
          date(lot.date),
          integer(lot.qty),
          rub(lot.price),
          rub(lot.qty * lot.price),
        ]),
      ),
    ),
    table(
      'Остатки',
      ['Товар', '№ поступления', 'Дата поступления', 'Остаток, шт.', 'Цена закупки', 'Стоимость'],
      stock.flatMap((x) =>
        x.lots.length
          ? x.lots.map((lot) => [
              product(x),
              integer(lot.id),
              date(lot.date),
              integer(lot.qty),
              rub(lot.price),
              rub(lot.qty * lot.price),
            ])
          : [[product(x), null, null, 0, null, rub(0)]],
      ),
    ),
  ]
  const feature = { files: { transform: { 'xl/styles.xml': { transform: withNormalStyle } } } }
  return writeExcelFile(sheets, { features: [feature] }).toBuffer()
}
