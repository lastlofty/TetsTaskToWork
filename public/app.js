import { sum, margin, money, breakdown } from './metrics.js'
import { fifo } from './fifo.js'
import { openForm } from './form.js'
const $ = (s) => document.querySelector(s)
const from = $('#from'),
  to = $('#to'),
  view = $('#view'),
  dialog = $('#detail')
const nav = [...document.querySelectorAll('nav button')]
let page = 0,
  group = 'product',
  filter = 'all',
  data,
  revision = 0
const date = (d) => d.split('-').reverse().join('.')
const sale = (x) => x.type === 'sale'
const product = (x) => 'Товар ' + x.product
const market = (x) => (x.market === 'WB' ? 'Wildberries' : x.market)
const sign = (n) => (n < 0 ? 'red' : 'green')
const empty = '<p>За этот период операций нет</p>'
const noSales = '<p>В этом периоде нет продаж</p>'
const fees = [
  ['commission', 'Комиссия', '#584bea'],
  ['logistics', 'Логистика', '#32b9ae'],
  ['ads', 'Реклама', '#ffad54'],
]
const share = (amount, total) => (total ? margin({ profit: amount, revenue: total }) : '—')
const paths = [
  'M4 16l6-6 4 4 7-8m-7 0h7v7',
  'M3 6h17v13H3z M3 6l14-3v3 M20 11h-6v4h6',
  'M4 7h16M4 12h16M4 17h10',
  'M3 8l9-5 9 5-9 5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5M12 12v10',
]
function card(i, title, value, note, action) {
  return `<button class="card ${action === 'profit' && value < 0 ? 'loss' : ''}" data-action="${action}"><span><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[i]}"/></svg>${title}</span><b>${money(value)}</b><small>${note}</small></button>`
}
function table(labels, rows, placeholder = empty) {
  return rows.length
    ? `<div class="scroll"><table><thead><tr>${labels
        .split('|')
        .map((v) => '<th>' + v + '</th>')
        .join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
    : placeholder
}
function row(action, ...cells) {
  return `<tr data-action="${action}"><td><button>${cells[0]}</button></td>${cells
    .slice(1)
    .map((c) => `<td>${c}</td>`)
    .join('')}<td>›</td></tr>`
}
function tabs(options, active) {
  return (
    '<div class="tabs">' +
    Object.entries(options)
      .map(([k, v]) => `<button aria-pressed="${active === k}" data-action="${k}">${v}</button>`)
      .join('') +
    '</div>'
  )
}
function expenses(rows, total) {
  let angle = 0
  const slices = fees.map(([key, , color]) => {
    const start = angle
    if (total) angle += (sum(rows, key) / total) * 360
    return `${color} ${start}deg ${angle}deg`
  })
  return `<section><h2>Структура расходов</h2><div class="expenses ${total >= 1000000 ? 'large' : ''}">
    <div class="ring" style="background:${total ? 'conic-gradient(' + slices.join(',') + ')' : '#eee'}"><b>${money(total)}</b></div>
    <div>${fees.map(([key, name, color]) => `<button data-action="${key}"><i style="background:${color}"></i>${name}<small>${share(sum(rows, key), total)}</small><b>${money(sum(rows, key))}</b></button>`).join('')}</div>
    </div></section>`
}
function overview() {
  const { operations, stock, totals: t } = data
  const sales = operations.filter(sale)
  const groups = breakdown(sales, group)
  const max = Math.max(1, ...groups.map((g) => Math.max(g.revenue, Math.abs(g.profit))))
  return `<div class="cards">
    ${card(0, 'Прибыль', t.profit, 'Маржинальность ' + margin(t), 'profit')}
    ${card(1, 'Выручка', t.revenue, 'Продано ' + sum(sales, 'qty') + ' шт.', 'revenue')}
    ${card(3, 'Себестоимость', t.cost, t.revenue ? share(t.cost, t.revenue) + ' выручки' : 'FIFO', 'cost')}
    ${card(2, 'Расходы', t.expenses, t.revenue ? share(t.expenses, t.revenue) + ' выручки' : 'Без себестоимости', 'expenses')}
    ${card(4, 'В остатках', sum(stock, 'value'), sum(stock, 'qty') + ' шт. на конец периода', 'stock')}
  </div><div class="charts"><section><div class="line"><h2>Результаты продаж</h2>
  ${tabs({ product: 'Товары', market: 'Площадки' }, group)}</div>
  <div class="legend"><i></i>Выручка<i></i>Прибыль${groups.some((g) => g.profit < 0) ? '<i class="negative"></i>Убыток' : ''}</div>
  ${groups.map((g) => `<button class="bars ${max >= 10000000 ? 'large' : ''}" data-action="group-${g.key}"><b>${g.name}</b><span>${[g.revenue, g.profit].map((n) => `<span><em style="width:${(Math.abs(n) / max) * 100}%;${n < 0 ? 'background:#e75462' : ''}"></em>${money(n)}</span>`).join('')}</span></button>`).join('') || noSales}
  </section>${expenses(sales, t.expenses)}</div>
  <section><div class="line summary-title"><h2>${group === 'product' ? 'Финансы по товарам' : 'Финансы по площадкам'}</h2><small>По убыванию прибыли</small></div>${table(
    (group === 'product' ? 'Товар' : 'Площадка') +
      '|Продано|Выручка|Себестоимость|Расходы|Прибыль|Маржа|',
    groups.map((g) =>
      row(
        'group-' + g.key,
        g.name,
        g.qty + ' шт.',
        money(g.revenue),
        money(g.cost),
        money(g.expenses),
        `<b class="${sign(g.profit)}">${money(g.profit)}</b>`,
        margin(g),
      ),
    ),
    noSales,
  )}</section>`
}
function lots(rows) {
  return rows
    .map((l) =>
      line(
        '№' + l.id + ' · ' + date(l.date),
        l.qty + ' × ' + money(l.price) + ' = ' + money(l.qty * l.price),
      ),
    )
    .join('')
}
function inventory() {
  return `<section><h2>Склад на ${to.value ? date(to.value) : 'конец периода'}</h2>
    ${table(
      'Товар|Партий|Количество|Стоимость FIFO|',
      data.stock.map((x) =>
        row('lot-' + x.product, product(x), x.lots.length, x.qty + ' шт.', money(x.value)),
      ),
    )}
    ${line('Всего в остатках', money(sum(data.stock, 'value')))}</section>`
}
const operationLabel = (x) => `№${x.id} · ${date(x.date)}`
function journal() {
  const rows = data.operations.filter((x) => filter === 'all' || filter === x.type).reverse()
  return `<section>${tabs({ all: 'Все', sale: 'Продажи', receipt: 'Поступления' }, filter)}
  ${table(
    '№ и дата|Операция|Товар|Площадка|Кол-во|Цена|Сумма|',
    rows.map((x) =>
      row(
        'op-' + x.id,
        operationLabel(x),
        sale(x) ? 'Продажа' : 'Поступление',
        product(x),
        market(x) || '—',
        x.qty + ' шт.',
        money(x.price),
        money(x.qty * x.price),
      ),
    ),
  )}</section>`
}
const line = (key, value) => `<div class="item"><span>${key}</span><b>${value}</b></div>`
function show(title, html) {
  const previous = dialog.open ? $('article').innerHTML : null
  const position = dialog.scrollTop
  const back = $('#back')
  back.hidden = !previous
  back.onclick = () => {
    $('article').innerHTML = previous
    back.hidden = true
    dialog.scrollTop = position
    $('#close').focus({ preventScroll: true })
  }
  $('article').innerHTML = '<h2 id="detail-title">' + title + '</h2>' + html
  if (!dialog.open) dialog.showModal()
  else back.focus()
  dialog.scrollTop = 0
}
function operation(x) {
  const basic =
    line(product(x), date(x.date)) + line(x.qty + ' × ' + money(x.price), money(x.qty * x.price))
  if (!sale(x)) return show('Поступление №' + x.id, basic)
  show(
    'Продажа №' + x.id + ' · ' + market(x),
    basic +
      '<h3>Себестоимость FIFO</h3>' +
      fifo(x) +
      line('Итого списано', money(x.cost)) +
      '<h3>Расходы</h3>' +
      fees.map(([k, name]) => line(name, money(x[k]))).join('') +
      line('Итого расходов', money(x.expenses)) +
      '<h3>Прибыль</h3>' +
      line([x.revenue, x.cost, x.expenses].map(money).join(' − '), money(x.profit)) +
      line('Маржинальность', margin(x)),
  )
}
function handle(e) {
  const action = e.target.closest('[data-action]')?.dataset.action
  if (!action) return
  const [key, id] = action.split('-')
  if (key === 'stock') return navigate(2)
  if (['product', 'market'].includes(key)) {
    group = key
    render()
    view.querySelector('[aria-pressed=true]').focus({ preventScroll: true })
    return
  }
  if (['all', 'sale', 'receipt'].includes(key)) {
    filter = key
    render()
    view.querySelector('[aria-pressed=true]').focus({ preventScroll: true })
    return
  }
  if (key === 'op') return operation(data.operations.find((x) => x.id === Number(id)))
  if (key === 'lot') {
    const x = data.stock.find((x) => x.product === id)
    return show(product(x) + ' · остатки', lots(x.lots) + line(x.qty + ' шт.', money(x.value)))
  }
  const rows = data.operations.filter((x) => sale(x) && (!id || x[group] === id))
  const metric = id ? 'profit' : key
  const title = id
    ? group === 'market'
      ? market(rows[0])
      : product(rows[0])
    : { profit: 'Прибыль', revenue: 'Выручка', cost: 'Себестоимость FIFO', expenses: 'Расходы' }[key] ||
      fees.find((f) => f[0] === key)[1]
  show(
    title,
    (metric === 'profit'
      ? line('Выручка', money(sum(rows, 'revenue'))) +
        line('Себестоимость FIFO', money(sum(rows, 'cost'))) +
        line('Расходы', money(sum(rows, 'expenses'))) +
        line('Маржинальность', margin({ revenue: sum(rows, 'revenue'), profit: sum(rows, 'profit') })) +
        '<h3>Прибыль по продажам</h3>'
      : '') +
      rows
        .map(
          (x) =>
            `<button class="drill" data-action="op-${x.id}">${line(
              `${operationLabel(x)}<small>${product(x)} · ${market(x)} · ${x.qty} шт.</small>`,
              money(x[metric]) + ' ›',
            )}</button>`,
        )
        .join('') +
      line(metric === 'profit' ? 'Прибыль' : 'Итого', money(sum(rows, metric))),
  )
}
function render() {
  if (!data) return
  view.innerHTML = [overview, journal, inventory][page]()
  for (const table of view.querySelectorAll('table')) {
    const labels = Array.from(table.tHead.rows[0].cells, (cell) => cell.textContent)
    for (const row of table.tBodies[0].rows) {
      for (const cell of row.cells) cell.dataset.label = labels[cell.cellIndex]
    }
  }
}
function navigate(i) {
  page = i
  nav.forEach((b, j) => {
    b.classList.toggle('active', i === j)
    if (i === j) b.setAttribute('aria-current', 'page')
    else b.removeAttribute('aria-current')
  })
  $('h1').textContent = nav[i].textContent
  render()
}
async function request(url, options) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), ...options })
  const result = await res.json()
  if (!res.ok) throw Error(result.error || 'Ошибка запроса')
  return result
}
const download = $('#export')
const period = () => new URLSearchParams({ from: from.value, to: to.value })
let downloading = false
download.onclick = async () => {
  if (!data || downloading) return
  const error = $('main [role=alert]')
  error.hidden = true
  downloading = download.disabled = true
  $('#export span').textContent = 'Готовим…'
  try {
    const response = await fetch('/api/report.xlsx?' + period(), { signal: AbortSignal.timeout(60000) })
    if (!response.ok) throw Error('Ошибка экспорта')
    const file = URL.createObjectURL(await response.blob())
    const link = document.createElement('a')
    link.href = file
    link.download =
      response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] || 'EXPIM.xlsx'
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(file), 60000)
  } catch {
    error.hidden = false
    error.textContent = 'Не удалось скачать отчёт. Повторите попытку.'
  } finally {
    downloading = false
    download.disabled = !data
    $('#export span').textContent = 'Excel'
  }
}
async function refresh() {
  const current = ++revision
  const error = $('main [role=alert]')
  error.hidden = true
  $('#status').textContent = ''
  data = null
  download.disabled = true
  view.replaceChildren()
  view.setAttribute('aria-busy', 'true')
  try {
    if (!from.validity.valid || !to.validity.valid) throw Error('Укажите полные даты с 1000 по 9999 год')
    const report = await request('/api/report?' + period())
    if (current !== revision) return
    data = report
    render()
  } catch (e) {
    if (current !== revision) return
    data = null
    view.replaceChildren()
    error.hidden = false
    error.textContent =
      e.name === 'TimeoutError' || e instanceof TypeError
        ? 'Не удалось загрузить отчёт. Проверьте подключение и повторите запрос.'
        : e.message
  } finally {
    if (current === revision) {
      view.removeAttribute('aria-busy')
      download.disabled = !data || downloading
    }
  }
}
nav.forEach((b, i) => (b.onclick = () => navigate(i)))
view.onclick = dialog.onclick = handle
$('#close').onclick = () => dialog.close()
from.onchange = to.onchange = refresh
$('#reset').onclick = () => {
  from.value = to.value = ''
  refresh()
}
$('#add').onclick = () => {
  const keys = new Map()
  openForm(
    async (op) => {
      const body = JSON.stringify(op)
      if (!keys.has(body)) keys.set(body, crypto.randomUUID())
      const { id } = await request('/api/operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': keys.get(body) },
        body,
      })
      const reset =
        !from.validity.valid ||
        !to.validity.valid ||
        op.date < from.value ||
        (to.value && op.date > to.value)
      if (reset) from.value = to.value = ''
      filter = 'all'
      await refresh()
      $('#status').textContent =
        'Операция №' + id + ' сохранена.' + (reset ? ' Показан весь период.' : '')
    },
    (to.validity.valid && to.value) ||
      data?.operations.at(-1)?.date ||
      (from.validity.valid && from.value) ||
      '2026-12-07',
  )
}
navigate(0)
refresh()
