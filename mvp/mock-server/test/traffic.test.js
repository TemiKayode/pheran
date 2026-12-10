const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { startServer } = require('./helpers')

// Own server: admin.test.js ends with the admin lockout tripped for this IP.
let server
before(async () => { server = await startServer() })
after(async () => { await server.stop() })

test('traffic: page views are recorded with country and source, bots and admins are skipped', async () => {
  const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
  const visit = (path, headers) => fetch(`${server.baseUrl}${path}`, { headers: { 'User-Agent': phone, 'Sec-Fetch-Dest': 'document', ...headers } })
  await visit('/', { 'CF-IPCountry': 'NG', 'CF-IPCity': 'Lagos', Referer: 'https://www.google.com/' })
  await visit('/shop', { 'CF-IPCountry': 'NG', 'CF-IPCity': 'Lagos', Referer: 'https://www.google.com/' })
  await visit('/about', { 'CF-IPCountry': 'GB', Referer: 'https://l.instagram.com/' })
  await fetch(`${server.baseUrl}/`, { headers: { 'User-Agent': 'Googlebot/2.1', 'CF-IPCountry': 'US' } })
  await visit('/shop', { 'CF-IPCountry': 'US', 'Sec-Purpose': 'prefetch' })
  await fetch(`${server.baseUrl}/api/products`, { headers: { 'User-Agent': phone, 'CF-IPCountry': 'FR' } })

  const basic = 'Basic ' + Buffer.from(`${server.adminEmail}:${server.adminPin}`).toString('base64')
  const r = await fetch(`${server.baseUrl}/api/admin/traffic?days=7`, { headers: { Authorization: basic } })
  assert.equal(r.status, 200)
  const cookie = r.headers.get('set-cookie').split(';')[0]
  await visit('/', { 'CF-IPCountry': 'DE', Cookie: cookie }) // the admin's own visit
  const d = await (await fetch(`${server.baseUrl}/api/admin/traffic?days=7`, { headers: { Cookie: cookie } })).json()
  assert.equal(d.ok, true)
  assert.equal(d.totals.views, 3)
  assert.deepEqual(d.countries.map(c => [c.key, c.views]).sort(), [['GB', 1], ['NG', 2]])
  assert.equal(d.countries.find(c => c.key === 'NG').visitors, 1)
  assert.deepEqual(d.sources.map(s => s.key).sort(), ['Google', 'Instagram'])
  assert.equal(d.cities[0].key, 'Lagos, NG')
  assert.equal(d.devices[0].key, 'Phone')
  assert.equal(d.daily.length, 7)
})

test('traffic summary requires admin', async () => {
  const r = await fetch(`${server.baseUrl}/api/admin/traffic`)
  assert.equal(r.status, 401)
})
