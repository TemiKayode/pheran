const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { startServer } = require('./helpers')

// Own settings file, so changing prices here can't affect the order tests
// running in parallel.
const SETTINGS = path.join(os.tmpdir(), `pheran-site-settings-${process.pid}.json`)
let server
before(async () => { fs.rmSync(SETTINGS, { force: true }); server = await startServer({ SITE_SETTINGS_PATH: SETTINGS }) })
after(async () => { await server.stop(); fs.rmSync(SETTINGS, { force: true }) })

const auth = () => ({ Authorization: 'Basic ' + Buffer.from(`${server.adminEmail}:${server.adminPin}`).toString('base64'), 'Content-Type': 'application/json' })
const page = async p => (await fetch(server.baseUrl + p)).text()
const IMG = 'https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/product-images/img-new-cover.webp'
const VID = 'https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/product-images/videos/vid-123-abc.mp4'

test('site settings: admin-only', async () => {
  assert.equal((await fetch(`${server.baseUrl}/api/admin/site-settings`)).status, 401)
  assert.equal((await fetch(`${server.baseUrl}/api/admin/site-settings`, { method: 'PUT', body: '{}' })).status, 401)
})

test('pages show the current delivery prices until changed', async () => {
  assert.match(await page('/checkout'), /data-site="std-price">₦1,500</)
  assert.match(await page('/shop'), /data-site="banner">Free delivery on orders over ₦100,000</)
})

test('saved settings change the pages, the images and the order total', async () => {
  const r = await fetch(`${server.baseUrl}/api/admin/site-settings`, {
    method: 'PUT', headers: auth(),
    body: JSON.stringify({
      delivery: { standard: { label: 'Standard <b>delivery</b>', eta: '2–4 business days', fee: 2000 }, express: { label: 'Express delivery', eta: 'Next day', fee: 5000 }, freeOver: 0 },
      hero: { video: VID },
      images: {
        'home-collection-1': { url: IMG, alt: 'New "cover" photo' },
        'home-signature-1': { url: 'https://evil.example.com/x.jpg', alt: 'ignored' }, // not our storage: dropped
        'not-a-slot': { url: IMG },
      },
    }),
  })
  assert.equal(r.status, 200)
  const { settings } = await r.json()
  assert.equal(settings.delivery.standard.label, 'Standard bdelivery/b') // tags stripped
  assert.equal(settings.delivery.freeOver, 0)
  assert.deepEqual(Object.keys(settings.images), ['home-collection-1'])

  assert.match(await page('/shop'), /data-site="banner">Delivery across Nigeria from ₦2,000</)
  const checkout = await page('/checkout')
  assert.match(checkout, /data-site="std-price">₦2,000</)
  assert.match(checkout, /data-site="exp-eta">Next day</)
  const home = await page('/')
  const pic = (home.match(/<picture data-slot="home-collection-1">[\s\S]*?<\/picture>/) || [''])[0]
  assert.match(pic, /^<picture data-slot="home-collection-1"><img [^>]+><\/picture>$/) // <source> tags gone
  assert.match(pic, / src="\/img\?w=800&amp;u=[^"]+img-new-cover\.webp"/)
  assert.match(pic, / srcset="[^"]+ 320w, [^"]+"/)
  assert.match(pic, / class="cc-img"/)
  assert.match(pic, / alt="New &quot;cover&quot; photo"/)
  assert.match(home, /window\.PHERAN_SITE=\{[^<]*"heroVideo":"https:\/\/abcdefghijklmnopqrst\.supabase\.co[^"]*vid-123-abc\.mp4"/)
  assert.match(home, /<img data-slot="home-signature-1" src="\/img-red-gown-side\.webp/) // untouched

  const order = await fetch(`${server.baseUrl}/api/orders`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [{ id: 'two-piece-mono-peplum', qty: 3 }], shipping: { firstName: 'Test', lastName: 'Buyer' } }),
  })
  assert.equal((await order.json()).order.deliveryFee, 2000) // free delivery switched off
})
