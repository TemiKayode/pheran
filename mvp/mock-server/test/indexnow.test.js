const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { startServer } = require('./helpers')

// Product changes are sent to IndexNow (Bing and others) so new and edited
// pages get crawled straight away. A fake endpoint stands in for the real one.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pheran-indexnow-'))
const DATA = path.join(TMP, 'data.json')
const KEY = 'test0indexnow0key0123456789'
let server, fake, calls = [], auth
before(async () => {
  fs.copyFileSync(path.join(__dirname, '..', '..', 'data.json'), DATA)
  fake = http.createServer((req, res) => {
    let body = ''
    req.on('data', d => { body += d })
    req.on('end', () => { calls.push(JSON.parse(body)); res.statusCode = 202; res.end() })
  })
  await new Promise(r => fake.listen(0, '127.0.0.1', r))
  server = await startServer({
    PRODUCTS_DATA_PATH: DATA, SITE_SETTINGS_PATH: path.join(TMP, 'site.json'),
    INDEXNOW: 'on', INDEXNOW_KEY: KEY, INDEXNOW_WAIT_MS: '200',
    INDEXNOW_ENDPOINT: `http://127.0.0.1:${fake.address().port}/indexnow`,
  })
  auth = 'Basic ' + Buffer.from(`${server.adminEmail}:${server.adminPin}`).toString('base64')
})
after(async () => { await server.stop(); fake.close(); fs.rmSync(TMP, { recursive: true, force: true }) })

const call = (method, p, body) => fetch(server.baseUrl + p, { method, headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
async function nextCall() {
  const t0 = Date.now()
  while (!calls.length && Date.now() - t0 < 5000) await new Promise(r => setTimeout(r, 50))
  assert.ok(calls.length, 'nothing was sent to IndexNow')
  return calls.shift()
}

test('the IndexNow key file is served', async () => {
  const r = await fetch(server.baseUrl + '/' + KEY + '.txt')
  assert.equal(r.status, 200)
  assert.equal(await r.text(), KEY)
})

test('adding, renaming and deleting a product notifies IndexNow', async () => {
  const created = await (await call('POST', '/api/products/admin', { title: 'Indexnow Test Gown', price: 5000, category: 'Dresses' })).json()
  let sent = await nextCall()
  assert.equal(sent.host, 'pheran.ng')
  assert.equal(sent.key, KEY)
  assert.equal(sent.keyLocation, `https://pheran.ng/${KEY}.txt`)
  assert.deepEqual(sent.urlList.sort(), ['https://pheran.ng/', 'https://pheran.ng/product/indexnow-test-gown', 'https://pheran.ng/shop'])

  await call('POST', '/api/products/admin', { id: created.product.id, title: 'Indexnow Renamed Gown', price: 5000, category: 'Dresses' })
  sent = await nextCall()
  assert.ok(sent.urlList.includes('https://pheran.ng/product/indexnow-test-gown'), 'the old address is sent so it drops out')
  assert.ok(sent.urlList.includes('https://pheran.ng/product/indexnow-renamed-gown'))

  await call('DELETE', '/api/products/admin', { id: created.product.id })
  sent = await nextCall()
  assert.ok(sent.urlList.includes('https://pheran.ng/product/indexnow-renamed-gown'))
})

test('IndexNow stays off unless on the live site', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8')
  assert.match(src, /RAILWAY_ENVIRONMENT_NAME === 'production'/)
})
