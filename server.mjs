import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { openLedger } from './db.mjs'

const ledger = openLedger(process.env.DB || 'expim.sqlite')
const port = Number(process.env.PORT || 3000)
const assets = new Map(
  Object.entries({
    '/': 'index.html',
    '/app.js': 'app.js',
    '/style.css': 'style.css',
    '/form.js': 'form.js',
    '/form.css': 'form.css',
  }),
)
const types = { js: 'text/javascript', html: 'text/html', css: 'text/css' }
createServer(async (req, res) => {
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
    const { pathname, searchParams: q } = new URL(req.url, 'http://localhost')
    if (req.method === 'GET' && assets.has(pathname)) {
      const file = assets.get(pathname)
      const data = await readFile(new URL('./public/' + file, import.meta.url))
      res.writeHead(200, { 'Content-Type': types[file.split('.')[1]] + '; charset=utf-8' })
      return res.end(data)
    }
    if (req.method === 'GET' && pathname === '/api/report') {
      return send(200, ledger.report(q.get('from') || undefined, q.get('to') || undefined))
    }
    if (req.method === 'POST' && pathname === '/api/operations') {
      if (req.headers['content-type'] !== 'application/json') return send(415, {})
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        if (body.length > 4096) return send(413, {})
      }
      const op = JSON.parse(body)
      if (!op || typeof op !== 'object' || Array.isArray(op)) throw new RangeError('Ожидается операция')
      return send(201, { id: ledger.add(op) })
    }
    send(404, {})
  } catch (e) {
    if (e instanceof SyntaxError || e instanceof RangeError) return send(400, { error: e.message })
    console.error(e)
    send(500, { error: 'Ошибка формирования отчёта' })
  }
}).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port))
