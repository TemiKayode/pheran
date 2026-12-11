const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const { startServer } = require('./helpers')

// Own copy of the catalogue, with a second product sharing a title, so the
// suite can check what happens on a name clash without touching data.json.
const TMP = path.join(os.tmpdir(), `pheran-urls-${process.pid}`)
const DATA = path.join(TMP, 'data.json')
let server
before(async () => {
  fs.mkdirSync(TMP, { recursive: true })
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'data.json'), 'utf8'))
  const gown = data.products.find(p => p.id === 'evening-gown-005')
  data.products.push({ ...gown, id: 'product-1999999999999', created_at: '2031-01-01T00:00:00Z' })
  fs.writeFileSync(DATA, JSON.stringify(data))
  server = await startServer({ PRODUCTS_DATA_PATH: DATA, SITE_SETTINGS_PATH: path.join(TMP, 'site.json') })
})
after(async () => { await server.stop(); fs.rmSync(TMP, { recursive: true, force: true }) })

const get = p => fetch(server.baseUrl + p, { redirect: 'manual' })
const text = async p => (await get(p)).text()

test('old ?id= links redirect permanently to the clean address', async () => {
  const res = await get('/product?id=evening-gown-005')
  assert.equal(res.status, 301)
  assert.equal(res.headers.get('location'), '/product/red-beaded-off-shoulder-gown')
  // the legacy .html form still ends up there (via /product?id=)
  const legacy = await get('/product.html?id=linen-dress-004')
  assert.equal(legacy.headers.get('location'), '/product?id=linen-dress-004')
})

test('clean address serves the product, with canonical, og:url and schema pointing at it', async () => {
  const res = await get('/product/red-beaded-off-shoulder-gown')
  assert.equal(res.status, 200)
  const html = await res.text()
  const url = 'https://pheran.ng/product/red-beaded-off-shoulder-gown'
  assert.match(html, /<h1 id="p-title">Red Beaded Off-Shoulder Gown<\/h1>/)
  assert.ok(html.includes(`<link rel="canonical" href="${url}">`))
  assert.ok(html.includes(`<meta property="og:url" content="${url}">`))
  assert.match(html, /<body class="product-page" data-product-id="evening-gown-005">/)
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]))
  assert.equal(ld.find(x => x['@type'] === 'Product').offers.url, url)
  assert.equal(ld.find(x => x['@type'] === 'BreadcrumbList').itemListElement[2].item, url)
})

test('names are made from titles: & becomes and, dashes and punctuation drop out', async () => {
  const { products } = await (await get('/api/products?perPage=200')).json()
  const url = id => products.find(p => p.id === id).url
  assert.equal(url('linen-dress-004'), '/product/linen-co-ord-slate')
  assert.equal(url('two-piece-floral-shorts'), '/product/floral-shirt-and-shorts-two-piece')
  assert.equal(url('product-1785677662902'), '/product/splash-adire-set')
  for (const p of products) assert.match(p.url, /^\/product\/[a-z0-9]+(-[a-z0-9]+)*$/)
})

test('a title clash: the older product keeps the plain name, the newer gets -2', async () => {
  const { products } = await (await get('/api/products?perPage=200')).json()
  assert.equal(products.find(p => p.id === 'evening-gown-005').url, '/product/red-beaded-off-shoulder-gown')
  assert.equal(products.find(p => p.id === 'product-1999999999999').url, '/product/red-beaded-off-shoulder-gown-2')
  assert.match(await text('/product/red-beaded-off-shoulder-gown-2'), /data-product-id="product-1999999999999"/)
})

test('an id or different capitals after /product/ redirect; unknown names are 404', async () => {
  const byId = await get('/product/evening-gown-005')
  assert.equal(byId.status, 301)
  assert.equal(byId.headers.get('location'), '/product/red-beaded-off-shoulder-gown')
  const caps = await get('/product/Red-Beaded-Off-Shoulder-Gown')
  assert.equal(caps.headers.get('location'), '/product/red-beaded-off-shoulder-gown')
  assert.equal((await get('/product/no-such-dress')).status, 404)
  assert.equal((await get('/product?id=no-such-id')).status, 404)
})

test('shop, homepage and sitemap link to clean addresses only', async () => {
  for (const p of ['/shop', '/', '/guides/what-to-wear-to-an-owambe']) {
    const html = await text(p)
    assert.doesNotMatch(html, /href="\/product\?id=/, p)
  }
  assert.match(await text('/'), /href="\/product\/red-beaded-off-shoulder-gown"/)
  const xml = await text('/sitemap.xml')
  assert.match(xml, /<loc>https:\/\/pheran\.ng\/product\/linen-co-ord-slate<\/loc>/)
  assert.doesNotMatch(xml, /product\?id=/)
})
