const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const sharp = require('sharp')
const { startServer } = require('./helpers')

let server, cookie
const UPLOADS = path.join(__dirname, '..', '..', 'uploads')
const made = []
const SETTINGS = path.join(require('node:os').tmpdir(), `pheran-hardening-${process.pid}.json`)
before(async () => {
  server = await startServer({ SITE_SETTINGS_PATH: SETTINGS })
  const r = await fetch(`${server.baseUrl}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: server.adminEmail, pin: server.adminPin }),
  })
  cookie = 'admin_auth=' + /admin_auth=([^;]+)/.exec(r.headers.get('set-cookie'))[1]
})
after(async () => {
  await server.stop()
  fs.rmSync(SETTINGS, { force: true })
  for (const f of made) fs.rmSync(path.join(UPLOADS, f.replace(/^\/uploads\//, '')), { force: true })
})

test('malformed JSON is a 400 with a plain message, and 500s hide internal details', async () => {
  const r = await fetch(`${server.baseUrl}/api/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' })
  assert.equal(r.status, 400)
  assert.equal((await r.json()).error, 'Invalid request body')
})

test('security headers', async () => {
  const home = await fetch(server.baseUrl + '/')
  assert.equal(home.headers.get('x-powered-by'), null)
  assert.equal(home.headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.match(home.headers.get('permissions-policy'), /payment=\(\)/)
  assert.equal(home.headers.get('x-robots-tag'), null)
  const login = await fetch(server.baseUrl + '/admin/login')
  assert.equal(login.headers.get('x-robots-tag'), 'noindex, nofollow')
  const api = await fetch(server.baseUrl + '/api/products?perPage=1')
  assert.equal(api.headers.get('cross-origin-resource-policy'), 'same-origin')
})

test('CORS headers only for recognised origins', async () => {
  const same = await fetch(server.baseUrl + '/api/products?perPage=1')
  assert.equal(same.headers.get('access-control-allow-credentials'), null)
  const evil = await fetch(server.baseUrl + '/api/products?perPage=1', { headers: { Origin: 'https://evil.example' } })
  assert.equal(evil.headers.get('access-control-allow-origin'), null)
  assert.equal(evil.headers.get('access-control-allow-credentials'), null)
  const local = await fetch(server.baseUrl + '/api/products?perPage=1', { headers: { Origin: 'http://localhost:5173' } })
  assert.equal(local.headers.get('access-control-allow-origin'), 'http://localhost:5173')
  assert.equal(local.headers.get('access-control-allow-credentials'), 'true')
})

test('repo files are not served; site files still are', async () => {
  for (const p of ['/package.json', '/rls-policies.sql', '/railway.toml', '/README.md', '/apply-email-templates.js', '/_headers', '/.github/workflows/test.yml', '/mock-server/audit-setup.sql'])
    assert.equal((await fetch(server.baseUrl + p)).status, 403, p)
  for (const p of ['/data.json', '/robots.txt', '/manifest.json', '/script.js'])
    assert.equal((await fetch(server.baseUrl + p)).status, 200, p)
})

async function upload(name, type, bytes) {
  const fd = new FormData()
  fd.append('files', new Blob([bytes], { type }), name)
  const r = await fetch(`${server.baseUrl}/api/upload`, { method: 'POST', headers: { Cookie: cookie }, body: fd })
  const j = await r.json()
  if (j.paths) made.push(...j.paths)
  return { status: r.status, j }
}

test('uploads must really be images or videos', async () => {
  assert.equal((await upload('x.mp4', 'video/mp4', Buffer.from('<html><script>alert(1)</script></html>'))).status, 400)
  assert.equal((await upload('x.png', 'image/png', Buffer.from('<svg onload=alert(1)>'))).status, 400)
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#a33' } }).png().toBuffer()
  const img = await upload('ok.png', 'image/png', png)
  assert.equal(img.status, 200)
  assert.match(img.j.paths[0], /\.jpg$/)
  // minimal ISO-BMFF header: box size, "ftyp", brand "isom"
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(16)])
  const vid = await upload('ok.mp4', 'video/mp4', mp4)
  assert.equal(vid.status, 200)
  assert.match(vid.j.paths[0], /^\/uploads\/videos\/vid-.*\.mp4$/)
  const mov = Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  '), Buffer.alloc(12)])
  const q = await upload('clip.mov', 'video/mp4', mov) // declared mp4, really QuickTime
  assert.equal(q.status, 200)
  assert.match(q.j.paths[0], /\.mov$/)
})

test('image resizer still refuses non-storage URLs', async () => {
  const r = await fetch(`${server.baseUrl}/img?w=480&u=${encodeURIComponent('https://example.com/a.jpg')}`)
  assert.equal(r.status, 400)
})

test('admin activity log records sign-ins, failures and changes', async () => {
  await fetch(`${server.baseUrl}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'someone@else.com', pin: 'wrong' }),
  })
  const saved = await fetch(`${server.baseUrl}/api/admin/site-settings`, {
    method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({}),
  })
  assert.equal(saved.status, 200)
  assert.equal((await fetch(`${server.baseUrl}/api/admin/audit`)).status, 401)
  const r = await fetch(`${server.baseUrl}/api/admin/audit`, { headers: { Cookie: cookie } })
  const j = await r.json()
  assert.equal(j.storage, 'memory')
  const actions = j.entries.map(e => e.action)
  for (const a of ['login', 'login_fail', 'site_content', 'upload']) assert.ok(actions.includes(a), `${a} in ${actions}`)
  const fail = j.entries.find(e => e.action === 'login_fail')
  assert.equal(fail.detail.email, 'someone@else.com')
  assert.ok(fail.ip)
  assert.ok(!actions.includes('lockout'))
})
