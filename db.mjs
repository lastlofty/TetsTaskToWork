import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'

const sql = (name) => readFileSync(new URL(name, import.meta.url), 'utf8')
const products = ['А', 'Б']
const demo = [
  ['receipt', '01', 'А', 1, 800],
  ['receipt', '03', 'А', 3, 1000],
  ['receipt', '04', 'Б', 5, 600],
  ['sale', '05', 'А', 2, 1500, 'Ozon', 300, 100, 150],
  ['sale', '06', 'А', 1, 1500, 'WB', 150, 50, 100],
  ['sale', '07', 'Б', 2, 1200, 'Ozon', 240, 120, 80],
]

function checkDate(date) {
  if (
    typeof date !== 'string' ||
    !/^[1-9]\d{3}-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw new RangeError('Укажите существующую дату в формате ГГГГ-ММ-ДД')
}

function normalize(op) {
  if (!['receipt', 'sale'].includes(op?.type)) throw new RangeError('Неизвестный тип операции')
  checkDate(op.date)
  if (!products.includes(op.product)) throw new RangeError('Неизвестный товар')
  if (!Number.isSafeInteger(op.qty) || op.qty <= 0)
    throw new RangeError('Количество должно быть целым и положительным')
  const { type, date, product, qty, price, market, commission, logistics, ads } = op
  const fields = { type, date, product, qty, price }
  const money = [price]
  if (op.type === 'sale') {
    if (!['Ozon', 'WB'].includes(op.market)) throw new RangeError('Выберите площадку')
    money.push(commission, logistics, ads)
    Object.assign(fields, { market, commission, logistics, ads })
  } else if ([market, commission, logistics, ads].some((x) => x != null)) {
    throw new RangeError('Площадку и расходы можно указать только для продажи')
  }
  if (!money.every((x) => Number.isSafeInteger(x) && x >= 0))
    throw new RangeError('Цена и расходы должны быть целыми неотрицательными суммами в копейках')
  if (op.price === 0) throw new RangeError('Цена должна быть больше нуля')
  if (!Number.isSafeInteger(op.qty * op.price)) throw new RangeError('Слишком большая сумма')
  return fields
}

export function openLedger(path = ':memory:') {
  const db = new DatabaseSync(path)
  db.exec(sql('schema.sql'))
  const lines = db.prepare(sql('report.sql'))
  const stock = db.prepare(`
    WITH used AS (
      SELECT a.receipt, sum(a.qty) AS qty
      FROM allocations a JOIN operations s ON s.id = a.sale
      WHERE s.date <= :end GROUP BY a.receipt
    )
    SELECT r.product, r.id, r.date, r.price, r.qty - coalesce(u.qty, 0) AS qty
    FROM operations r LEFT JOIN used u ON u.receipt = r.id
    WHERE r.type = 'receipt' AND r.date <= :end AND r.qty > coalesce(u.qty, 0)
    ORDER BY r.date, r.id`)

  function transaction(begin, work) {
    db.exec(begin)
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      if (db.isTransaction !== false) db.exec('ROLLBACK')
      throw error
    }
  }

  function rebuild(product) {
    db.prepare(
      'DELETE FROM allocations WHERE sale IN (SELECT id FROM operations WHERE product = ?)',
    ).run(product)
    const allocate = db.prepare('INSERT INTO allocations VALUES (?, ?, ?)')
    // Dates have day precision. Receive all lots before sales on the same day.
    const history = db.prepare('SELECT * FROM operations WHERE product = ? ORDER BY date, type, id')
    const lots = []
    let head = 0
    for (const op of history.all(product)) {
      if (op.type === 'receipt') {
        lots.push(op)
        continue
      }
      let remaining = op.qty
      while (remaining > 0) {
        const lot = lots[head]
        if (!lot)
          throw new RangeError(
            `Недостаточно товара ${product} на ${op.date}. Не хватает ${remaining} шт.`,
          )
        const qty = Math.min(remaining, lot.qty)
        allocate.run(op.id, lot.id, qty)
        remaining -= qty
        lot.qty -= qty
        if (!lot.qty) head++
      }
    }
  }

  function insert({ type, date, product, qty, price, market, commission, logistics, ads }) {
    const { lastInsertRowid: id } = db
      .prepare(
        `
      INSERT INTO operations(type,date,product,qty,price,market) VALUES (?,?,?,?,?,?)
    `,
      )
      .run(type, date, product, qty, price, type === 'sale' ? market : null)
    if (type === 'sale')
      db.prepare('INSERT INTO fees VALUES (?,?,?,?)').run(id, commission, logistics, ads)
    return id
  }

  transaction('BEGIN IMMEDIATE', () => {
    if (db.prepare('SELECT 1 FROM operations LIMIT 1').get()) return
    for (const code of products) db.prepare('INSERT OR IGNORE INTO products VALUES (?)').run(code)
    for (const [type, day, product, qty, price, market, commission = 0, logistics = 0, ads = 0] of demo)
      insert({
        type,
        date: '2026-12-' + day,
        product,
        qty,
        price: price * 100,
        market,
        commission: commission * 100,
        logistics: logistics * 100,
        ads: ads * 100,
      })
    products.forEach(rebuild)
  })

  function add(input, requestId) {
    const op = normalize(input)
    if (requestId !== undefined) {
      const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      if (typeof requestId !== 'string' || !uuidV4.test(requestId))
        throw new RangeError('Ключ запроса должен быть UUID v4')
      requestId = requestId.toLowerCase()
    }
    return transaction('BEGIN IMMEDIATE', () => {
      // Take the write lock before checking the key so concurrent retries serialize.
      if (requestId) {
        const prior = db.prepare('SELECT * FROM requests WHERE request_id = ?').get(requestId)
        if (prior) {
          if (prior.payload !== JSON.stringify(op))
            throw new RangeError('Ключ запроса уже использован для другой операции')
          return prior.operation_id
        }
      }
      const id = insert(op)
      // Upper bound on every possible report total and inventory count.
      const bounds = db.prepare(`
        SELECT sum(qty) AS units, sum(qty * price) + coalesce(sum(commission),0)
          + coalesce(sum(logistics),0) + coalesce(sum(ads),0) AS amount
        FROM operations LEFT JOIN fees ON sale = id`)
      bounds.setReadBigInts(true)
      const { units, amount } = bounds.get()
      if (units > Number.MAX_SAFE_INTEGER || amount > Number.MAX_SAFE_INTEGER)
        throw new RangeError('Превышен предел точного расчёта')
      rebuild(op.product)
      if (requestId)
        db.prepare('INSERT INTO requests VALUES (?, ?, ?)').run(requestId, JSON.stringify(op), id)
      return id
    })
  }

  function report(start = '1000-01-01', end = '9999-12-31') {
    checkDate(start)
    checkDate(end)
    if (start > end) throw new RangeError('Начало периода позже его окончания')
    return transaction('BEGIN', () => {
      const operations = lines
        .all({ start, end })
        .map((row) => ({ ...row, allocations: JSON.parse(row.allocations) }))
      const totals = { revenue: 0, cost: 0, expenses: 0, profit: 0 }
      for (const row of operations) for (const key of Object.keys(totals)) totals[key] += row[key]
      const balances = products.map((product) => ({ product, qty: 0, value: 0, lots: [] }))
      for (const { product, ...lot } of stock.all({ end })) {
        const balance = balances.find((item) => item.product === product)
        balance.qty += lot.qty
        balance.value += lot.qty * lot.price
        balance.lots.push(lot)
      }
      return { operations, totals, stock: balances }
    })
  }

  return { add, report, close: () => db.close() }
}
