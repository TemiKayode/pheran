const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { startServer } = require('./helpers')

// The admin can move products into the order they want instead of deleting and
// re-adding them. The order is kept with the site settings, so both copies of
// the live server show it, and saving Site content must not undo it.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pheran-order-'))
const DATA = path.join(TMP, 'data.json')
const SETTINGS = path.join(TMP, 'site.json')
let a, b, auth
before(async () => {
  fs.copyFileSync(path.join(__dirname, '..', '..', 'data.json'), DATA)
  const env = { PRODUCTS_DATA_PATH: DATA, SITE_SETTINGS_PATH: SETTINGS }
  ;[a, b] = await Promise.all([startServer(env), startServer(env)])
  auth = 'Basic ' + Buffer.from(`${a.adminEmail}:${a.adminPin}`).toString('base64')
})
after(async () => { await Promise.all([a.stop(), b.stop()]); fs.rmSync(TMP, { recursive: true, force: true }) })

const ids = async s => (await (await fetch(s.baseUrl + '/api/products?perPage=200&_=' + Math.random())).json()).products.map(p => p.id)
const put = (s, p, body) => fetch(s.baseUrl + p, { method: 'PUT', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

test('moving products in the admin changes the shop order on both copies', async () => {
  const start = await ids(a)
  assert.ok(start.length > 3)
  const wanted = start.slice().reverse()
  const urlBefore = (await (await fetch(a.baseUrl + '/api/products?perPage=200')).json()).products.map(p => p.url)

  assert.equal((await put(b, '/api/admin/product-order', { ids: ['../x'] })).status, 200, 'bad ids are dropped, not stored')
  assert.equal((await fetch(a.baseUrl + '/api/admin/product-order', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"ids":[]}' })).status, 401)

  const r = await put(a, '/api/admin/product-order', { ids: wanted })
  assert.equal(r.status, 200)
  assert.deepEqual(await ids(a), wanted, 'the saving copy shows the new order at once')

  const t0 = Date.now()
  let other = null
  while (Date.now() - t0 < 8000) {
    other = await ids(b)
    if (other.join() === wanted.join()) break
    await new Promise(r => setTimeout(r, 250))
  }
  assert.deepEqual(other, wanted, 'the other copy picks the order up within seconds')

  // Product addresses don't depend on the order.
  const urlAfter = new Map((await (await fetch(a.baseUrl + '/api/products?perPage=200')).json()).products.map(p => [p.id, p.url]))
  start.forEach((id, i) => assert.equal(urlAfter.get(id), urlBefore[i]))

  // Saving Site content (with or without an old order in the body) keeps it.
  assert.equal((await put(a, '/api/admin/site-settings', { productOrder: start, hero: {} })).status, 200)
  assert.deepEqual(await ids(a), wanted)

  // A product added afterwards shows first.
  const created = await (await fetch(a.baseUrl + '/api/products/admin', {
    method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Order test dress', price: 1000, category: 'Dresses' }),
  })).json()
  assert.ok(created.ok)
  assert.deepEqual(await ids(a), [created.product.id, ...wanted])
})

test('the admin products grid has move controls that save the order', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'admin', 'index.html'), 'utf8')
  assert.match(html, /class="move-handle"/)
  assert.match(html, /moveProduct\('\$\{esc\(p\.id\)\}', -1\)/)
  assert.match(html, /'\/api\/admin\/product-order'/)
  assert.match(html, /product_order: 'Changed product order'/)
})
