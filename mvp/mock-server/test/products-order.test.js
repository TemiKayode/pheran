const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { startServer } = require('./helpers')

// Saving a product rewrites mvp/data.json, so keep the original bytes and put
// them back afterwards.
const DATA = path.join(__dirname, '..', '..', 'data.json')
let server, original
before(async () => { original = fs.readFileSync(DATA); server = await startServer() })
after(async () => { await server.stop(); fs.writeFileSync(DATA, original) })

const auth = () => ({ Authorization: 'Basic ' + Buffer.from(`${server.adminEmail}:${server.adminPin}`).toString('base64'), 'Content-Type': 'application/json' })
const save = async body => (await (await fetch(`${server.baseUrl}/api/products/admin`, { method: 'POST', headers: auth(), body: JSON.stringify(body) })).json()).product
const ids = async () => (await (await fetch(`${server.baseUrl}/api/products?perPage=200&_=${Date.now()}`)).json()).products.map(p => p.id)

test('a newly added product is listed first, and editing keeps its place', async () => {
  const before = await ids()
  const a = await save({ title: 'Order test A', price: 1000, category: 'Dresses' })
  assert.equal((await ids())[0], a.id)
  await new Promise(r => setTimeout(r, 5))
  const b = await save({ title: 'Order test B', price: 1000, category: 'Dresses' })
  assert.deepEqual((await ids()).slice(0, 2), [b.id, a.id])

  // Editing A must not move it or reset its creation date.
  const edited = await save({ ...a, title: 'Order test A (edited)' })
  assert.equal(edited.created_at, a.created_at)
  assert.deepEqual((await ids()).slice(0, 2), [b.id, a.id])
  // Products without a date keep their existing order after the new ones.
  assert.deepEqual((await ids()).slice(2), before)

  for (const id of [a.id, b.id]) await fetch(`${server.baseUrl}/api/products/admin`, { method: 'DELETE', headers: auth(), body: JSON.stringify({ id }) })
  assert.deepEqual(await ids(), before)
})
