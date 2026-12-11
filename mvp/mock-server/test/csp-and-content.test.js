const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const { startServer } = require('./helpers')

// Own catalogue copy: adds one of the products the guides link to, so the
// card fill (and the dropping of cards for products that don't exist) is checked.
const TMP = path.join(os.tmpdir(), `pheran-csp-${process.pid}`)
const DATA = path.join(TMP, 'data.json')
const MVP = path.join(__dirname, '..', '..')
let server
before(async () => {
  fs.mkdirSync(TMP, { recursive: true })
  const data = JSON.parse(fs.readFileSync(path.join(MVP, 'data.json'), 'utf8'))
  const base = data.products.find(p => p.id === 'linen-dress-004')
  data.products.push({ ...base, id: 'product-1796940643684', title: 'TT Aso Oke', price: 98000, fabric: 'Quality aso oke', category: 'Two-piece' })
  data.products.find(p => p.id === 'evening-gown-005').price = 150000
  fs.writeFileSync(DATA, JSON.stringify(data))
  server = await startServer({ PRODUCTS_DATA_PATH: DATA, SITE_SETTINGS_PATH: path.join(TMP, 'site.json') })
})
after(async () => { await server.stop(); fs.rmSync(TMP, { recursive: true, force: true }) })

const get = p => fetch(server.baseUrl + p, { redirect: 'manual' })
const ldOf = html => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]))

test('CSP: no unsafe-inline for scripts; inline scripts carry this response\'s nonce', async () => {
  for (const p of ['/', '/shop', '/support', '/account', '/admin/login', '/product/red-beaded-off-shoulder-gown', '/no-such-page']) {
    const res = await get(p)
    const csp = res.headers.get('content-security-policy')
    const scriptSrc = /script-src ([^;]*)/.exec(csp)[1]
    assert.ok(!scriptSrc.includes("'unsafe-inline'"), p)
    const nonce = /'nonce-([^']+)'/.exec(scriptSrc)[1]
    const html = await res.text()
    for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) {
      if (/\bsrc=|application\/(ld\+)?json/.test(tag)) continue
      assert.ok(tag.includes(`nonce="${nonce}"`), `${p}: ${tag}`)
    }
  }
  // a new nonce each time
  const a = (await get('/')).headers.get('content-security-policy')
  const b = (await get('/')).headers.get('content-security-policy')
  assert.notEqual(a, b)
})

