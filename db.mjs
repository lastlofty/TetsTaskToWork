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
  try {
    db.exec(sql('schema.sql'))
  } catch (error) {
    db.close()
    throw error
  }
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

  // The earlier sales retain their allocations. The last receipt they touched is
  // a lower bound for all available lots, including any newly backdated receipts.
  // SQLite seeks only to the day for (date,id) >= (?,?). Split the range
  // so thousands of rows on the same day don't need to be scanned again.
  function suffix(select) {
    return `${select} AND date = :date AND id >= :id
            UNION ALL ${select} AND date > :date`
  }
  const affected = suffix(
    "SELECT id, date, qty FROM operations WHERE product = :product AND type = 'sale'",
  )
  const sales = db.prepare(`${affected} ORDER BY date, id`)
  const clear = db.prepare(`DELETE FROM allocations WHERE sale IN (SELECT id FROM (${affected}))`)
  const anchor = db.prepare(`
    SELECT r.date, r.id FROM allocations a JOIN operations r ON r.id = a.receipt
    WHERE a.sale = (
      SELECT id FROM operations
      WHERE product = :product AND type = 'sale' AND (date, id) < (:date, :id)
      ORDER BY date DESC, id DESC LIMIT 1
    )
    ORDER BY r.date DESC, r.id DESC LIMIT 1`)
  const available = suffix('SELECT id, date, qty FROM open_lots WHERE product = :product')
  const nextLots = db.prepare(`${available} ORDER BY date, id LIMIT 64`)
  const allocate = db.prepare('INSERT INTO allocations VALUES (?, ?, ?)')
  const document = db.prepare(`
    INSERT INTO operations(type,date,product,qty,price,market) VALUES (?,?,?,?,?,?)`)
  const fees = db.prepare('INSERT INTO fees VALUES (?,?,?,?)')

  function rebuild(product, { date = '', id = 0 } = {}) {
    const start = { product, date, id }
    const pending = sales.all(start)
    if (!pending.length) return
    clear.run(start)
    let cursor = anchor.get(start) ?? { date: '', id: 0 }
    let lots = []
    let head = 0
    for (const op of pending) {
      let remaining = op.qty
      while (remaining > 0) {
        // Materialize a bounded page before mutating the underlying allocations.
        if (head === lots.length) {
          lots = nextLots.all({ product, date: cursor.date, id: cursor.id })
          head = 0
        }
        const lot = lots[head]
        if (!lot || lot.date > op.date)
          throw new RangeError(
            `Недостаточно товара ${product} на ${op.date}. Не хватает ${remaining} шт.`,
          )
        const qty = Math.min(remaining, lot.qty)
        allocate.run(op.id, lot.id, qty)
        remaining -= qty
        lot.qty -= qty
        if (!lot.qty) {
          cursor = lot
          head++
        }
      }
    }
  }

  function insert({ type, date, product, qty, price, market, commission, logistics, ads }) {
    const { lastInsertRowid: id } = document.run(type, date, product, qty, price, market ?? null)
    if (type === 'sale') fees.run(id, commission, logistics, ads)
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
    for (const product of products) rebuild(product)
  })

  const findRequest = db.prepare('SELECT * FROM requests WHERE request_id = ?')
  const remember = db.prepare('INSERT INTO requests VALUES (?, ?, ?)')
  const version = db.prepare('PRAGMA data_version')
  const bounds = db.prepare(`
    SELECT coalesce(sum(qty * price),0) + coalesce(sum(commission),0)
      + coalesce(sum(logistics),0) + coalesce(sum(ads),0) AS amount
    FROM operations LEFT JOIN fees ON sale = id`)
  bounds.setReadBigInts(true)
  let committed
  const integrity = db.prepare('SELECT valid FROM ledger_integrity')
  let verified
  // Check a consistent snapshot on first use and after writes by other connections.
  // Local writes maintain the same invariants inside their transaction.
  function checkedRevision() {
    const revision = version.get().data_version
    if (verified !== revision) {
      if (!integrity.get().valid)
        throw new Error('Нарушена целостность журнала. Проверьте распределения FIFO и расходы.')
      verified = revision
    }
    return revision
  }

  function addBatch(inputs, requestIds) {
    if (!Array.isArray(inputs)) throw new RangeError('Ожидается массив операций')
    if (requestIds !== undefined && (!Array.isArray(requestIds) || requestIds.length !== inputs.length))
      throw new RangeError('Число ключей должно совпадать с числом операций')
    const ops = Array.from(inputs, normalize)
    const keys = Array.from(requestIds ?? [], (key) => {
      const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      if (typeof key !== 'string' || !uuidV4.test(key))
        throw new RangeError('Ключ запроса должен быть UUID v4')
      return key.toLowerCase()
    })

    const result = transaction('BEGIN IMMEDIATE', () => {
      // The write lock serializes retries. Refresh the bound if another connection wrote.
      const revision = checkedRevision()
      let amount = committed?.revision === revision ? committed.amount : bounds.get().amount
      const changes = new Map()
      const ids = ops.map((op, i) => {
        const key = keys[i]
        const payload = key && JSON.stringify(op)
        const prior = key && findRequest.get(key)
        if (prior) {
          if (prior.payload !== payload)
            throw new RangeError('Ключ запроса уже использован для другой операции')
          return prior.operation_id
        }

        // All prices are at least one kopeck, so this also bounds total units.
        amount += BigInt(op.qty * op.price)
        if (op.type === 'sale') amount += BigInt(op.commission) + BigInt(op.logistics) + BigInt(op.ads)
        if (amount > Number.MAX_SAFE_INTEGER) throw new RangeError('Превышен предел точного расчёта')

        const id = insert(op)
        if (key) remember.run(key, payload, id)
        // Existing same-day sales were funded by earlier lots. New receipts are last
        // among that day's lots, so only later days and newly inserted sales can change.
        const first = changes.get(op.product)
        if (!first || op.date < first.date) changes.set(op.product, { date: op.date, id })
        return id
      })
      for (const [product, start] of changes) rebuild(product, start)
      return { ids, revision, amount }
    })
    committed = { revision: result.revision, amount: result.amount }
    return result.ids
  }

  function add(op, requestId) {
    return addBatch([op], requestId === undefined ? undefined : [requestId])[0]
  }

  function report(start = '1000-01-01', end = '9999-12-31') {
    checkDate(start)
    checkDate(end)
    if (start > end) throw new RangeError('Начало периода позже его окончания')
    return transaction('BEGIN', () => {
      checkedRevision()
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

  return { add, addBatch, report, close: () => db.close() }
}
