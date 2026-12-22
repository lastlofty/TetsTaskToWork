import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { exportWorkbook } from './excel.mjs'
import { openLedger } from './db.mjs'

const assets = new Map(
  Object.entries({
    '/': 'index.html',
    '/app.js': 'app.js',
    '/metrics.js': 'metrics.js',
    '/style.css': 'style.css',
    '/form.js': 'form.js',
    '/fifo.js': 'fifo.js',
    '/fifo.css': 'fifo.css',
    '/form.css': 'form.css',
  }),
)
const types = { js: 'text/javascript', html: 'text/html', css: 'text/css' }
export function createApp(ledger) {
  return createServer(async (req, res) => {
    const port = req.socket.localPort
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    )
    function send(status, data) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    try {
      if (!['localhost:' + port, '127.0.0.1:' + port].includes(req.headers.host)) return send(403, {})
      if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
        return send(403, { error: 'Запрос с другого адреса' })
      const { pathname, searchParams: q } = new URL(req.url, 'http://localhost')
      if (req.method === 'GET' && assets.has(pathname)) {
        const file = assets.get(pathname)
        const data = await readFile(new URL('./public/' + file, import.meta.url))
        res.writeHead(200, { 'Content-Type': types[file.split('.')[1]] + '; charset=utf-8' })
        return res.end(data)
      }
      if (req.method === 'GET' && ['/api/report', '/api/report.xlsx'].includes(pathname)) {
        const from = q.get('from') || undefined
        const to = q.get('to') || undefined
        const report = ledger.report(from, to)
        if (pathname === '/api/report') return send(200, report)
        const workbook = await exportWorkbook(report, from, to)
        const period = from || to ? [from || 'start', to || 'end'].join('_') : 'all'
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="EXPIM-' + period + '.xlsx"',
          'Content-Length': workbook.length,
        })
        return res.end(workbook)
      }
      const batch = pathname === '/api/operations/batch'
      if (req.method === 'POST' && (batch || pathname === '/api/operations')) {
        const limit = batch ? 1024 * 1024 : 4096
        const mediaType = req.headers['content-type']?.split(';')[0].trim().toLowerCase()
        if (mediaType !== 'application/json') return send(415, { error: 'Ожидается JSON' })
        if (Number(req.headers['content-length']) > limit)
          return send(413, { error: 'Слишком большой документ' })
        let body = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          body += chunk
          if (Buffer.byteLength(body) > limit) return send(413, { error: 'Слишком большой документ' })
        }
        const op = JSON.parse(body)
        if (batch) {
          if (!Array.isArray(op) || !op.length || op.length > 2000)
            throw new RangeError('Ожидается массив из 1–2000 операций')
          const ids = ledger.addBatch(
            op,
            op.map((row) => row?.requestId),
          )
          return send(201, { ids })
        }
        if (!op || typeof op !== 'object' || Array.isArray(op))
          throw new RangeError('Ожидается операция')
        return send(201, { id: ledger.add(op, req.headers['idempotency-key']) })
      }
      send(404, {})
    } catch (e) {
      if (e instanceof SyntaxError) return send(400, { error: 'Неверный формат JSON' })
      if (e instanceof RangeError) return send(400, { error: e.message })
      console.error(e)
      send(500, { error: 'Ошибка формирования отчёта' })
    }
  })
}

if (import.meta.main) {
  const ledger = openLedger(process.env.DB || 'expim.sqlite')
  const server = createApp(ledger)
  server.listen(Number(process.env.PORT || 3000), '127.0.0.1', () =>
    console.log('http://127.0.0.1:' + server.address().port),
  )
}
