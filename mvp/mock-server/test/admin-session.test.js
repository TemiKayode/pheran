const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { startServer } = require('./helpers')

// Own server: wrong-cookie requests below count towards the admin lockout, so
// they must not share an IP budget with admin.test.js.
let server
before(async () => { server = await startServer() })
after(async () => { await server.stop() })

async function login() {
  const r = await fetch(`${server.baseUrl}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: server.adminEmail, pin: server.adminPin }),
  })
  assert.equal(r.status, 200)
  const set = r.headers.get('set-cookie') || ''
  assert.match(set, /HttpOnly/i)
  assert.match(set, /SameSite=Strict/i)
  return /admin_auth=([^;]+)/.exec(set)[1]
}
const get = (cookie, p = '/api/admin/orders') => fetch(server.baseUrl + p, { headers: cookie ? { Cookie: `admin_auth=${cookie}` } : {} })

test('each admin login gets its own session token', async () => {
  const a = await login(), b = await login()
  assert.notEqual(a, b)
  assert.equal((await get(a)).status, 200)
  assert.equal((await get(b)).status, 200)
})

test('logging out ends that session on the server, not just in the browser', async () => {
  const a = await login(), b = await login()
  const out = await fetch(`${server.baseUrl}/api/admin/logout`, { method: 'POST', headers: { Cookie: `admin_auth=${a}` } })
  assert.equal(out.status, 200)
  assert.equal((await get(a)).status, 401)            // copied cookie no longer works
  assert.equal((await get(b)).status, 200)            // other sessions are unaffected
  const page = await get(a, '/admin/')
  assert.equal(page.status, 401)
})

test('tampered or expired tokens are refused', async () => {
  const t = await login()
  const [v, id, exp, sig] = t.split('.')
  const later = String(Number(exp) + 24 * 3600e3)
  assert.equal((await get(`${v}.${id}.${later}.${sig}`)).status, 401) // pushed expiry, old signature
  assert.equal((await get(`${v}.${id}.${Date.now() - 1000}.${sig}`)).status, 401)
  assert.equal((await get(t.slice(0, -2) + 'xx')).status, 401)
  // the old fixed-token format is gone
  assert.equal((await get('a'.repeat(64))).status, 401)
})
