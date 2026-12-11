const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { startServer } = require('./helpers')

// The live site runs as two copies sharing one stored settings file. A save
// through one copy must reach pages served by the other within seconds, not
// whenever its next full reload comes round.
const SETTINGS = path.join(os.tmpdir(), `pheran-site-sync-${process.pid}.json`)
let a, b
before(async () => {
  fs.rmSync(SETTINGS, { force: true })
  ;[a, b] = await Promise.all([startServer({ SITE_SETTINGS_PATH: SETTINGS }), startServer({ SITE_SETTINGS_PATH: SETTINGS })])
})
after(async () => { await Promise.all([a.stop(), b.stop()]); fs.rmSync(SETTINGS, { force: true }) })

test('a save through one server copy shows on the other within seconds', async () => {
  const page = async s => (await fetch(s.baseUrl + '/checkout')).text()
  assert.match(await page(b), /data-site="std-price">₦1,500</)
  const auth = 'Basic ' + Buffer.from(`${a.adminEmail}:${a.adminPin}`).toString('base64')
  const r = await fetch(a.baseUrl + '/api/admin/site-settings', {
    method: 'PUT', headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ delivery: { standard: { label: 'Standard delivery', eta: '3–5 business days', fee: 2750 }, express: { label: 'Express delivery', eta: '1–2 business days', fee: 3500 }, freeOver: 100000 } }),
  })
  assert.equal(r.status, 200)
  assert.match(await page(a), /data-site="std-price">₦2,750</, 'the saving copy updates at once')
  const start = Date.now()
  let seen = false
  while (Date.now() - start < 8000) {
    if (/data-site="std-price">₦2,750</.test(await page(b))) { seen = true; break }
    await new Promise(r => setTimeout(r, 250))
  }
  assert.ok(seen, 'the other copy still showed the old price after 8 seconds')
})
