const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const { startServer } = require('./helpers')

const SETTINGS = path.join(os.tmpdir(), `pheran-seo-${process.pid}.json`)
let server
before(async () => { fs.rmSync(SETTINGS, { force: true }); server = await startServer({ SITE_SETTINGS_PATH: SETTINGS }) })
after(async () => { await server.stop(); fs.rmSync(SETTINGS, { force: true }) })
const page = async p => (await fetch(server.baseUrl + p)).text()
const lds = html => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]))

test('product page content is in the HTML, not only after JavaScript', async () => {
  const html = await page('/product/red-beaded-off-shoulder-gown')
  assert.match(html, /<h1 id="p-title">Red Beaded Off-Shoulder Gown<\/h1>/)
  assert.match(html, /<span id="p-price">₦150,000<\/span>/)
  assert.doesNotMatch(html, /<p id="p-desc">Product description<\/p>/)
  const product = lds(html).find(x => x['@type'] === 'Product')
  assert.equal(product.aggregateRating, undefined)
  assert.equal(product.offers.shippingDetails.shippingRate.currency, 'NGN')
  assert.equal(product.offers.shippingDetails.shippingDestination.addressCountry, 'NG')
})

test('shop HTML lists the first page of products as links', async () => {
  const html = await page('/shop')
  const links = new Set([...html.matchAll(/href="\/product\/([a-z0-9-]+)"/g)].map(m => m[1]))
  assert.ok(links.size >= 6, `got ${links.size} product links`)
  assert.match(html, /<article class="product-card">/)
  // a filtered view isn't pre-rendered (the script renders it)
  assert.doesNotMatch(await page('/shop?sort=price_asc'), /<article class="product-card">/)
})

test('support page has FAQPage markup from its own FAQ, with current delivery text', async () => {
  const faq = lds(await page('/support')).find(x => x['@type'] === 'FAQPage')
  assert.ok(faq && faq.mainEntity.length >= 5)
  const delivery = faq.mainEntity.find(q => /How long does delivery take/.test(q.name))
  assert.match(delivery.acceptedAnswer.text, /Standard delivery takes 3–5 business days/)
  assert.doesNotMatch(JSON.stringify(faq), /<a |<span/)
})

test('homepage has Organization/ClothingStore and WebSite markup; titles lead with keywords', async () => {
  const home = await page('/')
  const graph = lds(home).find(x => x['@graph'])['@graph']
  assert.deepEqual(graph.find(x => x['@id'] === 'https://pheran.ng/#org')['@type'], ['Organization', 'ClothingStore'])
  assert.ok(graph.find(x => x['@type'] === 'WebSite'))
  assert.match(home, /<title>Luxury Nigerian Women&#39;s Fashion|<title>Luxury Nigerian Women's Fashion/)
  assert.match(await page('/shop'), /<title>Shop Gowns, Co-ord Sets &amp; Owambe Outfits — PHERAN<\/title>/)
})

test('sitemap gives product lastmod dates', async () => {
  const xml = await page('/sitemap.xml')
  assert.match(xml, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/)
})
