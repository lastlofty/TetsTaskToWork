// Optional acceptance test. Never connects to the user's database.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { openLedger } = require('./db.mjs')
const { createApp } = require('./server.mjs')

async function check() {
  const db = openLedger()
  const server = createApp(db).listen(0, '127.0.0.1')
  let browser
  try {
    await once(server, 'listening')
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1280, height: 880 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err))
    page.setDefaultTimeout(4000)
    await page.goto('http://127.0.0.1:' + server.address().port)
    const read = async (s) => (await page.innerText(s)).replaceAll(/\s/g, '')
    const click = (s) => page.click(s)
    const fill = (s, v) => page.fill(s, v)
    assert.equal(await read('.card b'), '1610₽')
    if (process.env.PREVIEW) await page.screenshot({ path: 'overview.png', fullPage: true })
    await click('.card')
    assert.match(await read('article'), /СебестоимостьFIFO4000₽/)
    await click('.drill')
    assert.match(await read('article'), /1800₽.*650₽/)
    assert.equal(await page.locator('.fifo-bar i').count(), 2)
    assert.equal(await read('.fifo-cost span'), '44,4%')
    assert.match(await read('.fifo'), /800₽.*44,4%.*1000₽.*55,6%/)
    if (process.env.PREVIEW) {
      await page.setViewportSize({ width: 1280, height: 1100 })
      await page.locator('#detail').screenshot({ path: 'fifo.png' })
    }
    await click('#back')
    assert.equal(await page.locator('.drill').count(), 3)
    await click('#close')
    await click('[data-action=cost]')
    assert.match(await read('article'), /1800₽.*1000₽.*1200₽.*4000₽/)
    await click('#close')
    await click('[data-action=market]')
    assert.match(await read('table'), /Ozon.*1410₽.*Wildberries.*200₽/)
    for (const width of [1280, 1024, 768, 375, 320]) {
      await page.setViewportSize({ width, height: 720 })
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'overflow ' + width,
      )
    }
    await fill('#to', '2026-12-04')
    await page.waitForSelector('text=В этом периоде нет продаж')
    assert.equal(await read('[data-action=stock] b'), '6800₽')
    await fill('#from', '2026-12-06')
    await page.waitForSelector('main [role=alert]')
    assert.ok(await page.isDisabled('#export'))
    await fill('#to', '2026-12-06')
    assert.equal(await read('.card b'), '200₽')
    const [download] = await Promise.all([page.waitForEvent('download'), click('#export')])
    assert.equal(download.suggestedFilename(), 'EXPIM-2026-12-06_2026-12-06.xlsx')
    assert.equal(await download.failure(), null)
    const chunks = []
    for await (const chunk of await download.createReadStream()) chunks.push(chunk)
    assert.equal(Buffer.concat(chunks).readUInt32LE(0), 0x04034b50)
    await click('#reset')
    await page.waitForSelector('.card')
    await click('#add')
    await fill('[name=price]', '111')
    // Lose the first response after a successful commit.
    await page.route(
      '**/api/operations',
      async (route) => {
        const response = await route.fetch()
        assert.equal(response.status(), 201)
        await route.abort()
      },
      { times: 1 },
    )
    await click('.op-submit')
    await page.waitForSelector('.op-error:not(:empty)')
    await click('.op-submit')
    await page.waitForSelector('.operation-dialog', { state: 'detached' })
    assert.equal(db.report().operations.length, 7)
    assert.equal(await read('[data-action=stock] b'), '2911₽')
    await click('#add')
    await click('label:has([value=sale])')
    await fill('[name=price]', '1800,01')
    await click('.op-submit')
    await page.waitForSelector('.operation-dialog', { state: 'detached' })
    assert.equal(await read('.card b'), '2410,01₽')
    await click('#add')
    await click('label:has([value=sale])')
    await fill('[name=qty]', '2')
    await fill('[name=price]', '100')
    await click('.op-submit')
    await page.waitForSelector('.op-error:not(:empty)')
    assert.match(await read('.op-error'), /Недостаточно/)
    await click('.op-close')
    await click('nav button:nth-child(2)')
    await click('[data-action=receipt]')
    assert.equal(await page.locator('tbody tr').count(), 4)
    await click('[data-action=sale]')
    assert.equal(await page.locator('tbody tr').count(), 4)
    await click('nav button:nth-child(3)')
    assert.match(await read('#view'), /1911₽/)
    await click('nav button:first-child')
    await click('#add')
    await click('label:has([value=sale])')
    await fill('[name=price]', '1000000')
    await fill('[name=ads]', '2000000')
    await click('.op-submit')
    await page.waitForSelector('.operation-dialog', { state: 'detached' })
    assert.ok((await read('.card b')).startsWith('-'))
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    // Same date, product, marketplace and revenue as sale №6, but one unit instead of two.
    await click('#add')
    await click('label:has([value=sale])')
    await fill('[name=date]', '2026-12-07')
    await page.selectOption('[name=product]', 'Б')
    await fill('[name=price]', '2400')
    await click('.op-submit')
    await page.waitForSelector('.operation-dialog', { state: 'detached' })
    const newId = (await read('#status')).match(/№(\d+)/)[1]
    for (const width of [320, 741, 768, 1280]) {
      await page.setViewportSize({ width, height: 720 })
      await click('nav button:first-child')
      await click('[data-action=revenue]')
      const sales = [
        [6, 2],
        [newId, 1],
      ]
      for (const [id, qty] of sales) {
        const label = await read(`.drill[data-action=op-${id}]`)
        assert.ok(label.includes(`№${id}·07.12.2026ТоварБ·Ozon·${qty}шт.2400₽`), label)
      }
      assert.ok(await page.locator('#detail').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await click('#close')
      await click('nav button:nth-child(2)')
      for (const [id, qty] of sales) {
        const label = await read(`tr[data-action=op-${id}]`)
        assert.ok(label.includes(`№${id}·07.12.2026`) && label.includes(`${qty}шт.`), label)
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    assert.deepEqual(errors, [])
    console.log('Chromium OK')
  } finally {
    await browser?.close()
    server.close()
    db.close()
  }
}
check().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