test('no inline event handlers left in any page (they would be blocked)', () => {
  const files = fs.readdirSync(MVP).filter(f => f.endsWith('.html')).map(f => path.join(MVP, f))
    .concat(fs.readdirSync(path.join(MVP, 'admin')).filter(f => f.endsWith('.html')).map(f => path.join(MVP, 'admin', f)))
  for (const f of files) {
    const html = fs.readFileSync(f, 'utf8')
    const hit = /\s(on[a-z]+)=["']/.exec(html)
    assert.equal(hit, null, `${path.basename(f)}: ${hit && hit[0]}`)
  }
})

test('admin pages are not served from the repo-root path', async () => {
  assert.equal((await get('/mvp/admin/index.html')).status, 403)
  assert.equal((await get('/mvp/admin/products.html')).status, 403)
  assert.equal((await get('/admin/index.html')).status, 401)
})

test('product page: price in the title, price meta tags, returns policy in the offer', async () => {
  const html = await (await get('/product/red-beaded-off-shoulder-gown')).text()
  assert.match(html, /<title>Red Beaded Off-Shoulder Gown — ₦150,000 — PHERAN<\/title>/)
  assert.ok(html.includes('<meta property="product:price:amount" content="150000">'))
  assert.ok(html.includes('<meta property="product:price:currency" content="NGN">'))
  assert.ok(!html.includes('people are viewing'))
  const offer = ldOf(html).find(x => x['@type'] === 'Product').offers
  assert.equal(offer.hasMerchantReturnPolicy.merchantReturnDays, 1)
  assert.equal(offer.hasMerchantReturnPolicy.applicableCountry, 'NG')
})

test('shop ?q= search filters the server-rendered grid and the API', async () => {
  const html = await (await get('/shop?q=aso%20oke')).text()
  const links = [...html.matchAll(/class="product-card[^"]*"[^>]*>[\s\S]*?href="(\/product\/[^"]+)"/g)].map(m => m[1])
  const all = [...new Set([...html.matchAll(/href="(\/product\/[^"]+)"/g)].map(m => m[1]))]
  assert.deepEqual(all, ['/product/tt-aso-oke'], JSON.stringify({ links, all }))
  const api = await (await get('/api/products?q=LINEN&perPage=100')).json()
  assert.ok(api.products.length > 0)
  for (const p of api.products) assert.match([p.title, p.fabric, p.category, p.description].join(' '), /linen/i)
  // the homepage now says the shop can be searched
  const home = await (await get('/')).text()
  const site = ldOf(home).flatMap(x => x['@graph'] || [x]).find(x => x['@type'] === 'WebSite')
  assert.equal(site.potentialAction.target.urlTemplate, 'https://pheran.ng/shop?q={search_term_string}')
})

test('guides: short answer first, Q&A with FAQPage markup, product cards from the live catalogue', async () => {
  for (const g of ['what-to-wear-to-an-owambe', 'custom-aso-oke-dress-nigeria', 'bespoke-evening-gown-cost-lagos', 'custom-dresses-ibadan']) {
    const html = await (await get('/guides/' + g)).text()
    assert.match(html, /<p class="guide-answer"><strong>In short:<\/strong>/, g)
    const faq = ldOf(html).find(x => x['@type'] === 'FAQPage')
    assert.ok(faq && faq.mainEntity.length >= 3, g)
    for (const q of faq.mainEntity) assert.ok(q.name.endsWith('?') && q.acceptedAnswer.text.length > 40, g)
    // every card that is left points at a real product, with its current price
    for (const m of html.matchAll(/<a class="inline-shop-card" href="([^"]+)">[\s\S]*?<div class="isc-price">([^<]*)<\/div>/g)) {
      assert.match(m[1], /^\/product\/[a-z0-9-]+$/, g)
      assert.match(m[2], /^₦[\d,]+$/, g)
    }
    assert.ok(!html.includes('<div class="isc-title"></div>'), g + ': empty card')
  }
  const owambe = await (await get('/guides/what-to-wear-to-an-owambe')).text()
  // the stale hand-written ₦189,000 is replaced by the catalogue price
  assert.ok(!owambe.includes('₦189,000'))
  assert.match(owambe, /href="\/product\/red-beaded-off-shoulder-gown">[\s\S]*?₦150,000/)
  assert.match(owambe, /href="\/product\/tt-aso-oke">[\s\S]*?alt="TT Aso Oke"[\s\S]*?<div class="isc-title">TT Aso Oke<\/div>\s*<div class="isc-price">₦98,000/)
  // card photos go through the resizer at a width it accepts
  for (const [, src] of owambe.matchAll(/class="inline-shop-card"[^>]*>\s*<img src="([^"]+)"/g)) {
    if (!src.startsWith('/img?')) continue
    const r = await get(src.replace(/&amp;/g, '&'))
    assert.notEqual(r.status, 400, src)
  }
  // product-1796941296521 isn't in this catalogue: its card is left out, not shown empty
  assert.ok(!owambe.includes('product-1796941296521'))
})

test('robots.txt: one general group; the catalogue feed is crawlable, the rest of /api is not', async () => {
  const txt = (await (await get('/robots.txt')).text()).replace(/\r\n/g, '\n')
  assert.equal((txt.match(/^User-agent: \*$/gm) || []).length, 1)
  const general = txt.split(/^User-agent: \*$/m)[1].split(/\n\s*\n/)[0]
  assert.match(general, /^Allow: \/api\/products$/m)
  assert.match(general, /^Disallow: \/api$/m)
  assert.match(general, /^Disallow: \/admin$/m)
  assert.match(txt, /User-agent: GPTBot[\s\S]*?Disallow: \/\n/)
})

test('product script keeps the server canonical on clean addresses', () => {
  const js = fs.readFileSync(path.join(MVP, 'script.js'), 'utf8')
  // canonical/og:url are only written when the page was not server-rendered
  assert.match(js, /if\(!document\.body\.dataset\.productId\)\{\s*document\.querySelector\('meta\[property="og:url"\]'\)/)
})

// The studio is in Ibadan (About, Support, Policies and the Google Business
// Profile all say so); the homepage markup Google reads has to agree.
test('homepage business markup gives the Ibadan studio address and hours', async () => {
  const html = await (await get('/')).text()
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map(m => JSON.parse(m[1]))
  const org = ld.flatMap(x => x['@graph'] || [x]).find(x => x['@id'] === 'https://pheran.ng/#org')
  assert.ok(org, 'organisation markup present')
  assert.equal(org.address.addressLocality, 'Ibadan')
  assert.equal(org.address.addressRegion, 'Oyo')
  assert.equal(org.address.postalCode, '200132')
  assert.match(org.description, /studio in Ibadan/)
  assert.equal(org.openingHoursSpecification[0].opens, '09:00')
  assert.doesNotMatch(html, /studio in Lagos/)
  const about = await (await get('/about')).text()
  assert.match(about, /<title>About PHERAN: Ibadan Fashion House<\/title>/)
})

test('Ibadan guide: studio address, live delivery text, linked from the footer and listed in the sitemap', async () => {
  const html = await (await get('/guides/custom-dresses-ibadan')).text()
  assert.match(html, /<link rel="canonical" href="https:\/\/pheran\.ng\/guides\/custom-dresses-ibadan">/)
  assert.match(html, /<h1>Custom Aso-Oke, Adire and Lace Dresses in Ibadan<\/h1>/)
  const art = ldOf(html).find(x => x['@type'] === 'Article')
  assert.equal(art.about.address.addressLocality, 'Ibadan')
  assert.equal(art.about.address.postalCode, '200132')
  // delivery lines come from the admin's Site content settings, not the hand-written placeholders
  for (const key of ['std-line', 'exp-line', 'free-line']) assert.match(html, new RegExp('data-site="' + key + '">[^<]+<'))
  // cards for products that exist are filled in (the test catalogue holds only some of the four)
  assert.ok((html.match(/class="inline-shop-card"/g) || []).length >= 1)
  for (const page of ['/', '/gallery', '/guides/what-to-wear-to-an-owambe']) {
    assert.match(await (await get(page)).text(), /href="\/guides\/custom-dresses-ibadan"/, page)
  }
  assert.match(await (await get('/sitemap.xml')).text(), /<loc>https:\/\/pheran\.ng\/guides\/custom-dresses-ibadan<\/loc>/)
})

test('admin links to the storefront go to pheran.ng, not back into admin.pheran.ng', () => {
  // On admin.pheran.ng a relative / is the admin panel itself, so storefront links must be absolute.
  for (const f of ['index.html', 'login.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'admin', f), 'utf8')
    const rel = [...html.matchAll(/href="((?:\.\.\/|\/)(?!admin|css|api)[^"]*)"/g)].map(m => m[1]).filter(h => !/\.(css|js|svg|png|jpe?g|ico)(\?|$)/.test(h))
    assert.deepEqual(rel, [], f)
  }
  const idx = fs.readFileSync(path.join(__dirname, '..', '..', 'admin', 'index.html'), 'utf8')
  assert.match(idx, /href="https:\/\/pheran\.ng\/" target="_blank" rel="noopener" class="topbar-btn"/)
  assert.match(idx, /href="https:\/\/pheran\.ng\/shop"/)
})

test('homepage video still plays on connections the browser rates 3g, but not on 2G or Data Saver', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'homepage.html'), 'utf8')
  const m = html.match(/!c\.saveData && !(\/.*?\/)\.test\(c\.effectiveType/)
  assert.ok(m, 'connection check not found')
  const slow = eval(m[1])
  for (const e of ['slow-2g', '2g']) assert.ok(slow.test(e), e)
  for (const e of ['3g', '4g', '']) assert.ok(!slow.test(e), e)
  // phones get the video too, and it waits for the page to finish loading
  const block = html.slice(html.indexOf('/* Hero video:'), html.indexOf('if (!ok || !video) return'))
  assert.ok(!/min-width/.test(block), 'video limited by screen width')
  assert.match(html, /window\.addEventListener\('load', start/)
})

test('admin uses the storefront look and keeps its section in the address', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', '..', 'admin', f), 'utf8')
  for (const f of ['index.html', 'login.html']) {
    const html = read(f)
    assert.match(html, /family=Cormorant\+Garamond[^"]*&family=Jost/, f + ': storefront fonts')
    assert.ok(!/family=Inter|'Inter'/.test(html), f + ': old Inter font gone')
    assert.match(html, /src="\/logo-cream\.svg"/, f + ': storefront logo')
    assert.match(html, /#140F1A/i, f + ': ink from the storefront palette')
  }
  const idx = read('index.html')
  // the old bright purple and its pastel are gone
  assert.ok(!/#5B2D8E;--pl:#EDE3F6|#EDE3F6|#2D1B4E/i.test(idx))
  // the open section is written to and read back from the address
  assert.match(idx, /history\.pushState\(null, '', '#' \+ name\)/)
  assert.match(idx, /addEventListener\('hashchange'/)
})
