const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { startServer } = require('./helpers')

// The homepage reviews section shows PHERAN's Google reviews (Places API),
// with the review link everywhere a customer might look for it.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pheran-greviews-'))
const LINK = 'https://g.page/r/CXT4uvIepBYIEBM/review'
let withKey, noKey, fake, seen = []
before(async () => {
  fake = http.createServer((req, res) => {
    seen.push({ url: req.url, key: req.headers['x-goog-api-key'], mask: req.headers['x-goog-fieldmask'] })
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({
      rating: 5, userRatingCount: 1, googleMapsUri: 'https://maps.google.com/?cid=123',
      reviews: [{ rating: 5, relativePublishTimeDescription: '2 weeks ago',
        originalText: { text: 'Beautiful <b>gown</b>, perfect fit!' },
        authorAttribution: { displayName: 'Tolu A.', uri: 'https://www.google.com/maps/contrib/1' } }],
    }))
  })
  await new Promise(r => fake.listen(0, '127.0.0.1', r))
  const env = { SITE_SETTINGS_PATH: path.join(TMP, 'site.json') }
  ;[withKey, noKey] = await Promise.all([
    startServer({ ...env, GOOGLE_PLACES_API_KEY: 'test-key', GOOGLE_PLACES_ENDPOINT: `http://127.0.0.1:${fake.address().port}/v1/places/` }),
    startServer({ ...env, GOOGLE_PLACES_API_KEY: '' }),
  ])
})
after(async () => { await Promise.all([withKey.stop(), noKey.stop()]); fake.close(); fs.rmSync(TMP, { recursive: true, force: true }) })

test('the homepage shows the Google reviews once loaded', async () => {
  let html = ''
  const t0 = Date.now()
  while (Date.now() - t0 < 8000) {
    html = await (await fetch(withKey.baseUrl + '/')).text()
    if (html.includes('Tolu A.')) break
    await new Promise(r => setTimeout(r, 250))
  }
  assert.match(html, /Beautiful &lt;b&gt;gown&lt;\/b&gt;, perfect fit!/, 'review text shown, escaped')
  assert.match(html, /href="https:\/\/www\.google\.com\/maps\/contrib\/1"[^>]*>Tolu A\.<\/a>/)
  assert.match(html, /Google review · 2 weeks ago/)
  assert.match(html, /5\.0 <span aria-hidden="true">★<\/span> on Google · 1 review/)
  assert.ok(html.includes(LINK), 'write-a-review link shown')
  assert.ok(!html.includes('Our clients review us on Google.'), 'the fallback line is replaced')
  assert.equal(seen[0].url, '/v1/places/ChIJfxybVs7tORARdPi68h6kFgg')
  assert.equal(seen[0].key, 'test-key')
  assert.match(seen[0].mask, /reviews/)
})

test('without an API key the homepage links to Google reviews and shows no quotes', async () => {
  const html = await (await fetch(noKey.baseUrl + '/')).text()
  assert.match(html, /Our clients review us on Google\./)
  assert.ok(html.includes(LINK))
  assert.ok(!html.includes('testimonial-card'), 'no review cards without real reviews')
  assert.ok(!/Verified purchase|Adaeze O\.|Fatima B\.|Chisom E\./.test(html), 'the made-up quotes are gone')
})

test('every page footer links to the Google review form', () => {
  const dir = path.join(__dirname, '..', '..')
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.html') && f !== '404.html' && f !== 'styleguide.html')) {
    const html = fs.readFileSync(path.join(dir, f), 'utf8')
    if (!html.includes('<h4>Client care</h4>')) continue
    assert.ok(html.includes(`<a href="${LINK}" target="_blank" rel="noopener">Review us on Google</a>`), f + ' footer lacks the review link')
  }
})
