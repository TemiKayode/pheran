require('dotenv').config()

// Sentry must be initialized before express (and anything else) is required,
// so its auto-instrumentation can hook into them. No-ops entirely if
// SENTRY_DSN isn't set — safe to leave unconfigured in local dev.
const Sentry = require('@sentry/node')
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || (process.env.RAILWAY_ENVIRONMENT_NAME || 'production'),
    release: process.env.RAILWAY_GIT_COMMIT_SHA || undefined, // Railway sets this automatically — lets Sentry pin a new/regressed issue to the exact deploy
    tracesSampleRate: 0.1,
    // Explicit, not just the (already-private) defaults: request/response bodies carry
    // shipping addresses, phone numbers, and emails; cookies and headers carry session
    // tokens and the admin Basic-Auth credential. None of that belongs in an error report.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
    },
  })
  console.log('[sentry] error tracking enabled')
}
// Used at the handful of business-critical call sites (order writes, payment/status
// updates, product writes, uploads) that catch their own errors and would otherwise
// never reach Sentry.setupExpressErrorHandler below. No-ops if SENTRY_DSN isn't set.
function reportError(e, extra) {
  if (!process.env.SENTRY_DSN) return
  Sentry.captureException(e instanceof Error ? e : new Error(String(e)), extra ? { extra } : undefined)
}

// Unexpected errors: log and report the details, but send the browser only a
// generic message. Raw error text (String(e)) could show Supabase table,
// column or constraint names, or internal paths, to anyone calling the API.
function serverError(res, e) {
  console.error('[api]', e)
  reportError(e)
  if (!res.headersSent) res.status(500).json({ ok: false, error: 'Something went wrong. Please try again.' })
}

const express = require('express')
const cors = require('cors')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

// Constant-time string comparison — prevents timing attacks on token/pin comparisons
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const ba = Buffer.from(a), bb = Buffer.from(b)
  if (ba.length !== bb.length) {
    crypto.timingSafeEqual(ba, Buffer.alloc(ba.length))
    return false
  }
  return crypto.timingSafeEqual(ba, bb)
}

// Safe HTML escaper for server-generated email bodies
function escHtml(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}

// Send order confirmation email via Resend (https://resend.com).
// Silently skips if RESEND_API_KEY is not configured — no order is blocked.
async function sendOrderEmail(order) {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) return
  const shipping = order.shipping || {}
  const email = order.user_email || order.userEmail || shipping.email
  if (!email) return
  const firstName = escHtml(shipping.firstName || 'Customer')
  const bankName    = process.env.PHERAN_BANK_NAME       || 'Zenith Bank'
  const accountNum  = process.env.PHERAN_ACCOUNT_NUMBER  || '—'
  const accountName = process.env.PHERAN_ACCOUNT_NAME    || 'PHERAN FASHION LIMITED'
  const items = Array.isArray(order.items) ? order.items : []
  const itemsHtml = items.map(i => `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid #f0ebe4;font-size:14px;color:#333">${escHtml(i.title||'Item')}${i.color?` · ${escHtml(i.color)}`:''}${i.size?` · ${escHtml(i.size)}`:''}</td>
      <td style="padding:10px 0;border-bottom:1px solid #f0ebe4;text-align:center;font-size:14px;color:#333">${Number(i.qty)||1}</td>
      <td style="padding:10px 0;border-bottom:1px solid #f0ebe4;text-align:right;font-size:14px;color:#333">₦${Number(i.price||0).toLocaleString('en-NG')}</td>
    </tr>`).join('')
  const address = escHtml([shipping.address,shipping.city,shipping.state].filter(Boolean).join(', ') || '—')
  const total   = Number(order.total||0).toLocaleString('en-NG')
  const fee     = Number(order.deliveryFee||order.delivery_fee||0).toLocaleString('en-NG')
  const sub     = Number(order.subtotal||0).toLocaleString('en-NG')
  const year    = new Date().getFullYear()
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#F7F4F0;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F7F4F0;padding:40px 16px"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:10px;overflow:hidden;max-width:600px;box-shadow:0 2px 16px rgba(0,0,0,.06)">
  <tr><td style="background:#2D1B4E;padding:32px;text-align:center">
    <div style="font-family:Georgia,serif;font-size:26px;font-weight:700;letter-spacing:8px;color:#fff">PHERAN</div>
  </td></tr>
  <tr><td style="padding:36px 32px">
    <h2 style="margin:0 0 6px;color:#2D1B4E;font-size:21px;font-weight:700">Order Received</h2>
    <p style="margin:0 0 24px;color:#666;font-size:15px;line-height:1.6">Hi ${firstName}, thank you for shopping with PHERAN. We've received your order and will process it as soon as we confirm your bank transfer.</p>
    <div style="background:#F7F4F0;border-radius:8px;padding:16px 20px;margin-bottom:28px">
      <div style="font-size:11px;color:#999;letter-spacing:1px;text-transform:uppercase;margin-bottom:4px">Order Reference</div>
      <div style="font-size:20px;font-weight:700;color:#2D1B4E;font-family:monospace">${escHtml(order.id)}</div>
    </div>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px">
      <tr>
        <th style="text-align:left;padding:0 0 10px;font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#999;border-bottom:2px solid #f0ebe4;font-weight:700">Item</th>
        <th style="text-align:center;padding:0 0 10px;font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#999;border-bottom:2px solid #f0ebe4;font-weight:700">Qty</th>
        <th style="text-align:right;padding:0 0 10px;font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#999;border-bottom:2px solid #f0ebe4;font-weight:700">Price</th>
      </tr>
      ${itemsHtml}
    </table>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px">
      <tr><td style="padding:4px 0;color:#666;font-size:14px">Subtotal</td><td style="padding:4px 0;text-align:right;color:#333;font-size:14px">₦${sub}</td></tr>
      <tr><td style="padding:4px 0;color:#666;font-size:14px">Delivery</td><td style="padding:4px 0;text-align:right;color:#333;font-size:14px">₦${fee}</td></tr>
      <tr><td style="padding:10px 0 0;font-weight:700;color:#2D1B4E;font-size:17px;border-top:2px solid #f0ebe4">Total</td><td style="padding:10px 0 0;text-align:right;font-weight:700;color:#2D1B4E;font-size:17px;border-top:2px solid #f0ebe4">₦${total}</td></tr>
    </table>
    <div style="background:#fffbf0;border:1px solid #f5d87a;border-radius:8px;padding:18px 20px;margin-bottom:28px">
      <div style="font-weight:700;color:#92640c;margin-bottom:10px;font-size:14px">Bank Transfer Details</div>
      <div style="color:#555;font-size:14px;line-height:1.8">
        Transfer <strong style="color:#2D1B4E">₦${total}</strong> to:<br>
        Bank: <strong>${escHtml(bankName)}</strong><br>
        Account: <strong>${escHtml(accountNum)}</strong><br>
        Name: <strong>${escHtml(accountName)}</strong><br>
        Reference: <strong style="font-family:monospace">${escHtml(order.id)}</strong>
      </div>
    </div>
    <div style="margin-bottom:24px">
      <div style="font-size:11px;color:#999;letter-spacing:1px;text-transform:uppercase;margin-bottom:8px">Delivery Address</div>
      <div style="color:#333;font-size:14px;line-height:1.6">${address}</div>
    </div>
    <p style="color:#888;font-size:13px;line-height:1.6;margin:0 0 20px">Questions? Email us at <a href="mailto:support@pheran.ng" style="color:#2D1B4E;font-weight:600">support@pheran.ng</a> and quote your order reference.</p>
    <div style="background:#F7F4F0;border-radius:8px;padding:16px 20px;text-align:center">
      <p style="margin:0 0 10px;color:#555;font-size:13px;line-height:1.6">Once your order arrives, we'd love to hear how it went.</p>
      <a href="https://g.page/r/CXT4uvIepBYIEBM/review" style="color:#2D1B4E;font-weight:700;font-size:13px;text-decoration:none">★ Leave us a Google review →</a>
    </div>
  </td></tr>
  <tr><td style="background:#F7F4F0;padding:24px;text-align:center">
    <div style="font-family:Georgia,serif;font-size:13px;letter-spacing:5px;color:#2D1B4E;margin-bottom:6px">PHERAN</div>
    <div style="font-size:11px;color:#aaa">© ${year} PHERAN Fashion Limited · Nigeria</div>
  </td></tr>
</table>
</td></tr></table>
</body></html>`
  // Resolves on success, rejects on failure (network error or a non-ok Resend
  // response) — callers decide whether to swallow that or let a queue retry
  // it. Previously this caught everything internally and just warned, so a
  // Resend blip silently lost the customer's order confirmation for good.
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: `PHERAN <orders@pheran.ng>`,
      to: [email],
      subject: `Your PHERAN order ${order.id} is confirmed`,
      html,
    }),
  })
  if (!res.ok) {
    const body = await res.text().catch(()=>'')
    throw new Error(`Resend API error ${res.status}: ${body}`)
  }
  console.log('[email] Order confirmation sent to', email)
}

// ─── Supabase client (optional — falls back to data.json if not configured) ──
let supabase = null
try {
  const { createClient } = require('@supabase/supabase-js')
  const SUPA_URL = process.env.SUPABASE_URL
  const SUPA_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY
  if (SUPA_URL && SUPA_KEY) {
    supabase = createClient(SUPA_URL, SUPA_KEY)
    console.log('[supabase] client ready →', SUPA_URL)
  }
} catch(e) { console.warn('[supabase] not available:', e.message) }

// Shared JWT signing secret for the local users.json fallback auth path (only used
// when Supabase Auth isn't configured). Defined once at module scope so the signer
// and verifier always agree. This repo is public, so a fixed fallback string here
// would let anyone forge a session for any account — an unset JWT_SECRET gets a
// random one generated for this run instead.
if (!process.env.JWT_SECRET) {
  console.warn('[auth] WARNING: JWT_SECRET not set — generated a random secret for this run. Set JWT_SECRET in the environment so sessions survive a restart.')
}
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex')

const app = express()
app.disable('x-powered-by') // don't advertise the framework
// Railway's edge (and Cloudflare, once the orange cloud is enabled) terminates
// TLS and proxies to this process, so req.socket.remoteAddress is a proxy hop —
// the same value for every visitor on earth. Without this setting every client
// collapsed into a single rate-limit bucket: 20 requests to /api/auth locked
// *all* customers out of login for 15 minutes, and 60 to /api/orders blocked
// all checkout. One attacker could take the store offline with a request every
// 15 seconds.
//
// This MUST be a hop count, not `true`. With `true`, Express trusts the entire
// X-Forwarded-For chain and req.ip becomes its leftmost entry — which is the
// part the *client* wrote. An attacker would then get a fresh rate-limit bucket
// per forged header, turning every limit below into a no-op. A number tells
// Express exactly how many proxies sit in front of us so it skips those and
// reads the first address it didn't receive from an untrusted source.
//
// Set TRUST_PROXY_HOPS to 2 when Cloudflare proxying is enabled in front of
// Railway. Getting this number wrong is fail-safe in one direction only: too
// high hands out spoofable buckets, too low shares one bucket. Verify against
// /api/health-ip below after any change to the proxy chain.
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS) || 1)

// Single source of truth for "who is this request from", used by every limiter.
//
// Deliberately does NOT read CF-Connecting-IP. That header is only trustworthy
// on requests that actually passed through Cloudflare, and a Railway service
// stays reachable on its *.up.railway.app hostname regardless of what the
// pheran.ng DNS record points at — so an attacker can hit the origin directly
// and set CF-Connecting-IP to whatever they like. With the hop count correct,
// req.ip already resolves to the real client through Cloudflare anyway:
// Cloudflare appends the true client IP to X-Forwarded-For and Railway appends
// Cloudflare's, so skipping 2 trusted hops lands exactly on the client.
function clientIp(req) { return req.ip || 'unknown' }

// Shared state backend — optional. Rate limits, the admin brute-force lockout,
// and the orders fallback store all need to agree across every Railway replica
// to mean anything (an in-memory Map is only correct on a single instance: a
// 20-request limit becomes a 20-request-per-replica limit, and the admin
// lockout resets every time the balancer picks a different instance). When
// REDIS_URL isn't set — local dev, the test suite — everything below falls
// back to the original in-memory Maps, so neither needs Redis to run.
let redis = null
if (process.env.REDIS_URL) {
  const Redis = require('ioredis')
  // Low retries + a short command timeout so a Redis outage degrades to the
  // in-memory fallback within ~200ms instead of ioredis retrying for several
  // seconds first — verified this was adding multi-second latency to every
  // login/checkout/admin request during an outage before this was tuned down.
  redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, commandTimeout: 200 })
  redis.on('error', e => console.warn('[redis] connection error:', e.message))
  redis.on('connect', () => console.log('[redis] connected'))
} else {
  console.warn('[redis] REDIS_URL not set — rate limits, the admin lockout, and the orders fallback store are all per-instance in-memory only. Fine for local dev; if this is running with more than one replica, every limit is silently weaker than it looks (a 20-request limit becomes 20-per-replica, and the admin lockout resets whenever the load balancer picks a different instance).')
}

// Order-confirmation email queue. sendOrderEmail() previously ran fire-and-
// forget with every error swallowed — a Resend blip or transient network
// error silently lost the customer's confirmation email for good, with no
// retry and nothing to show it ever happened. BullMQ gives it a durable,
// retried job instead: up to 5 attempts with exponential backoff, persisted
// in Redis so it survives a process restart mid-retry. Falls back to the
// original direct fire-and-forget send when Redis isn't configured (local
// dev, tests) — same as before in that case, just no worse.
//
// Uses its own ioredis connection rather than the `redis` client above:
// BullMQ's blocking commands require maxRetriesPerRequest: null, which would
// be the wrong setting for the rate limiters' fail-open-fast behavior.
let emailQueue = null
if (process.env.REDIS_URL) {
  const { Queue, Worker } = require('bullmq')
  const Redis = require('ioredis')
  const bullConnection = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null })
  emailQueue = new Queue('order-emails', {
    connection: bullConnection,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 30000 },
      removeOnComplete: { age: 86400, count: 500 },
      removeOnFail: { age: 604800 }, // kept a week so a persistent failure (e.g. bad API key) is inspectable
    },
  })
  const emailWorker = new Worker('order-emails', async job => {
    const order = await fetchOrderForEmail(job.data.orderId)
    if (!order) throw new Error(`Order ${job.data.orderId} not found for confirmation email`)
    await sendOrderEmail(order)
  }, { connection: bullConnection })
  // 'failed' fires on every failed attempt, not just once retries run out —
  // verified against a real (intentionally broken) Resend key, which logged
  // this after attempt 1 alone. Only alert Sentry once the job has genuinely
  // exhausted its retries; earlier attempts are expected noise from a
  // transient blip and BullMQ is already about to retry them on its own.
  emailWorker.on('failed', (job, err) => {
    const exhausted = job && job.attemptsMade >= job.opts.attempts
    if (!exhausted) { console.warn('[email-queue] attempt failed, will retry:', job?.id, err.message); return }
    console.error('[email-queue] job failed after all retries:', job?.id, err.message)
    reportError(err, { orderId: job?.data?.id, queueJobId: job?.id })
  })
  console.log('[email-queue] BullMQ worker started')
}

// gzip/brotli-equivalent compression for every response — text payloads (HTML,
// CSS, JS, JSON) typically shrink 60-80%, which matters a lot on the mobile
// networks most of this site's traffic comes in on.
app.use(require('compression')())

// CORS — only allow known production origins and localhost for dev
const _PROD_ORIGINS = ['https://pheran.ng', 'https://www.pheran.ng', 'https://admin.pheran.ng']
const _EXTRA_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
// Per-request options, so CORS headers (including Access-Control-Allow-Credentials)
// are only sent when a recognised cross-origin caller asks. Same-origin requests,
// curl and server-to-server calls have no Origin and need no CORS headers.
// An unrecognised origin gets none either, so the browser blocks its reads.
app.use(cors((req, cb) => {
  const origin = req.headers.origin
  const allowed = !!origin && ([..._PROD_ORIGINS, ..._EXTRA_ORIGINS].includes(origin) ||
    /^https?:\/\/localhost(:\d+)?$/.test(origin))
  cb(null, allowed ? { origin: true, credentials: true } : { origin: false })
}))
// navigator.sendBeacon() (used for session-tracking on page unload) sends its
// body as Content-Type: text/plain, not application/json — without this, every
// beacon's payload silently fails to parse and the route 400s on an "empty" body.
app.use(express.json({ limit: '1mb', type: ['application/json', 'text/plain'] }))
// cookie-parser must run before any middleware/route reads req.cookies (admin auth, etc.)
try { app.use(require('cookie-parser')()) } catch (e) { console.warn('cookie-parser missing') }

// Inline <script> blocks only run with this request's nonce, so injected HTML
// (a product title with a <script> in it, say) can't run code. Every HTML
// response is stamped here, whichever way it is sent: res.send, res.sendFile
// or the static .html handler below.
function addScriptNonce(html, nonce) {
  // Inline code only: external files are covered by the host list, and JSON-LD
  // / JSON data blocks are never executed.
  return html.replace(/<script\b(?![^>]*\b(?:nonce|src)=)(?![^>]*\btype="application\/(?:ld\+)?json")/gi, `<script nonce="${nonce}"`)
}
function staticHtml(root) {
  root = path.resolve(root)
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    let p
    try { p = decodeURIComponent(req.path) } catch { return next() }
    if (p.endsWith('/')) p += 'index.html'
    if (!p.toLowerCase().endsWith('.html')) return next()
    const file = path.resolve(root, '.' + p)
    if (!file.startsWith(root + path.sep)) return next()
    fs.readFile(file, 'utf8', (err, html) => {
      if (err) return next()
      res.setHeader('Cache-Control', 'no-cache, must-revalidate')
      res.type('html').send(html)
    })
  }
}

// Security headers — applied to every response
app.use((req, res, next) => {
  const nonce = crypto.randomBytes(16).toString('base64')
  res.locals.cspNonce = nonce
  const _send = res.send.bind(res)
  res.send = body => _send(typeof body === 'string' && /^\s*(<!doctype|<html)/i.test(body) ? addScriptNonce(body, nonce) : body)
  const _sendFile = res.sendFile.bind(res)
  res.sendFile = (file, ...rest) => {
    if (typeof file === 'string' && /\.html$/i.test(file)) {
      try { return res.type('html').send(fs.readFileSync(file, 'utf8')) } catch {}
    }
    return _sendFile(file, ...rest)
  }
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('X-XSS-Protection', '0') // modern browsers: disable legacy XSS auditor (CSP handles this)
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()')
  // Our pages never need a handle on windows from other sites, or the reverse.
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  // API responses are for this site only; static images stay embeddable (shares, previews).
  if (req.path.startsWith('/api/')) res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  // The admin is already disallowed in robots.txt; this also covers links to it found elsewhere.
  if (req.path.startsWith('/admin') || req.path.startsWith('/api/admin')) res.setHeader('X-Robots-Tag', 'noindex, nofollow')
  // HSTS — only on HTTPS (Railway / production)
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || req.secure
  if (isHttps) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload')
  // Content Security Policy
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' https://www.googletagmanager.com https://js.sentry-cdn.com https://browser.sentry-cdn.com`,          // inline scripts need this request's nonce; inline onclick= is gone (see /on.js); GTM loads gtag.js; Sentry's loader pulls the full SDK from browser.sentry-cdn.com
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://*.supabase.co https://mowkcvzulxdvfcyqftkd.supabase.co https://www.google-analytics.com https://www.googletagmanager.com https://www.google.com https://www.google.com.ng",
    "connect-src 'self' https://*.supabase.co https://api.supabase.com https://www.google-analytics.com https://*.google-analytics.com https://analytics.google.com https://www.googletagmanager.com https://stats.g.doubleclick.net https://www.google.com https://www.google.com.ng https://*.ingest.us.sentry.io https://o4509921943158784.ingest.us.sentry.io",
    "media-src 'self' blob: https://*.supabase.co",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '))
  next()
})

// Block direct HTTP access to server-side files exposed via express.static
app.use((req, res, next) => {
  const p = req.path.toLowerCase()
  if (
    p.includes('/mock-server/') ||
    // The admin pages are only served through /admin, behind the session check;
    // the repo-root static handler would otherwise hand them out at /mvp/admin/.
    p.startsWith('/mvp/admin') ||
    p.includes('/node_modules/') ||
    p.includes('.env') ||
    /\/users\.json($|\?)/.test(p) ||
    // Repo files that express.static would otherwise serve from the repo root:
    // config, SQL, docs and scripts. None are needed by the site.
    /\.(sql|toml|md|ya?ml|lock|sh|ps1)$/.test(p) ||
    /\/(package(-lock)?\.json|apply-email-templates\.js|_headers)$/.test(p) ||
    (/\/\./.test(p) && !p.startsWith('/.well-known/'))
  ) return res.status(403).end()
  next()
})

// ── Admin activity log ───────────────────────────────────────────────────────
// Sign-ins, failed sign-ins, lockouts, sign-outs and every admin change, with
// time, IP, country and browser. Stored in Supabase (admin_audit, see
// audit-setup.sql); the last 200 are also kept in memory so the log works
// locally and before the table exists. Writing never blocks or fails a request.
const _auditMem = []
let _auditTableMissing = false
function audit(req, action, target, detail) {
  const row = {
    at: new Date().toISOString(),
    action: String(action).slice(0, 40),
    target: target == null ? null : String(target).slice(0, 120),
    detail: detail || null,
    ip: clientIp(req),
    country: (/^[A-Z]{2}$/.test(String(req.headers['cf-ipcountry'] || '')) ? req.headers['cf-ipcountry'] : null),
    user_agent: String(req.headers['user-agent'] || '').slice(0, 200),
  }
  _auditMem.unshift(row); if (_auditMem.length > 200) _auditMem.length = 200
  if (!supabase || _auditTableMissing) return
  supabase.from('admin_audit').insert(row).then(({ error }) => {
    if (!error) return
    if (/admin_audit|relation|does not exist|schema cache/i.test(error.message)) {
      _auditTableMissing = true
      console.warn('[audit] admin_audit table missing — run audit-setup.sql. Keeping entries in memory only.')
    } else console.warn('[audit] insert failed:', error.message)
  }, e => console.warn('[audit] insert failed:', e.message))
}
// Successful admin changes are logged after the response, from the route and
// body, so the routes themselves need no audit calls.
const AUDIT_ROUTES = [
  ['POST', /^\/api\/products\/admin$/, 'product_save', r => [r.body?.id || 'new', { title: String(r.body?.title || '').slice(0, 80) }]],
  ['DELETE', /^\/api\/products\/admin$/, 'product_delete', r => [r.body?.id]],
  ['PATCH', /^\/api\/admin\/orders\/([^/]+)\/status$/, 'order_status', (r, m) => [m[1], { status: r.body?.status }]],
  ['PATCH', /^\/api\/admin\/orders\/([^/]+)\/payment$/, 'order_payment', (r, m) => [m[1], { confirmed: r.body?.confirmed !== false }]],
  ['GET', /^\/api\/admin\/orders\/export$/, 'orders_export', r => [null, { query: r.query }]],
  ['PUT', /^\/api\/admin\/site-settings$/, 'site_content', () => [null]],
  ['PUT', /^\/api\/admin\/product-order$/, 'product_order', r => [null, { count: Array.isArray(r.body?.ids) ? r.body.ids.length : 0 }]],
  ['POST', /^\/api\/upload$/, 'upload', r => [null, { files: (r.files || []).map(f => String(f.originalname).slice(0, 80)).slice(0, 10) }]],
  ['POST', /^\/api\/custom-config$/, 'custom_orders_settings', () => [null]],
  ['POST', /^\/api\/cache\/(clear|prune)$/, 'cache', (r, m) => [m[1]]],
  ['POST', /^\/api\/admin\/logout$/, 'logout', () => [null]],
]
app.use((req, res, next) => {
  for (const [method, re, action, pick] of AUDIT_ROUTES) {
    const m = req.method === method && re.exec(req.path)
    if (!m) continue
    res.on('finish', () => {
      if (res.statusCode >= 400) return
      try { const [target, detail] = pick(req, m); audit(req, action, target, detail) } catch (e) { console.warn('[audit]', e.message) }
    })
    break
  }
  next()
})

// Fixed-window counter shared by every rate limit in this file. Redis INCR is
// atomic, so concurrent requests from the same key can't race past the limit
// the way a plain read-then-write on a Map could. Falls back to the Map when
// Redis isn't configured (local dev, tests) — a limit is only shared across
// Railway replicas when Redis is; per-instance is still correct, just looser,
// on a single instance.
//
// On a Redis error this falls through to the same in-memory Map used when
// Redis isn't configured at all, rather than returning 0 ("not limited yet").
// Returning 0 was demonstrated to take the admin brute-force lockout
// completely offline for the duration of any Redis blip — 15 wrong-PIN
// requests against a dead Redis connection, zero 429s. Per-replica limiting
// during an outage is weaker than normal but is a real limit; "no limit at
// all" is not an acceptable degradation for the credential gate specifically,
// and there's no reason the customer-facing limits need the fully-open
// version either when the Map fallback is sitting right there already.
async function windowedCount(map, prefix, key, windowMs) {
  if (redis) {
    try {
      const rkey = `${prefix}:${key}`
      const count = await redis.incr(rkey)
      if (count === 1) await redis.pexpire(rkey, windowMs)
      return count
    } catch (e) {
      console.warn('[redis] rate-limit check failed, using in-memory fallback:', e.message)
      // fall through to the Map path below
    }
  }
  const now = Date.now()
  const rec = map.get(key) || { n: 0, t: now }
  if (now - rec.t > windowMs) { rec.n = 0; rec.t = now }
  rec.n++
  map.set(key, rec)
  return rec.n
}
async function windowedClear(map, prefix, key) {
  if (redis) {
    try { await redis.del(`${prefix}:${key}`); return } catch (e) { console.warn('[redis] rate-limit clear failed, clearing in-memory fallback too:', e.message) }
  }
  // Also runs when Redis is down (see windowedCount) — the Map is what's
  // actually being checked while Redis is unreachable, so it's what needs
  // clearing on a correct PIN, not just the Redis key that isn't in use.
  map.delete(key)
}

// Rate-limit auth endpoints — 20 attempts per IP per 15 minutes.
// Also covers /api/admin/login — the PIN gate for the whole admin panel had no
// brute-force protection at all before this, since it isn't under /api/auth.
const _authRateMap = new Map()
async function authRateLimit(req, res, next) {
  const count = await windowedCount(_authRateMap, 'rl:auth', clientIp(req), 900000)
  if (count > 20) return res.status(429).set('Retry-After', '900').json({ ok: false, error: 'Too many requests — try again in 15 minutes' })
  next()
}
app.use('/api/auth', authRateLimit)
app.use('/api/admin/login', authRateLimit)

// Every limiter here keys on client IP, so each distinct attacker IP allocates a
// Map entry that previously lived until restart — an attacker rotating source
// addresses could grow these without bound. Sweep expired windows every 15 min.
setInterval(() => {
  const now = Date.now()
  for (const map of [_authRateMap, _mutationRateMap, _adminFailMap]) {
    for (const [k, v] of map.entries()) if (now - v.t > 900000) map.delete(k)
  }
}, 900000).unref()

// On admin.pheran.ng, the bare root should show the admin panel instead of the
// storefront homepage. Deliberately narrow — only the exact "/" path, not
// "doesn't start with /admin" as this used to read. That broader form rewrote
// every API call the admin panel's own JS makes (/api/admin/login,
// /api/products, /api/admin/orders, ...) into a nonsense /admin/api/... path
// that matches nothing, so every one of them silently 401'd. Same-origin asset
// requests like /kill-sw.js were caught by it too.
app.use((req, _res, next) => {
  const host = (req.headers.host || '').split(':')[0]
  if (host === 'admin.pheran.ng' && req.path === '/') {
    req.url = '/admin/' + req.url.slice(1)
  }
  next()
})

// ── Traffic analytics ────────────────────────────────────────────────────
// Records one row per storefront page view for the admin Traffic section.
// Location comes from Cloudflare's request headers (cf-ipcountry always; city
// and region only when "Add visitor location headers" is on in Cloudflare).
// No IP address is stored and no cookie is set: a visitor is a hash of
// IP + browser that changes every day, so the same person can be counted once
// a day but can't be followed from one day to the next. Bots, link previews,
// prefetches and the admin's own visits are skipped.
const TRAFFIC_BOT_RE = /bot|crawl|spider|slurp|preview|lighthouse|headless|pingdom|uptime|monitor|curl|wget|python|node-fetch|undici|axios|go-http|java\/|okhttp|facebookexternalhit|whatsapp|telegram|discord|embedly|skype|slack/i
const TRAFFIC_LOCAL = [] // used only when Supabase isn't configured (local dev, tests)
const _trafficBuf = []
let _trafficSalt = { day: '', salt: '' }
let _trafficWarned = false
function _trafficVisitor(day, ip, ua) {
  // Derived from the server secret so both replicas agree on today's salt
  // without sharing state; a new day gives unrelated hashes.
  if (_trafficSalt.day !== day) _trafficSalt = { day, salt: crypto.createHmac('sha256', JWT_SECRET).update('traffic:' + day).digest('hex') }
  return crypto.createHash('sha256').update(_trafficSalt.salt + '|' + ip + '|' + ua).digest('hex').slice(0, 16)
}
const _TRAFFIC_SOURCES = [
  [/(^|\.)google\./, 'Google'], [/(^|\.)bing\.com$/, 'Bing'], [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
  [/(^|\.)yahoo\./, 'Yahoo'], [/instagram\.com$/, 'Instagram'], [/(facebook\.com|fb\.com|fb\.me)$/, 'Facebook'],
  [/(^|\.)(t\.co|twitter\.com|x\.com)$/, 'X (Twitter)'], [/tiktok\.com$/, 'TikTok'], [/whatsapp\.(com|net)$|wa\.me$/, 'WhatsApp'],
  [/pinterest\./, 'Pinterest'], [/linkedin\.com$|lnkd\.in$/, 'LinkedIn'], [/snapchat\.com$/, 'Snapchat'],
]
function trafficSource(req, refHost, ownHost) {
  const utm = typeof req.query?.utm_source === 'string' ? req.query.utm_source.trim().slice(0, 40) : ''
  if (utm) return utm.charAt(0).toUpperCase() + utm.slice(1)
  if (refHost && refHost !== ownHost && !refHost.endsWith('.pheran.ng') && refHost !== 'pheran.ng') {
    for (const [re, name] of _TRAFFIC_SOURCES) if (re.test(refHost)) return name
    return refHost.replace(/^www\./, '')
  }
  if (refHost) return 'Internal'
  const ua = req.headers['user-agent'] || ''
  if (/Instagram/.test(ua)) return 'Instagram'
  if (/FBAN|FBAV|FB_IAB/.test(ua)) return 'Facebook'
  if (/TikTok|musical_ly|BytedanceWebview/.test(ua)) return 'TikTok'
  return 'Direct'
}
function trafficDevice(ua) {
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobi/i.test(ua))) return 'Tablet'
  if (/Mobi|iPhone|iPod|Android/i.test(ua)) return 'Phone'
  return 'Computer'
}
function _hdr(req, name) {
  const v = req.headers[name]
  if (typeof v !== 'string' || !v) return null
  try { return decodeURIComponent(v).slice(0, 80) } catch (e) { return v.slice(0, 80) }
}
function recordPageView(req) {
  const ua = req.headers['user-agent'] || ''
  if (!ua || TRAFFIC_BOT_RE.test(ua)) return
  const purpose = String(req.headers['sec-purpose'] || req.headers['purpose'] || '')
  if (/prefetch|prerender/i.test(purpose)) return
  const dest = req.headers['sec-fetch-dest']
  if (dest && dest !== 'document') return
  if (hasAdminCookie(req)) return
  let refHost = null
  try { if (req.headers.referer) refHost = new URL(req.headers.referer).hostname.toLowerCase() } catch (e) {}
  const ownHost = (req.headers.host || '').split(':')[0].toLowerCase()
  const now = new Date()
  const day = now.toISOString().slice(0, 10)
  let country = (_hdr(req, 'cf-ipcountry') || '').toUpperCase()
  if (!/^[A-Z]{2}$/.test(country) || country === 'XX' || country === 'T1') country = null
  const row = {
    ts: now.toISOString(),
    day,
    path: req.path.slice(0, 200),
    product_id: req.path === '/product' && typeof req.query.id === 'string' ? req.query.id.slice(0, 80) : null,
    country,
    region: _hdr(req, 'cf-region'),
    city: _hdr(req, 'cf-ipcity'),
    source: trafficSource(req, refHost, ownHost),
    device: trafficDevice(ua),
    visitor: _trafficVisitor(day, clientIp(req), ua),
  }
  if (!supabase) { TRAFFIC_LOCAL.push(row); if (TRAFFIC_LOCAL.length > 50000) TRAFFIC_LOCAL.shift(); return }
  if (_trafficBuf.length < 5000) _trafficBuf.push(row)
}
async function flushPageViews() {
  if (!supabase || !_trafficBuf.length) return
  const rows = _trafficBuf.splice(0, _trafficBuf.length)
  try {
    const { error } = await supabase.from('page_views').insert(rows)
    if (error) throw new Error(error.message)
    _trafficWarned = false
  } catch (e) {
    // Most likely the table hasn't been created yet (see traffic-setup.sql).
    // Rows are dropped rather than kept, so a missing table can't grow memory.
    if (!_trafficWarned) console.warn('[traffic] could not save page views:', e.message)
    _trafficWarned = true
  }
}
setInterval(() => { flushPageViews() }, 10000).unref()
process.once('SIGTERM', () => { flushPageViews().finally(() => process.exit(0)) })
const _TRAFFIC_PAGES = new Set(['/', '/shop', '/product', '/cart', '/checkout', '/order-confirmed', '/account',
  '/policies', '/support', '/gallery', '/custom', '/about', '/guides/what-to-wear-to-an-owambe',
  '/guides/custom-aso-oke-dress-nigeria', '/guides/bespoke-evening-gown-cost-lagos', '/guides/custom-dresses-ibadan'])
app.use((req, res, next) => {
  if (req.method === 'GET' && _TRAFFIC_PAGES.has(req.path) && !(req.headers.host || '').startsWith('admin.')) {
    res.on('finish', () => { if (res.statusCode === 200) { try { recordPageView(req) } catch (e) {} } })
  }
  next()
})

// ── Site content (admin → Site content) ───────────────────────────────────
// Delivery prices and times, the homepage hero video, and the fixed images on
// the homepage, About page and guides. Pages carry markers: data-site="key"
// on delivery text, data-slot="key" on images. renderSitePage() fills them in
// as each page is served, so changes show without a redeploy and without a
// flash of the old content.
// Stored as one JSON file in the product-images storage bucket, so no extra
// database table is needed. Cached here and re-read every minute so both
// replicas pick up a change.
const SITE_SLOTS = {
  'home-hero':         { page: 'Homepage', name: 'Hero image (phones, and before the video starts)', def: '/media/hero-poster.jpg', sizes: '(min-width: 1024px) 50vw, 100vw' },
  'home-collection-1': { page: 'Homepage', name: 'Collections: Gowns & Dresses', def: '/img-red-gown-front.jpg', sizes: '(min-width: 1024px) 33vw, 100vw' },
  'home-collection-2': { page: 'Homepage', name: 'Collections: Two-piece Sets', def: '/img-wine-pinstripe.jpg', sizes: '(min-width: 1024px) 33vw, 100vw' },
  'home-collection-3': { page: 'Homepage', name: 'Collections: Made for You', def: '/img-mono-print-peplum-set.jpg', sizes: '(min-width: 1024px) 33vw, 100vw' },
  'home-signature-1':  { page: 'Homepage', name: 'Three ways to arrive: first', def: '/img-red-gown-side.webp', sizes: '(min-width: 1024px) 33vw, 100vw' },
  'home-signature-2':  { page: 'Homepage', name: 'Three ways to arrive: second', def: '/img-wine-pinstripe.webp', sizes: '(min-width: 1024px) 33vw, 100vw' },
  'home-signature-3':  { page: 'Homepage', name: 'Three ways to arrive: third', def: '/img-grey-linen-front.webp', sizes: '(min-width: 1024px) 33vw, 100vw' },
  'home-bespoke':      { page: 'Homepage', name: 'Bespoke band', def: '/img-brown-shirt-trouser-set.jpg', sizes: '(min-width: 1024px) 50vw, 100vw' },
  'home-journal-1':    { page: 'Homepage', name: 'Journal: What to wear to an owambe', def: '/img-red-gown-front.jpg', sizes: '(min-width: 1024px) 33vw, 100vw' },
  'home-journal-2':    { page: 'Homepage', name: 'Journal: Custom aso-oke dresses', def: '/img-mono-print-peplum-set.jpg', sizes: '(min-width: 1024px) 33vw, 100vw' },
  'home-journal-3':    { page: 'Homepage', name: 'Journal: What a bespoke gown costs', def: '/img-red-gown-side.jpg', sizes: '(min-width: 1024px) 33vw, 100vw' },
  'about-founder':     { page: 'About', name: 'Founder photo', def: '/owner.jpg', sizes: '(min-width: 1024px) 50vw, 100vw' },
  'about-studio':      { page: 'About', name: 'Studio photo', def: '/img-wine-pinstripe.jpg', sizes: '(min-width: 1024px) 50vw, 100vw' },
  'guide-owambe-1':    { page: 'Guides', name: 'Owambe guide: first look', def: 'https://mowkcvzulxdvfcyqftkd.supabase.co/storage/v1/object/public/product-images/img-red-gown-front.jpg', sizes: '(min-width: 1024px) 50vw, 100vw' },
  'guide-owambe-2':    { page: 'Guides', name: 'Owambe guide: second look', def: 'https://mowkcvzulxdvfcyqftkd.supabase.co/storage/v1/object/public/product-images/img-wine-pinstripe.jpg', sizes: '(min-width: 1024px) 50vw, 100vw' },
  'guide-gown-1':      { page: 'Guides', name: 'Gown cost guide', def: 'https://mowkcvzulxdvfcyqftkd.supabase.co/storage/v1/object/public/product-images/img-red-gown-side.jpg', sizes: '(min-width: 1024px) 50vw, 100vw' },
}
const SITE_DEFAULTS = {
  delivery: {
    standard: { label: 'Standard delivery', eta: '3–5 business days', fee: 1500 },
    express:  { label: 'Express delivery',  eta: '1–2 business days', fee: 3500 },
    freeOver: 100000, // 0 = no free delivery
  },
}
const SITE_FILE = 'settings/site.json'
const SITE_LOCAL_PATH = process.env.SITE_SETTINGS_PATH || path.join(__dirname, 'site-settings.json')
// Our own Supabase project's host, as a regex fragment. The image resizer and
// the site settings accept storage URLs from this project only; without it any
// Supabase project's files could be resized through our server. When
// SUPABASE_URL isn't a project URL (local dev, tests) any project is accepted.
const OWN_SUPABASE_HOST_RE = (() => {
  try {
    const h = new URL(process.env.SUPABASE_URL || '').hostname
    if (/^[a-z0-9]{20}\.supabase\.co$/.test(h)) return h.replace(/\./g, '\\.')
  } catch (e) { /* not set */ }
  return '[a-z0-9]{20}\\.supabase\\.co'
})()
const SITE_URL_RE = new RegExp('^(https:\\/\\/' + OWN_SUPABASE_HOST_RE + '\\/storage\\/v1\\/object\\/public\\/[A-Za-z0-9._~%\\/-]+|\\/uploads\\/[A-Za-z0-9._-]+)$')
let _site = null

function _siteStr(v, n) { return typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n) : '' }
function _siteMoney(v, d, max) { const x = Math.round(Number(v)); return v !== '' && v != null && Number.isFinite(x) && x >= 0 && x <= max ? x : d }
// Validates anything (stored file or admin input) into a complete settings object.
function siteMerge(raw) {
  raw = raw && typeof raw === 'object' ? raw : {}
  const D = SITE_DEFAULTS.delivery, rd = raw.delivery || {}
  const opt = (r, d) => ({ label: _siteStr(r?.label, 60) || d.label, eta: _siteStr(r?.eta, 60) || d.eta, fee: _siteMoney(r?.fee, d.fee, 10000000) })
  const url = u => typeof u === 'string' && SITE_URL_RE.test(u) ? u : ''
  const images = {}
  for (const k of Object.keys(SITE_SLOTS)) {
    const v = raw.images?.[k]
    if (v && url(v.url)) images[k] = { url: url(v.url), alt: _siteStr(v.alt, 200) }
  }
  const video = url(raw.hero?.video)
  const productOrder = [...new Set((Array.isArray(raw.productOrder) ? raw.productOrder : [])
    .filter(id => typeof id === 'string' && /^[\w-]{1,100}$/.test(id)))].slice(0, 2000)
  return {
    delivery: { standard: opt(rd.standard, D.standard), express: opt(rd.express, D.express), freeOver: _siteMoney(rd.freeOver, D.freeOver, 100000000) },
    hero: { video: /\.(mp4|webm|mov)$/i.test(video) ? video : '' },
    images,
    productOrder,
    updatedAt: _siteStr(raw.updatedAt, 40) || null,
  }
}
function getSite() { return _site || siteMerge({}) }

// Plain text of an HTML fragment, for structured data.
function htmlText(s) {
  return String(s).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim()
}
// A page with an FAQ (support) gets FAQPage markup generated from that same FAQ,
// so the two can't drift apart — including the delivery answers, which change
// with the admin's Site content settings.
function addFaqLd(html) {
  if (!html.includes('class="faq-q"') && !html.includes('class="qa-q"')) return html
  // Support page: <button class="faq-q">…</button><div class="faq-a">…</div>
  // Guides: <h3 class="qa-q">…</h3><p class="qa-a">…</p>
  const re = /<button[^>]*class="faq-q"[^>]*>([\s\S]*?)<span class="faq-arrow"[\s\S]*?<\/button>\s*<div class="faq-a">([\s\S]*?)<\/div>|<h3 class="qa-q">([\s\S]*?)<\/h3>\s*<p class="qa-a">([\s\S]*?)<\/p>/g
  const items = []
  for (let m of html.matchAll(re)) {
    if (m[3] !== undefined) m = [m[0], m[3], m[4]]
    const q = htmlText(m[1]), a = htmlText(m[2])
    if (q && a) items.push({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })
  }
  if (!items.length) return html
  const ld = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: items }
  return html.replace('</head>', `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>\n</head>`)
}
const fmtNaira = n => '₦' + Math.round(Number(n) || 0).toLocaleString('en-US')
// The site runs as more than one copy (Railway replicas). The copy that takes a
// save updates at once; the others notice through siteChanged(), a cheap check of
// the stored file's version every few seconds, and then reload it.
let _siteVersion = null
async function siteFileVersion() {
  if (!supabase) {
    try { return String(fs.statSync(SITE_LOCAL_PATH).mtimeMs) } catch (e) { return 'none' }
  }
  const { data, error } = await supabase.storage.from('product-images').list('settings', { search: 'site.json', limit: 10 })
  if (error || !data) return null
  const f = data.find(o => o.name === 'site.json')
  return f ? String(f.metadata?.eTag || f.updated_at || f.metadata?.lastModified || '') || null : 'none'
}
// Reads the stored file through a fresh signed link, so no cache between us and
// storage can hand back an older copy; falls back to a plain download.
async function readSiteFile() {
  try {
    const { data } = await supabase.storage.from('product-images').createSignedUrl(SITE_FILE, 60, { cacheNonce: Date.now() })
    if (data?.signedUrl) {
      const r = await fetch(data.signedUrl, { cache: 'no-store', signal: AbortSignal.timeout(8000) })
      if (r.ok) return { raw: JSON.parse(await r.text()) }
      if (r.status === 400 || r.status === 404) return { missing: true }
    }
  } catch (e) { /* fall back below */ }
  const { data, error } = await supabase.storage.from('product-images').download(SITE_FILE)
  if (!error && data) return { raw: JSON.parse(await data.text()) }
  return { missing: true }
}
async function refreshSite() {
  try {
    let raw = null
    const version = await siteFileVersion().catch(() => null)
    if (supabase) {
      const got = await readSiteFile()
      if (got.raw) raw = got.raw
      // A missing file (nothing saved yet) also comes back as an error: keep defaults.
      else if (_site) { _siteVersion = version; return }
    } else if (fs.existsSync(SITE_LOCAL_PATH)) {
      raw = JSON.parse(fs.readFileSync(SITE_LOCAL_PATH, 'utf8'))
    }
    const before = JSON.stringify(getSite().productOrder)
    _site = siteMerge(raw)
    _siteVersion = version
    if (JSON.stringify(_site.productOrder) !== before) PRODUCT_CACHE.clear()
  } catch (e) { console.warn('[site] could not load settings:', e.message) }
}
let _siteChecking = false
async function siteChanged() {
  if (_siteChecking) return
  _siteChecking = true
  try {
    const v = await siteFileVersion()
    if (v && v !== _siteVersion) await refreshSite()
  } catch (e) { /* try again next round */ } finally { _siteChecking = false }
}
async function saveSite(settings) {
  const body = JSON.stringify(settings, null, 2)
  if (supabase) {
    const { error } = await supabase.storage.from('product-images')
      .upload(SITE_FILE, Buffer.from(body), { contentType: 'application/json', upsert: true, cacheControl: '0' })
    if (error) throw new Error(error.message)
  } else {
    fs.writeFileSync(SITE_LOCAL_PATH, body)
  }
  const orderChanged = JSON.stringify(getSite().productOrder) !== JSON.stringify(settings.productOrder)
  _site = settings
  if (orderChanged) PRODUCT_CACHE.clear()
}
setInterval(() => { siteChanged() }, Math.max(500, Number(process.env.SITE_CHECK_MS) || 3000)).unref()
// Full reload every minute anyway, as before, in case a version check fails.
setInterval(() => { refreshSite() }, 60000).unref()

function _naira(n) { return n ? '₦' + Number(n).toLocaleString('en-NG') : 'Free' }
function siteTexts(d) {
  const std = d.standard, exp = d.express, free = d.freeOver > 0, over = _naira(d.freeOver)
  return {
    'banner': free ? `Free delivery on orders over ${over}` : `Delivery across Nigeria from ${_naira(std.fee)}`,
    'free-short': free ? `Free over ${over}` : `From ${_naira(std.fee)}`,
    'free-long': free ? `Free delivery over ${over}` : `Delivery from ${_naira(std.fee)}`,
    'std-line': `${std.label}: ${std.eta} · ${_naira(std.fee)}`,
    'exp-line': `${exp.label}: ${exp.eta} · ${_naira(exp.fee)}`,
    'free-line': free ? `Free delivery on orders over ${over}` : 'Delivery is charged on every order',
    'faq-times': `${std.label} takes ${std.eta}. ${exp.label} takes ${exp.eta}.`,
    'faq-free': free
      ? `Yes! Orders over ${over} qualify for free ${std.label.toLowerCase()}. ${exp.label} is always ${_naira(exp.fee)} regardless of order value.`
      : `Not at the moment. ${std.label} is ${_naira(std.fee)} and ${exp.label.toLowerCase()} is ${_naira(exp.fee)}.`,
    'std-label': std.label, 'std-eta': std.eta, 'std-price': _naira(std.fee),
    'exp-label': exp.label, 'exp-eta': exp.eta, 'exp-price': _naira(exp.fee),
  }
}
// Fee for an order, shared by the server's order total (and mirrored in checkout/cart JS).
function deliveryFeeFor(method, subtotal) {
  const d = getSite().delivery
  if (method === 'international') return 0
  if (method === 'express') return d.express.fee
  return d.freeOver > 0 && subtotal >= d.freeOver ? 0 : d.standard.fee
}
// ── Google reviews on the homepage ──────────────────────────────────────
// The homepage "In their words" section shows PHERAN's reviews from its Google
// Business Profile, fetched with the Places API (New) and kept for 6 hours.
// Needs GOOGLE_PLACES_API_KEY; without it, or until the first fetch works,
// the section shows only links to read and write reviews on Google.
const GOOGLE_REVIEW_LINK = 'https://g.page/r/CXT4uvIepBYIEBM/review'
const GOOGLE_PLACE_ID = process.env.GOOGLE_PLACE_ID || 'ChIJfxybVs7tORARdPi68h6kFgg'
const GOOGLE_PLACES_ENDPOINT = process.env.GOOGLE_PLACES_ENDPOINT || 'https://places.googleapis.com/v1/places/'
let _gReviews = null // { rating, count, mapsUri, reviews: [...] }
async function refreshGoogleReviews() {
  const key = process.env.GOOGLE_PLACES_API_KEY
  if (!key) return
  try {
    const r = await fetch(GOOGLE_PLACES_ENDPOINT + encodeURIComponent(GOOGLE_PLACE_ID), {
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'rating,userRatingCount,reviews,googleMapsUri' },
      signal: AbortSignal.timeout(10000),
    })
    if (!r.ok) { console.warn('[reviews] Google Places ' + r.status + ': ' + (await r.text()).slice(0, 200)); return }
    const d = await r.json()
    const reviews = (d.reviews || []).map(v => ({
      rating: Math.max(0, Math.min(5, Math.round(Number(v.rating) || 0))),
      text: String(v.originalText?.text || v.text?.text || '').trim().slice(0, 600),
      name: String(v.authorAttribution?.displayName || 'Google user').slice(0, 80),
      authorUri: /^https:\/\/(www\.)?google\.com\//.test(v.authorAttribution?.uri || '') ? v.authorAttribution.uri : '',
      when: String(v.relativePublishTimeDescription || '').slice(0, 40),
    })).filter(v => v.text && v.rating)
    const mapsUri = /^https:\/\/(maps\.google\.com|www\.google\.com\/maps)\//.test(d.googleMapsUri || '') ? d.googleMapsUri : ''
    const changed = JSON.stringify(reviews) !== JSON.stringify(_gReviews?.reviews)
    _gReviews = { rating: Number(d.rating) || 0, count: Number(d.userRatingCount) || 0, mapsUri, reviews }
    if (changed) console.log('[reviews] ' + reviews.length + ' Google reviews loaded')
  } catch (e) { console.warn('[reviews] Google Places failed:', e.message) }
}
setTimeout(() => { refreshGoogleReviews() }, 1500).unref()
setInterval(() => { refreshGoogleReviews() }, 6 * 60 * 60 * 1000).unref()
function googleReviewsHtml(g) {
  const stars = n => '★'.repeat(n) + '☆'.repeat(5 - n)
  const cards = g.reviews.slice(0, 3).map(v => {
    const name = v.authorUri ? `<a href="${escAttr(v.authorUri)}" target="_blank" rel="noopener nofollow">${escHtml(v.name)}</a>` : escHtml(v.name)
    return `
        <figure class="testimonial-card reveal">
          <div class="t-stars" aria-label="${v.rating} out of 5 stars">${stars(v.rating)}</div>
          <blockquote class="t-body">“${escHtml(v.text)}”</blockquote>
          <figcaption class="t-author"><span class="t-avatar" aria-hidden="true">${escHtml(v.name.trim().charAt(0).toUpperCase() || 'G')}</span><div><div class="t-name">${name}</div><div class="t-meta">Google review${v.when ? ' · ' + escHtml(v.when) : ''}</div></div></figcaption>
        </figure>`
  }).join('')
  const all = g.mapsUri ? ` · <a href="${escAttr(g.mapsUri)}" target="_blank" rel="noopener">Read all on Google</a>` : ''
  return `<p class="g-rating">${g.rating.toFixed(1)} <span aria-hidden="true">★</span> on Google · ${g.count} review${g.count === 1 ? '' : 's'}${all} · <a href="${GOOGLE_REVIEW_LINK}" target="_blank" rel="noopener">Write a review</a></p>
      <div class="testimonial-grid">${cards}
      </div>`
}
function renderSitePage(html) {
  const s = getSite(), t = siteTexts(s.delivery)
  // Product cards in the guides: title, price and photo come from the live
  // catalogue (hand-written prices went stale); a card for a product that is
  // gone is left out.
  html = html.replace(/<a class="inline-shop-card" href="\/product\?id=([^"&]+)">([\s\S]*?)<\/a>\n?/g, (m, id, inner) => {
    const p = loadData().find(x => x.id === decodeURIComponent(id))
    if (!p) return ''
    inner = inner
      .replace(/(<div class="isc-title">)[^<]*(<\/div>)/, (_, a, b) => a + escHtml(p.title) + b)
      .replace(/(<div class="isc-price">)[^<]*(<\/div>)/, (_, a, b) => a + fmtNaira(p.price) + b)
    const first = p.images?.[0]
    if (first) inner = inner.replace(/<img src="" alt=""/, `<img src="${escAttr(imgUrl(first, 320))}" alt="${escAttr(p.title)}" width="72" height="90"`)
    return `<a class="inline-shop-card" href="/product?id=${id}">${inner}</a>\n`
  })
  // Hand-written links in the HTML (homepage panels, guides) use /product?id=;
  // serve them as the clean address so visitors and crawlers skip the redirect.
  html = html.replace(/href="\/product\?id=([^"&]+)"/g, (m, id) => {
    const p = loadData().find(x => x.id === decodeURIComponent(id))
    return p ? `href="${productPath(p)}"` : m
  })
  html = html.replace(/(<([a-z][a-z0-9]*)\b[^>]*\sdata-site="([a-z-]+)"[^>]*>)[^<]*(<\/\2>)/g,
    (m, open, _tag, key, close) => key in t ? open + escHtml(t[key]) + close : m)
  html = html.replace(/<picture data-slot="([a-z0-9-]+)"[^>]*>[\s\S]*?<\/picture>|<img data-slot="([a-z0-9-]+)"[^>]*>/g, (m, pk, ik) => {
    const key = pk || ik, o = s.images[key]
    if (!o) return m
    const img = pk ? (m.match(/<img\b[^>]*>/) || [''])[0] : m
    if (!img) return m
    const set = imgSrcset(o.url)
    let tag = img.replace(/\s(src|srcset|sizes)="[^"]*"/g, '')
    if (o.alt) tag = tag.replace(/\salt="[^"]*"/, ' alt="' + escAttr(o.alt) + '"')
    tag = tag.replace(/^<img\b/, `<img src="${escAttr(imgUrl(o.url, 800))}"` + (set ? ` srcset="${escAttr(set)}" sizes="${SITE_SLOTS[key].sizes}"` : ''))
    return pk ? `<picture data-slot="${key}">${tag}</picture>` : tag
  })
  // Homepage reviews: Google's, once loaded (see refreshGoogleReviews).
  if (_gReviews && _gReviews.reviews.length) {
    html = html.replace(/<div class="g-reviews">[\s\S]*?<\/div>/, () => '<div class="g-reviews">' + googleReviewsHtml(_gReviews) + '\n      </div>')
  }
  const pub = { delivery: s.delivery, heroVideo: s.hero.video, heroPoster: s.images['home-hero'] ? imgUrl(s.images['home-hero'].url, 1200) : '' }
  html = addFaqLd(html)
  return html.replace('</head>', `<script>window.PHERAN_SITE=${JSON.stringify(pub).replace(/</g, '\\u003c')}</script>\n</head>`)
}
const _pageTemplates = new Map()
function sendSitePage(res, file, status) {
  try {
    let tpl = _pageTemplates.get(file)
    if (!tpl) { tpl = fs.readFileSync(path.join(_MVR, file), 'utf8'); _pageTemplates.set(file, tpl) }
    res.status(status || 200)
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, must-revalidate')
    res.send(renderSitePage(tpl))
  } catch (e) {
    res.status(status || 200).sendFile(path.join(_MVR, file))
  }
}

app.get('/api/admin/site-settings', requireAdminAuth, async (req, res) => {
  await refreshSite()
  res.json({ ok: true, settings: getSite(), slots: SITE_SLOTS, defaults: SITE_DEFAULTS, storage: supabase ? 'supabase' : 'local' })
})
app.put('/api/admin/site-settings', requireAdminAuth, async (req, res) => {
  try {
    // The product order is saved from the Products section; a Site content page
    // opened before a reorder must not put the old order back.
    await refreshSite()
    const settings = siteMerge({ ...req.body, productOrder: getSite().productOrder })
    settings.updatedAt = new Date().toISOString()
    await saveSite(settings)
    res.json({ ok: true, settings })
  } catch (e) {
    reportError(e)
    res.status(500).json({ ok: false, error: 'Could not save: ' + e.message })
  }
})
// The order products show in, in the shop, on the homepage and in the admin.
// Kept with the site settings so every copy of the server picks it up.
app.put('/api/admin/product-order', requireAdminAuth, async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : null
    if (!ids) return res.status(400).json({ ok: false, error: 'missing ids' })
    await refreshSite()
    const settings = siteMerge({ ...getSite(), productOrder: ids })
    settings.updatedAt = new Date().toISOString()
    await saveSite(settings)
    indexNow(['/shop', '/'])
    res.json({ ok: true, productOrder: settings.productOrder })
  } catch (e) {
    reportError(e)
    res.status(500).json({ ok: false, error: 'Could not save the order: ' + e.message })
  }
})

// ── Clean URL page routes ─────────────────────────────────────────────────
// Registered BEFORE static so these routes take precedence over .html file serving.
// Visitors always see clean paths like /shop, not /mvp/category.html
const _MVR = path.join(__dirname, '..')
const _PAGES = {
  '/': 'homepage.html',
  '/shop': 'category.html',
  '/product': 'product.html',
  '/cart': 'cart.html',
  '/checkout': 'checkout.html',
  '/order-confirmed': 'confirmation.html',
  '/account': 'account.html',
  '/policies': 'policies.html',
  '/support': 'support.html',
  '/gallery': 'gallery.html',
  '/custom': 'custom.html',
  '/about': 'about.html',
  '/guides/what-to-wear-to-an-owambe': 'guide-owambe.html',
  '/guides/custom-aso-oke-dress-nigeria': 'guide-aso-oke.html',
  '/guides/bespoke-evening-gown-cost-lagos': 'guide-gown-pricing.html',
  '/guides/custom-dresses-ibadan': 'guide-ibadan.html',
}
// Preserves ?id=... etc. when redirecting legacy .html links to their clean path —
// dropping the query string here sent every /product.html?id=X click to a bare
// /product with no id, which always fell back to showing the first product.
function withQuery(base, req) {
  const qIdx = req.url.indexOf('?')
  return qIdx === -1 ? base : base + req.url.slice(qIdx)
}
for (const [route, file] of Object.entries(_PAGES)) {
  // /product is server-rendered per-product below instead of served as a
  // static file — skip the generic handler so that one wins.
  // /product and /shop are served by their own handlers below.
  if (route !== '/product' && route !== '/shop') app.get(route, (_req, res) => sendSitePage(res, file))
  if ('/' + file !== route) {
    // 302, not 301: a 301 gets cached by the browser near-permanently, so any
    // future bug in this redirect (like the query-string one above) would stay
    // stuck in visitors' caches even after the server-side fix ships.
    // *.html → clean path (handles relative href links from other pages)
    app.get('/' + file, (req, res) => res.redirect(302, withQuery(route, req)))
    // Legacy /mvp/filename.html → clean path
    app.get('/mvp/' + file, (req, res) => res.redirect(302, withQuery(route, req)))
  }
}

// Product page — server-renders per-product title, description, share image,
// canonical URL, and JSON-LD structured data before the HTML reaches the
// client. Without this every product shared the same generic <title>/og:image,
// so link previews (WhatsApp, Instagram — none of which execute JS) always
// showed the wrong product, and search engines saw near-duplicate pages.
// Reads straight from loadData() on every request, so a product added or
// removed via the admin panel is reflected immediately, with no redeploy.
let _productPageTemplate = null
function getProductPageTemplate() {
  if (!_productPageTemplate) _productPageTemplate = fs.readFileSync(path.join(_MVR, 'product.html'), 'utf8')
  return _productPageTemplate
}
function escAttr(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// ── Clean product addresses ──────────────────────────────────────────────
// Each product lives at /product/<name-from-its-title>, e.g.
// /product/red-beaded-off-shoulder-gown. The address is worked out from the
// current catalogue rather than stored, so renaming a product moves it; the old
// /product?id=... form (and a bare id after /product/) still redirect to it.
// Two products with the same title: the older one keeps the plain name and the
// newer one gets -2, -3, so adding a product never moves an existing one.
function slugify(str) {
  return String(str || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '')
}
let _slugsFor = null, _slugById = new Map(), _idBySlug = new Map()
function productSlugs() {
  // Newest first, not the admin's display order, so moving a product never
  // changes which of two same-named products keeps the plain address.
  const list = loadNewestFirst()
  if (_slugsFor !== list) {
    _slugById = new Map(); _idBySlug = new Map()
    // The list is newest first, so walk it backwards: oldest claims a name first.
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i]
      const base = slugify(p.title) || slugify(p.id) || 'item'
      let slug = base, n = 2
      while (_idBySlug.has(slug)) slug = base + '-' + n++
      _slugById.set(p.id, slug); _idBySlug.set(slug, p.id)
    }
    _slugsFor = list
  }
  return { list, bySlug: _idBySlug, byId: _slugById }
}
function productPath(p) {
  const slug = p && productSlugs().byId.get(p.id)
  return slug ? '/product/' + slug : '/product?id=' + encodeURIComponent(p?.id || '')
}
function withProductUrls(list) {
  return (list || []).map(p => ({ ...p, url: productPath(p) }))
}
app.get('/product', (req, res) => {
  const id = String(req.query.id || '')
  const product = id ? loadData().find(p => p.id === id) : null
  // Old-style links (shared on WhatsApp, indexed by Google) move to the clean
  // address. 301 so search engines carry the page's standing over to it.
  if (product) return res.redirect(301, productPath(product))
  sendProductPage(res, null, !!id)
})
app.get('/product/:slug', (req, res) => {
  const raw = String(req.params.slug || '')
  const { list, bySlug } = productSlugs()
  const id = bySlug.get(raw)
  if (id) return sendProductPage(res, list.find(p => p.id === id), true)
  // Not the current address: a different case, a product id, or a name from
  // before a rename that still matches an id. Redirect when it resolves.
  const lower = raw.toLowerCase()
  const byId = list.find(p => p.id === raw) || (bySlug.has(lower) && list.find(p => p.id === bySlug.get(lower)))
  if (byId) return res.redirect(301, productPath(byId))
  sendProductPage(res, null, true)
})
function sendProductPage(res, product, wanted) {
  try {
    let html = getProductPageTemplate()
    if (product) {
      const title = `${product.title} — ${fmtNaira(product.price)} — PHERAN`
      const desc = (product.description || `Shop ${product.title} from PHERAN, Nigeria's premium fashion house.`).slice(0, 160)
      const image = product.images?.[0] || 'https://pheran.ng/img-red-gown-front.jpg'
      const url = 'https://pheran.ng' + productPath(product)
      html = html
        .replace('<title>PHERAN — Product</title>', `<title>${escAttr(title)}</title>`)
        .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escAttr(desc)}">`)
        .replace('<meta property="og:title" content="PHERAN">', `<meta property="og:title" content="${escAttr(title)}">`)
        .replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${escAttr(desc)}">`)
        .replace(/<meta property="og:image" content="[^"]*">/, `<meta property="og:image" content="${escAttr(image)}">`)
        .replace(/<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${escAttr(url)}">`)
        .replace('<meta name="twitter:title" content="PHERAN">', `<meta name="twitter:title" content="${escAttr(title)}">`)
        .replace(/<meta name="twitter:description" content="[^"]*">/, `<meta name="twitter:description" content="${escAttr(desc)}">`)
        .replace(/<meta name="twitter:image" content="[^"]*">/, `<meta name="twitter:image" content="${escAttr(image)}">`)
        .replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${escAttr(url)}">`)
        .replace('<meta property="og:type" content="product">', `<meta property="og:type" content="product">\n  <meta property="product:price:amount" content="${Number(product.price) || 0}">\n  <meta property="product:price:currency" content="NGN">`)
        // The visible content too, not only the meta tags: crawlers that don't run
        // JavaScript (and Google's first pass) used to see "Product Title" and ₦0.
        .replace('<h1 id="p-title">Product Title</h1>', `<h1 id="p-title">${escHtml(product.title)}</h1>`)
        .replace('<span id="p-price">₦0</span>', `<span id="p-price">${fmtNaira(product.price)}</span>`)
        .replace('<p id="p-desc">Product description</p>', `<p id="p-desc">${escHtml(product.description || 'Product information is coming soon.')}</p>`)
        .replace('<span id="product-category" class="product-category"></span>', `<span id="product-category" class="product-category">${escHtml(product.category || '')}</span>`)
        .replace('<div class="sticky-bar-title" id="sticky-title">Product</div>', `<div class="sticky-bar-title" id="sticky-title">${escHtml(product.title)}</div>`)
        .replace('<div class="sticky-bar-price" id="sticky-price">₦0</div>', `<div class="sticky-bar-price" id="sticky-price">${fmtNaira(product.price)}</div>`)
      const first = product.images?.[0]
      if (first) {
        const ss = imgSrcset(first)
        html = html.replace('<img id="main-photo" class="main-photo" src="" alt="Product image">',
          `<img id="main-photo" class="main-photo" src="${escAttr(imgUrl(first, 800))}"` +
          (ss ? ` srcset="${escAttr(ss)}" sizes="(min-width: 1024px) 45vw, 100vw"` : '') +
          ` data-full="${escAttr(first)}" alt="${escAttr(product.title)}" width="800" height="1067" fetchpriority="high">`)
      }
      const productLd = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: product.title,
        image: product.images || [],
        description: product.description || '',
        sku: product.id,
        brand: { '@type': 'Brand', name: 'PHERAN' },
        offers: {
          '@type': 'Offer',
          url,
          priceCurrency: 'NGN',
          price: product.price,
          availability: product.availability === 'Out of Stock' ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
          // Standard delivery within Nigeria, from the admin's Site content prices.
          shippingDetails: {
            '@type': 'OfferShippingDetails',
            shippingRate: { '@type': 'MonetaryAmount', value: deliveryFeeFor('standard', product.price), currency: 'NGN' },
            shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'NG' },
            deliveryTime: {
              '@type': 'ShippingDeliveryTime',
              handlingTime: { '@type': 'QuantitativeValue', minValue: 0, maxValue: 2, unitCode: 'DAY' },
              transitTime: { '@type': 'QuantitativeValue', minValue: 3, maxValue: 5, unitCode: 'DAY' },
            },
          },
          // As in /policies: ready-to-wear returns within 24 hours of delivery, sent back by courier.
          hasMerchantReturnPolicy: {
            '@type': 'MerchantReturnPolicy',
            applicableCountry: 'NG',
            returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
            merchantReturnDays: 1,
            returnMethod: 'https://schema.org/ReturnByMail',
            merchantReturnLink: 'https://pheran.ng/policies',
          },
        },
      }
      // No aggregateRating: the catalogue rating/count fields are placeholders, not
      // reviews from customers. Add it back only from a real, stored review system.
      const breadcrumbLd = {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://pheran.ng/' },
          { '@type': 'ListItem', position: 2, name: 'Shop', item: 'https://pheran.ng/shop' },
          { '@type': 'ListItem', position: 3, name: product.title, item: url },
        ],
      }
      // The page script reads the product id from here: the clean address has no ?id=.
      html = html.replace('<body class="product-page">', `<body class="product-page" data-product-id="${escAttr(product.id)}">`)
      html = html.replace('</head>', `<script type="application/ld+json">${JSON.stringify(productLd)}</script>\n<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>\n</head>`)
    } else if (wanted) {
      // A specific product was requested but doesn't exist (deleted, bad link) —
      // 404 instead of silently serving generic content as if it were fine.
      res.status(404)
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, must-revalidate')
    res.send(renderSitePage(html))
  } catch (e) {
    res.sendFile(path.join(_MVR, 'product.html'))
  }
}

// ─── Responsive product images ────────────────────────────────────────────────
// Product photos are stored full size in Supabase Storage, and the Free plan has
// no image transformations. /img fetches one, resizes it with sharp and returns
// AVIF or WebP at the width the page asks for, so phones download ~40 KB instead
// of ~300 KB. Only public Supabase Storage URLs and a fixed set of widths are
// accepted, so it can't be used to fetch other hosts or to burn CPU on odd sizes.
const IMG_WIDTHS = [320, 480, 640, 800, 1200]
const IMG_SRC_RE = new RegExp('^https:\\/\\/' + OWN_SUPABASE_HOST_RE + '\\/storage\\/v1\\/object\\/public\\/[A-Za-z0-9._~%\\/-]+$')
const IMG_CACHE_MAX = 64 * 1024 * 1024
const _imgCache = new Map()      // key -> { buf, type }; Map order doubles as LRU order
const _imgInflight = new Map()   // key -> Promise, so concurrent requests share one resize
let _imgCacheBytes = 0
let _sharpLib = null
function imgUrl(u, w) {
  return u && IMG_SRC_RE.test(u) ? '/img?w=' + w + '&u=' + encodeURIComponent(u) : (u || '')
}
function imgSrcset(u) {
  return u && IMG_SRC_RE.test(u) ? IMG_WIDTHS.map(w => imgUrl(u, w) + ' ' + w + 'w').join(', ') : ''
}
function _imgCachePut(key, val) {
  _imgCache.set(key, val); _imgCacheBytes += val.buf.length
  while (_imgCacheBytes > IMG_CACHE_MAX && _imgCache.size) {
    const [k, v] = _imgCache.entries().next().value
    _imgCache.delete(k); _imgCacheBytes -= v.buf.length
  }
}
async function _imgRender(src, w, fmt) {
  if (!_sharpLib) _sharpLib = require('sharp')
  const r = await fetch(src, { redirect: 'error', signal: AbortSignal.timeout(10000) })
  if (!r.ok) throw Object.assign(new Error('upstream ' + r.status), { status: r.status === 404 ? 404 : 502 })
  if (Number(r.headers.get('content-length') || 0) > 20 * 1024 * 1024) throw Object.assign(new Error('too large'), { status: 413 })
  const input = Buffer.from(await r.arrayBuffer())
  const pipe = _sharpLib(input, { limitInputPixels: 50e6 }).rotate().resize({ width: w, withoutEnlargement: true })
  const buf = fmt === 'avif' ? await pipe.avif({ quality: 52, effort: 2 }).toBuffer()
    : fmt === 'webp' ? await pipe.webp({ quality: 74 }).toBuffer()
    : await pipe.jpeg({ quality: 78, mozjpeg: true }).toBuffer()
  return { buf, type: 'image/' + fmt }
}
// After start-up, resize each product's main photo in the background so the
// first shoppers after a deploy don't wait for it. One image at a time, AVIF
// only (what current browsers ask for). On by default when Supabase is
// configured; IMG_PREWARM=0 turns it off, IMG_PREWARM=1 forces it on.
async function prewarmImages(products) {
  const on = process.env.IMG_PREWARM === '1' || (process.env.IMG_PREWARM !== '0' && !!process.env.SUPABASE_URL)
  if (!on) return
  const started = Date.now()
  let done = 0
  for (const p of products || []) {
    const src = p.images?.[0]
    if (!src || !IMG_SRC_RE.test(src)) continue
    for (const w of [480, 640, 800, 1200]) {
      const key = 'avif|' + w + '|' + src
      if (_imgCache.has(key) || _imgInflight.has(key)) continue
      try { _imgCachePut(key, await _imgRender(src, w, 'avif')); done++ } catch (e) { /* the route will retry on demand */ }
    }
  }
  console.log(`[img] prewarmed ${done} images in ${((Date.now() - started) / 1000).toFixed(1)}s`)
}

app.get('/img', async (req, res) => {
  const src = String(req.query.u || '')
  const w = Number(req.query.w)
  if (!IMG_SRC_RE.test(src) || src.includes('..') || !IMG_WIDTHS.includes(w)) return res.status(400).send('Bad image request')
  const accept = String(req.headers.accept || '')
  const fmt = accept.includes('image/avif') ? 'avif' : accept.includes('image/webp') ? 'webp' : 'jpeg'
  const key = fmt + '|' + w + '|' + src
  res.setHeader('Vary', 'Accept')
  try {
    let hit = _imgCache.get(key)
    if (hit) { _imgCache.delete(key); _imgCache.set(key, hit) }
    else {
      if (!_imgInflight.has(key)) {
        _imgInflight.set(key, _imgRender(src, w, fmt)
          .then(val => { _imgCachePut(key, val); return val })
          .finally(() => _imgInflight.delete(key)))
      }
      hit = await _imgInflight.get(key)
    }
    res.setHeader('Content-Type', hit.type)
    // Storage object names are unique per upload, so a long cache is safe.
    res.setHeader('Cache-Control', 'public, max-age=2592000, stale-while-revalidate=86400')
    res.send(hit.buf)
  } catch (e) {
    res.status(e.status || 502).send('Image unavailable')
  }
})

// Shop page — served with hints so the browser starts the product data and the
// first two photos while the HTML is still arriving. Without them the browser
// waited for script.js, then /api/products?perPage=200, then page 1, and only
// then the photos: about 3 s on a phone connection.
// The URLs here must match what script.js requests byte for byte, or the
// browser can't reuse the early responses (loadData() and buildParams()).
// Only the default first view is predicted (no filters, or just ?category=);
// anything else is served unchanged.
const SHOP_CARD_SIZES = '(min-width: 1280px) 22vw, (min-width: 1024px) 28vw, (min-width: 640px) 33vw, 50vw'
let _shopTemplate = null
app.get('/shop', (req, res) => {
  try {
    if (!_shopTemplate) _shopTemplate = fs.readFileSync(path.join(_MVR, 'category.html'), 'utf8')
    let html = _shopTemplate
    const keys = Object.keys(req.query || {})
    const category = typeof req.query.category === 'string' ? req.query.category : ''
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : ''
    if (keys.every(k => k === 'category' || k === 'q')) {
      const params = {}
      if (category) params.category = category
      // same order script.js builds its query in, so the preload below is reused
      params.page = 1; params.perPage = 24; params.sort = 'popular'
      if (q) params.q = q
      const qs = new URLSearchParams(params).toString()
      const firstPage = sortList(applyFilters(loadData(), params), 'popular').slice(0, 2)
      const hints = [
        '<link rel="preload" as="fetch" crossorigin href="/api/products?perPage=200">',
        `<link rel="preload" as="fetch" crossorigin href="/api/products?${escAttr(qs)}">`,
        ...firstPage.map(p => p.images?.[0]).filter(u => u && imgSrcset(u)).map(u =>
          `<link rel="preload" as="image" imagesrcset="${escAttr(imgSrcset(u))}" imagesizes="${SHOP_CARD_SIZES}" fetchpriority="high">`),
      ]
      html = html.replace('<link rel="stylesheet" href="/css/tokens.css', hints.join('\n  ') + '\n  <link rel="stylesheet" href="/css/tokens.css')
      // The first page of products as real cards and links, so crawlers that
      // don't run JavaScript see the catalogue. script.js re-renders the grid
      // (with Quick Add and wishlist) as soon as it loads.
      const cards = sortList(applyFilters(loadData(), params), 'popular').slice(0, 24).map((p, i) => {
        const u = p.images?.[0], ss = u && imgSrcset(u)
        const img = u ? `<img class="card-img-base" src="${escAttr(imgUrl(u, 640))}"${ss ? ` srcset="${escAttr(ss)}" sizes="${SHOP_CARD_SIZES}"` : ''} alt="${escAttr(p.title)}" loading="${i < 4 ? 'eager' : 'lazy'}"${i < 2 ? ' fetchpriority="high"' : ''} width="800" height="1000">` : ''
        const href = productPath(p)
        return `<article class="product-card"><a class="card-media" style="display:block" href="${escAttr(href)}" tabindex="-1" aria-hidden="true">${img}</a>` +
          (p.category ? `<div class="card-eyebrow">${escHtml(p.category)}</div>` : '') +
          `<h3><a href="${escAttr(href)}">${escHtml(p.title)}</a></h3><div class="card-meta"><div class="price">${fmtNaira(p.price)}</div></div></article>`
      }).join('')
      html = html.replace('<div id="product-grid" class="product-grid"></div>', `<div id="product-grid" class="product-grid">${cards}</div>`)
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, must-revalidate')
    res.send(renderSitePage(html))
  } catch (e) {
    res.sendFile(path.join(_MVR, 'category.html'))
  }
})

// Sitemap generated from the live catalog — a static sitemap.xml went stale
// the moment a product was added or removed. Registered before the static
// file middlewares so it takes precedence over the checked-in fallback file.
const _STATIC_ROUTES = [
  { path: '/',       freq: 'weekly',  priority: '1.0' },
  { path: '/shop',   freq: 'weekly',  priority: '0.9' },
  { path: '/gallery',freq: 'monthly', priority: '0.7' },
  { path: '/custom', freq: 'monthly', priority: '0.7' },
  { path: '/about',  freq: 'monthly', priority: '0.6' },
  { path: '/support',freq: 'monthly', priority: '0.5' },
  { path: '/policies',freq: 'monthly', priority: '0.4' },
  { path: '/guides/what-to-wear-to-an-owambe',          freq: 'monthly', priority: '0.6' },
  { path: '/guides/custom-aso-oke-dress-nigeria',        freq: 'monthly', priority: '0.6' },
  { path: '/guides/bespoke-evening-gown-cost-lagos',     freq: 'monthly', priority: '0.6' },
  { path: '/guides/custom-dresses-ibadan',               freq: 'monthly', priority: '0.6' },
]
// ── IndexNow ─────────────────────────────────────────────────────────────
// Tells Bing (and the other IndexNow search engines) straight away when a
// product page is added, changed or removed, instead of waiting for a crawl.
// The key is public by design: search engines check it against the file
// served below. Runs only on the live site (Railway's production environment),
// or when INDEXNOW=on; INDEXNOW_ENDPOINT lets the tests catch the calls.
const INDEXNOW_KEY = /^[A-Za-z0-9-]{8,128}$/.test(process.env.INDEXNOW_KEY || '') ? process.env.INDEXNOW_KEY : 'f0a0b06d238e25a174bcc557cdb1e0ce'
const INDEXNOW_ON = process.env.INDEXNOW === 'on' || (process.env.INDEXNOW !== 'off' && process.env.RAILWAY_ENVIRONMENT_NAME === 'production')
const INDEXNOW_ENDPOINT = process.env.INDEXNOW_ENDPOINT || 'https://api.indexnow.org/indexnow'
const INDEXNOW_WAIT = Math.max(0, Number(process.env.INDEXNOW_WAIT_MS) || 10000)
app.get('/' + INDEXNOW_KEY + '.txt', (_req, res) => {
  res.type('text/plain').send(INDEXNOW_KEY)
})
let _indexNowQueue = new Set(), _indexNowTimer = null
// Collects the paths changed by a save, then sends them together a few seconds
// later, so a burst of edits is one request.
function indexNow(paths) {
  if (!INDEXNOW_ON) return
  for (const p of paths) if (p) _indexNowQueue.add('https://pheran.ng' + p)
  if (_indexNowTimer || !_indexNowQueue.size) return
  _indexNowTimer = setTimeout(async () => {
    const urlList = [..._indexNowQueue].slice(0, 10000)
    _indexNowQueue = new Set(); _indexNowTimer = null
    try {
      const r = await fetch(INDEXNOW_ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ host: 'pheran.ng', key: INDEXNOW_KEY, keyLocation: 'https://pheran.ng/' + INDEXNOW_KEY + '.txt', urlList }),
        signal: AbortSignal.timeout(15000),
      })
      if (r.status >= 300) console.warn('[indexnow] ' + r.status + ' for ' + urlList.length + ' URLs')
      else console.log('[indexnow] sent ' + urlList.length + ' URLs')
    } catch (e) { console.warn('[indexnow] failed:', e.message) }
  }, INDEXNOW_WAIT)
  _indexNowTimer.unref?.()
}

app.get('/sitemap.xml', (_req, res) => {
  try {
    const products = loadData()
    const urls = [
      ..._STATIC_ROUTES.map(r => ({ loc: `https://pheran.ng${r.path}`, freq: r.freq, priority: r.priority })),
      ...products.map(p => ({ loc: 'https://pheran.ng' + productPath(p), freq: 'weekly', priority: '0.8',
        lastmod: (() => { const t = p.updated_at ? Date.parse(p.updated_at) : productTime(p); return t > 0 ? new Date(t).toISOString().slice(0, 10) : null })() })),
    ]
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      urls.map(u => `  <url>\n    <loc>${escHtml(u.loc)}</loc>${u.lastmod ? `\n    <lastmod>${u.lastmod}</lastmod>` : ''}\n    <changefreq>${u.freq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`).join('\n') +
      `\n</urlset>\n`
    res.setHeader('Content-Type', 'application/xml; charset=utf-8')
    res.send(body)
  } catch (e) {
    res.status(500).send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>')
  }
})

// Email verification page — deliberately NOT a redirect straight to Supabase's
// GET /auth/v1/verify. That endpoint is stateful and single-use on a bare GET,
// which email security scanners (Outlook Safe Links, corporate gateways, etc.)
// routinely pre-fetch before the real user ever opens the email — silently
// burning the one-time token, so the genuine click then fails with a
// confusing "requires a token" error. It also put the raw Supabase project
// domain in the visitor's address bar.
// This page instead renders normally (harmless if a scanner fetches it — that
// alone consumes nothing) and its own JS does the actual verification via a
// POST to /api/auth/verify below, which calls Supabase server-to-server and
// sets the session cookie directly. The browser never leaves pheran.ng, and
// nothing is consumed until a real browser actually executes the script.
const _VALID_VERIFY_TYPES = new Set(['signup','recovery','magiclink','invite','email_change','reauthentication'])
app.get('/verify', (req, res) => {
  const { token_hash, type } = req.query
  if (!token_hash || !type || !_VALID_VERIFY_TYPES.has(type)) {
    return res.status(400).send('Invalid or expired verification link.')
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<script src="https://js.sentry-cdn.com/6de81974c2a513ec04b868a2f6fda26d.min.js" crossorigin="anonymous"></script>
<script src="/kill-sw.js?v=20260801"></script>
<title>PHERAN — Confirming…</title>
<style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:'DM Sans',Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#140F1A;color:#F4EFE6}
.box{text-align:center;padding:40px 24px;max-width:380px}.logo{font-family:'Cormorant Garamond',Georgia,serif;font-size:2.2rem;font-weight:400;letter-spacing:6px;color:#C9A86A}
.sub{font-size:.9rem;color:rgba(244,239,230,.72);margin-top:12px;letter-spacing:.02em;line-height:1.6}.dot{display:inline-block;animation:blink 1.2s infinite}.dot:nth-child(2){animation-delay:.2s}.dot:nth-child(3){animation-delay:.4s}
@keyframes blink{0%,80%,100%{opacity:0}40%{opacity:1}}
.retry{display:none;margin-top:20px;padding:12px 24px;background:#C9A86A;color:#140F1A;border:none;border-radius:2px;letter-spacing:.16em;text-transform:uppercase;font-size:.9rem;font-weight:600;cursor:pointer;text-decoration:none}
</style></head>
<body><div class="box"><div class="logo">PHERAN</div><div class="sub" id="msg">Confirming your email<span class="dot">.</span><span class="dot">.</span><span class="dot">.</span></div><a class="retry" id="retry" href="/account">Go to my account →</a></div>
<script>
(async()=>{
  const p = new URLSearchParams(location.search)
  const token_hash = p.get('token_hash'), type = p.get('type')
  const msg = document.getElementById('msg'), retry = document.getElementById('retry')
  if(!token_hash || !type){ msg.textContent = 'This link is invalid or incomplete.'; return }
  try{
    const r = await fetch('/api/auth/verify', {
      method:'POST', credentials:'include', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ token_hash, type })
    })
    const d = await r.json()
    if(d.ok){
      location.replace('/account' + ((type==='signup'||type==='email_change') ? '?confirmed=1' : type==='recovery' ? '?reset=1' : ''))
    } else {
      msg.textContent = 'This link has expired or was already used. If you already have an account, just sign in — otherwise request a new link.'
      retry.style.display = 'inline-block'
      retry.textContent = 'Go to sign in →'
    }
  }catch(e){
    msg.textContent = 'Something went wrong confirming this link.'
    retry.style.display = 'inline-block'
  }
})()
</script></body></html>`)
})

// Auth callback — exchanges the access_token hash for a session cookie, then redirects cleanly to /account.
// The access_token never appears in the /account URL.
app.get('/auth/callback', (_req, res) => {
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<script src="https://js.sentry-cdn.com/6de81974c2a513ec04b868a2f6fda26d.min.js" crossorigin="anonymous"></script>
<script src="/kill-sw.js?v=20260801"></script>
<title>PHERAN — Signing in…</title>
<style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:'DM Sans',Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#140F1A;color:#F4EFE6}
.box{text-align:center;padding:40px 24px}.logo{font-family:'Cormorant Garamond',Georgia,serif;font-size:2.2rem;font-weight:400;letter-spacing:6px;color:#C9A86A}
.sub{font-size:.9rem;color:rgba(244,239,230,.72);margin-top:12px;letter-spacing:.02em}.dot{display:inline-block;animation:blink 1.2s infinite}.dot:nth-child(2){animation-delay:.2s}.dot:nth-child(3){animation-delay:.4s}
@keyframes blink{0%,80%,100%{opacity:0}40%{opacity:1}}</style></head>
<body><div class="box"><div class="logo">PHERAN</div><div class="sub" id="msg">Confirming your email<span class="dot">.</span><span class="dot">.</span><span class="dot">.</span></div></div>
<script>
(async()=>{
  const hp=new URLSearchParams(location.hash.slice(1))
  const at=hp.get('access_token'),rt=hp.get('refresh_token'),type=hp.get('type')
  if(!at||!rt){location.replace('/account');return}
  try{
    const r=await fetch('/api/auth/exchange',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({access_token:at,refresh_token:rt})})
    const d=await r.json()
    location.replace('/account'+(d.ok&&(type==='signup'||type==='email_change')?'?confirmed=1':d.ok&&type==='recovery'?'?reset=1':''))
  }catch(e){location.replace('/account')}
})()
</script></body></html>`)
})

// Public: bank transfer details for checkout (configured in .env)
app.get('/api/bank-details', (_req, res) => {
  res.json({
    ok: true,
    bank:    process.env.PHERAN_BANK_NAME    || 'Zenith Bank',
    account: process.env.PHERAN_ACCOUNT_NUMBER || '1234567890',
    name:    process.env.PHERAN_ACCOUNT_NAME   || 'PHERAN FASHION LIMITED',
  })
})

// Rate limit for order/cart mutations — 60 requests per IP per 15 minutes
const _mutationRateMap = new Map()
async function mutationRateLimit(req, res, next) {
  const count = await windowedCount(_mutationRateMap, 'rl:mutation', clientIp(req), 900000)
  if (count > 60) return res.status(429).set('Retry-After', '900').json({ ok: false, error: 'Too many requests — try again in 15 minutes' })
  next()
}

// Auto-evict stale product cache entries every 10 minutes
setInterval(() => {
  const now = Date.now()
  for (const [k, v] of PRODUCT_CACHE.entries()) {
    if (now - v.ts > CACHE_TTL * 2) PRODUCT_CACHE.delete(k)
  }
}, 600000).unref()

// Admin — protected by ADMIN_EMAIL + ADMIN_PIN env vars.
// Registered BEFORE the generic static middlewares below so unauthenticated requests
// for /admin/*.html can never be served directly by express.static — they must pass
// through the auth-check middleware first.
//
// IMPORTANT: this repo is public on GitHub. A hardcoded fallback PIN here would be
// visible to anyone and usable as a live backdoor if ADMIN_PIN is ever unset in
// Railway. So instead of a fixed fallback, an unset ADMIN_PIN gets a random one
// generated fresh at boot (logged once below) — it still lets the server start,
// but there is no fixed value anywhere in source that grants access.
if (!process.env.ADMIN_PIN) {
  console.warn('[admin] WARNING: ADMIN_PIN not set — generated a temporary random PIN for this run (see below). Set ADMIN_PIN in the environment for a persistent login.')
}
const ADMIN_PIN = process.env.ADMIN_PIN || String(crypto.randomInt(10000000, 100000000))
if (!process.env.ADMIN_PIN) console.warn(`[admin] Temporary PIN for this run: ${ADMIN_PIN}`)
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@pheran.ng').trim().toLowerCase()
if (!process.env.ADMIN_EMAIL) console.warn('[admin] ADMIN_EMAIL not set — using default admin@pheran.ng. Set ADMIN_EMAIL in the environment to use your own address.')
// Token incorporates both credentials so changing either one (e.g. rotating the
// PIN, or updating the admin email in Railway) invalidates existing sessions.
const ADMIN_TOKEN = crypto.createHash('sha256').update(ADMIN_PIN + ADMIN_EMAIL + 'pheran-admin-2026').digest('hex')

// Admin sessions. The cookie used to be ADMIN_TOKEN itself: the same value for
// every login, valid until the PIN changed, so a copied cookie never expired and
// "Log out" only deleted the browser's copy. Now each login gets its own token,
// "v1.<random id>.<expiry ms>.<signature>", checked on every request:
// - the expiry is inside the signed part, so the server enforces it (8 hours);
// - logout revokes that id (Redis, shared by both replicas, plus a local Map);
// - the signing key comes from the PIN, email and JWT_SECRET, so changing the
//   PIN in Railway signs every session out everywhere.
// Stateless apart from revocation, so a Redis outage never locks the admin out.
const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000
const ADMIN_SESSION_KEY = crypto.createHash('sha256').update(ADMIN_TOKEN + ':' + (process.env.JWT_SECRET || '') + ':admin-session-v1').digest()
const _adminRevoked = new Map() // id -> expiry ms
function adminSign(body) { return crypto.createHmac('sha256', ADMIN_SESSION_KEY).update(body).digest('base64url') }
function newAdminSession() {
  const body = `v1.${crypto.randomBytes(24).toString('base64url')}.${Date.now() + ADMIN_SESSION_MS}`
  return `${body}.${adminSign(body)}`
}
// Signature and expiry only (sync). Returns { id, exp } or null.
function parseAdminSession(token) {
  if (typeof token !== 'string' || token.length > 200) return null
  const parts = token.split('.')
  if (parts.length !== 4 || parts[0] !== 'v1') return null
  const body = parts.slice(0, 3).join('.')
  if (!timingSafeEqual(parts[3], adminSign(body))) return null
  const exp = Number(parts[2])
  if (!Number.isFinite(exp) || exp <= Date.now()) return null
  return { id: parts[1], exp }
}
async function adminSessionRevoked(id) {
  const local = _adminRevoked.get(id)
  if (local && local > Date.now()) return true
  if (redis) { try { return (await redis.exists(`adm:rev:${id}`)) === 1 } catch (e) { /* fall back to local */ } }
  return false
}
async function revokeAdminSession(token) {
  const s = parseAdminSession(token)
  if (!s) return
  _adminRevoked.set(s.id, s.exp)
  for (const [k, exp] of _adminRevoked) if (exp <= Date.now()) _adminRevoked.delete(k)
  if (redis) { try { await redis.set(`adm:rev:${s.id}`, '1', 'PX', Math.max(1000, s.exp - Date.now())) } catch (e) { console.warn('[admin] revoke not shared:', e.message) } }
}
// Sync check for places that can't wait (traffic counting): ignores revocation.
function hasAdminCookie(req) { return !!parseAdminSession(req.cookies?.admin_auth) }
async function validAdminSession(req) {
  const s = parseAdminSession(req.cookies?.admin_auth)
  return !!s && !(await adminSessionRevoked(s.id))
}

function setAdminCookie(req, res) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.secure
  // Strict: the admin never needs to arrive already signed in from another site.
  res.cookie('admin_auth', newAdminSession(), { httpOnly: true, sameSite: 'strict', path: '/', maxAge: ADMIN_SESSION_MS, secure })
}

// ── Admin brute-force lockout ────────────────────────────────────────────────
// Mounting a limiter on a path only protects that path. requireAdminAuth also
// accepts an Authorization: Basic header, and it guards ~10 routes (/api/upload,
// /api/products/admin, /api/cache-metrics, /api/session-events, /api/cooccurrence,
// /api/admin/orders, /api/admin/orders/export, /api/custom-config, ...) — none of
// which were behind authRateLimit. So the PIN could be guessed at full speed
// against, say, GET /api/cache-metrics while /api/admin/login sat politely
// rate-limited. The check therefore has to live in the guard, not on a route.
//
// Counts FAILURES only. An admin working normally holds a valid cookie and never
// touches this path, so the panel's own burst of API calls can't lock its user
// out — but a stranger guessing PINs gets 10 tries per 15 minutes.
const _adminFailMap = new Map()
const ADMIN_FAIL_WINDOW = 15 * 60 * 1000
const ADMIN_FAIL_MAX = 10

// Atomically bumps this IP's failure counter and checks it in one step —
// called before credentials are even evaluated. A separate "check if locked,
// then later record a failure" pair would race under a concurrent burst:
// verified against a real Redis instance, 11 simultaneous wrong-PIN requests
// all read the counter as 0 before any of their own increments landed, so
// none of them individually saw a 429 even though the count ended up past
// the threshold — a burst attacker could ride that window for far more than
// ADMIN_FAIL_MAX guesses. Folding the check and increment into one atomic
// windowedCount() call closes it. A correct PIN clears the counter right after.
async function adminFailCountAndCheck(req) {
  const count = await windowedCount(_adminFailMap, 'rl:adminfail', clientIp(req), ADMIN_FAIL_WINDOW)
  if (count === ADMIN_FAIL_MAX + 1) audit(req, 'lockout', null, { minutes: ADMIN_FAIL_WINDOW / 60000 }) // once per lockout
  return count > ADMIN_FAIL_MAX
}
async function adminClearFailures(req) {
  await windowedClear(_adminFailMap, 'rl:adminfail', clientIp(req))
}
function adminLockoutResponse(res) {
  return res.status(429).set('Retry-After', '900')
    .json({ ok: false, error: 'Too many failed attempts — try again in 15 minutes' })
}

// requireAdminAuth — timing-safe comparison to prevent timing oracle attacks
async function requireAdminAuth(req, res, next) {
  // Valid session cookie wins before the lockout check, so a legitimate admin is
  // never collateral damage from someone else brute-forcing the same IP.
  if (await validAdminSession(req)) return next()
  // Counts this request as an attempt up front, before credentials are even
  // looked at — see adminFailCountAndCheck for why it can't be a separate
  // check-then-record-later pair. A correct PIN clears it again just below.
  if (await adminFailCountAndCheck(req)) return adminLockoutResponse(res)
  const [, b64] = (req.headers['authorization'] || '').split(' ')
  if (b64) {
    const decoded = Buffer.from(b64, 'base64').toString()
    const colonIdx = decoded.indexOf(':')
    const user = (colonIdx >= 0 ? decoded.slice(0, colonIdx) : '').trim().toLowerCase()
    const pass = colonIdx >= 0 ? decoded.slice(colonIdx + 1) : ''
    if (user === ADMIN_EMAIL && pass && timingSafeEqual(pass, ADMIN_PIN)) {
      await adminClearFailures(req)
      setAdminCookie(req, res)
      return next()
    }
  }
  res.status(401).json({ ok: false, error: 'Unauthorized — admin access only' })
}

// Admin login page — served before the auth guard so unauthenticated users can reach it
app.get('/admin/login', (_req, res) => res.sendFile(path.join(__dirname, '..', 'admin', 'login.html')))

// Admin login API — validates email + PIN together, issues httpOnly session cookie.
// Both must match — neither alone is enough — so a leaked PIN alone can't get in.
app.post('/api/admin/login', async (req, res) => {
  // Shares _adminFailMap with requireAdminAuth so the two credential entry points
  // draw down one budget — otherwise an attacker simply alternates between them.
  // Counts this request as an attempt up front — see adminFailCountAndCheck.
  if (await adminFailCountAndCheck(req)) return adminLockoutResponse(res)
  const email = String(req.body?.email || '').trim().toLowerCase()
  const pin = String(req.body?.pin || '')
  if (!email || !pin || email !== ADMIN_EMAIL || !timingSafeEqual(pin, ADMIN_PIN)) {
    audit(req, 'login_fail', null, { email: email.slice(0, 80) })
    return res.status(401).json({ ok: false, error: 'Incorrect email or PIN' })
  }
  await adminClearFailures(req)
  setAdminCookie(req, res)
  audit(req, 'login', null)
  res.json({ ok: true })
})

// Admin logout — clears session cookie and redirects to login
app.post('/api/admin/logout', async (req, res) => {
  await revokeAdminSession(req.cookies?.admin_auth)
  res.clearCookie('admin_auth', { path: '/' })
  res.json({ ok: true })
})

app.use('/admin', async (req, res, next) => {
  // Login page is public — skip auth check
  if (req.path === '/login' || req.path === '/login.html') return next()
  // Valid session cookie → allow through
  if (await validAdminSession(req)) return next()
  // HTML page request → redirect to login (no browser Basic Auth dialog)
  if (req.headers.accept?.includes('text/html')) return res.redirect(302, '/admin/login')
  // API / asset request → 401
  res.status(401).json({ ok: false, error: 'Unauthorized — admin access only' })
})
app.use('/admin', staticHtml(path.join(__dirname, '..', 'admin')))
app.use('/admin', express.static(path.join(__dirname, '..', 'admin')))

// serve static assets with caching headers
// HTML: no-cache so updates deploy immediately; CSS/JS/images: 1 day cache with revalidation
const _staticOpts = { etag: true, lastModified: true }
// (cache options are set per-extension in setHeaders below)
app.use(staticHtml(path.join(__dirname, '..')))
app.use(express.static(path.join(__dirname, '..'), {
  ..._staticOpts,
  setHeaders(res, filePath) {
    const ext = path.extname(filePath).toLowerCase()
    if (['.css', '.js', '.woff2', '.woff', '.ttf', '.ico', '.svg'].includes(ext)) {
      res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=3600')
    } else if (['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif'].includes(ext)) {
      res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400')
    } else if (['.mp4', '.webm'].includes(ext)) {
      res.setHeader('Cache-Control', 'public, max-age=2592000')
    } else {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate')
    }
  }
}))
app.use(staticHtml(path.join(__dirname, '../..')))
app.use(express.static(path.join(__dirname, '../..'), _staticOpts))

// Ensure uploads directory exists and serve it
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads')
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true })
app.use('/uploads', express.static(UPLOADS_DIR))

// Allowed MIME types for uploads — images and videos only
const UPLOAD_MIME = {
  'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png',
  'image/webp': '.webp', 'image/gif': '.gif',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov',
}

// Identifies a video by its first bytes. MP4 and MOV are ISO base-media files:
// bytes 4–8 name the first box ("ftyp" normally; older QuickTime files can start
// with moov/mdat/wide/free/skip). WebM/Matroska starts with the EBML id 1A45DFA3.
function videoKind(buf) {
  if (!buf || buf.length < 12) return null
  if (buf.readUInt32BE(0) === 0x1A45DFA3) return { type: 'video/webm', ext: '.webm' }
  const box = buf.subarray(4, 8).toString('latin1')
  if (box === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('latin1')
    return brand === 'qt  ' ? { type: 'video/quicktime', ext: '.mov' } : { type: 'video/mp4', ext: '.mp4' }
  }
  if (['moov', 'mdat', 'wide', 'free', 'skip'].includes(box)) return { type: 'video/quicktime', ext: '.mov' }
  return null
}

// File upload — admin only, images + videos → Supabase Storage, local disk fallback
try {
  const multer = require('multer')
  const sharp = require('sharp')
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 80 * 1024 * 1024 }, // 80 MB covers product videos
    fileFilter: (_req, file, cb) => cb(null, !!UPLOAD_MIME[file.mimetype])
  })
  app.post('/api/upload', requireAdminAuth, upload.any(), async (req, res) => {
    if (!req.files || !req.files.length) return res.status(400).json({ ok: false, error: 'No files received' })
    // Express 4 doesn't route a rejected async-handler promise to the error
    // middleware — an uncaught throw here (e.g. a disk write failing) would
    // otherwise leave the request hanging with no response ever sent.
    try {
      // The browser declares each file's type, and multer's fileFilter trusts
      // that. Check the bytes too: an image must decode with sharp (below) and a
      // video must start with an MP4/MOV or WebM signature. Anything else is
      // refused rather than stored under a type it isn't.
      const rejected = req.files.filter(f => f.mimetype.startsWith('video/') && !videoKind(f.buffer)).map(f => f.originalname)
      if (rejected.length) return res.status(400).json({ ok: false, error: `Not a valid video file: ${rejected.join(', ').slice(0, 200)}` })
      const results = []
      for (const file of req.files) {
        const isVideo = file.mimetype.startsWith('video/')
        let buffer = file.buffer
        let mimetype = file.mimetype
        let ext = UPLOAD_MIME[file.mimetype] || (isVideo ? '.mp4' : '.jpg')
        if (isVideo) { const k = videoKind(buffer); mimetype = k.type; ext = k.ext } // stored as what it really is
        // Images always get re-encoded to a size-capped JPEG, regardless of the
        // format uploaded in. Uncompressed PNG screenshots/exports from a phone
        // or image editor were landing at 1.5-2MB each versus ~70KB for an
        // equivalent JPEG — the single biggest thing slowing image load time
        // across the site, since this is what ends up in every product card.
        if (!isVideo) {
          try {
            buffer = await sharp(file.buffer)
              .rotate() // apply EXIF orientation before stripping metadata
              .resize({ width: 1400, withoutEnlargement: true })
              .jpeg({ quality: 85, progressive: true, mozjpeg: true })
              .toBuffer()
            mimetype = 'image/jpeg'
            ext = '.jpg'
          } catch (sharpErr) {
            // Used to fall back to storing the original bytes. If sharp can't
            // decode it, it isn't an image we should be serving.
            console.warn('[upload] not a decodable image:', sharpErr.message)
            return res.status(400).json({ ok: false, error: `Not a valid image file: ${String(file.originalname).slice(0, 100)}` })
          }
        }
        const prefix = isVideo ? 'videos/' : ''
        const filename = `${prefix}${isVideo ? 'vid' : 'img'}-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`
        if (supabase) {
          try {
            const { error } = await supabase.storage
              .from('product-images')
              .upload(filename, buffer, { contentType: mimetype, upsert: true })
            if (error) throw error
            const { data } = supabase.storage.from('product-images').getPublicUrl(filename)
            results.push({ url: data.publicUrl, type: isVideo ? 'video' : 'image', name: file.originalname })
            continue
          } catch (storageErr) {
            console.warn('[upload] Supabase Storage error:', storageErr.message, '— falling back to disk')
            // Not a hard failure (disk fallback below still serves the request), but worth
            // knowing about — Railway's filesystem isn't persistent across deploys, so a
            // disk-stored image silently disappears on the next redeploy.
            reportError(new Error('Upload fell back to disk: ' + storageErr.message), { filename })
          }
        }
        const dest = path.join(UPLOADS_DIR, filename)
        fs.mkdirSync(path.dirname(dest), { recursive: true }) // videos/ subfolder
        fs.writeFileSync(dest, buffer)
        results.push({ url: `/uploads/${filename}`, type: isVideo ? 'video' : 'image', name: file.originalname })
      }
      res.json({ ok: true, results, paths: results.map(r => r.url) })
    } catch (e) {
      console.error('[upload] failed:', e.message)
      reportError(e, { route: '/api/upload' })
      if (!res.headersSent) res.status(500).json({ ok: false, error: 'Upload failed — please try again' })
    }
  })
} catch (e) {
  app.post('/api/upload', (_req, res) => {
    res.status(501).json({ ok: false, error: 'Multer not installed — run npm install in mock-server/' })
  })
}

// Simple in-memory cache for product responses and metrics
const PRODUCT_CACHE = new Map() // key -> { ts, body }
const CACHE_STATS = { hits: 0, misses: 0, requests: 0, totalResponseBytes: 0 }
const CACHE_TTL = 60 * 1000

function qsKey(obj){
  const keys = Object.keys(obj||{}).sort()
  const out = {}
  keys.forEach(k=> out[k]=obj[k])
  return JSON.stringify(out)
}

// PRODUCTS_DATA_PATH lets the test suite point at its own copy of the catalogue.
const DATA_PATH = process.env.PRODUCTS_DATA_PATH || path.join(__dirname, '..', 'data.json')
let cached = null
const COO_PATH = path.join(__dirname, 'cooccurrence.json')
let cooc = null

// The catalogue is kept newest first, so a product added in the admin shows
// first in the shop, the homepage and the admin list. Products without a date
// keep their order after the dated ones. Products made in the admin have the
// creation time in their id (product-<ms>), which stands in for the many rows
// whose created_at an earlier version of the save below wiped to NULL.
function productTime(p){
  const t = Date.parse(p.created_at)
  if(t) return t
  const m = /^product-(\d{13})$/.exec(String(p.id || ''))
  return m ? Number(m[1]) : 0
}
function newestFirst(list){
  return list.map((p, i) => ({ p, i, t: productTime(p) }))
    .sort((a, b) => (b.t - a.t) || (a.i - b.i)).map(x => x.p)
}
function saveProducts(products){
  products = newestFirst(products)
  const payload = { products }
  fs.writeFileSync(DATA_PATH, JSON.stringify(payload, null, 2), 'utf8')
  cached = products
  PRODUCT_CACHE.clear()
  // Mirror write to Supabase when configured
  if(supabase){
    const rows = products.map(p=>{ const{oldPrice,...rest}=p; return{...rest,old_price:oldPrice??null} })
    supabase.from('products').upsert(rows).then(({error})=>{
      if(error){ console.warn('[supabase] write error:', error.message); reportError(new Error('Product upsert failed: '+error.message)) }
    })
  }
}
function loadCooc(){
  if(cooc) return cooc
  try{ cooc = JSON.parse(fs.readFileSync(COO_PATH,'utf8')||'{}') }catch(e){ cooc = {} }
  return cooc
}
// The catalogue newest first, as stored. Product addresses and saves use this.
function loadNewestFirst(){
  if(!cached){
    const raw = fs.readFileSync(DATA_PATH, 'utf8')
    const js = JSON.parse(raw)
    cached = newestFirst(js.products || [])
  }
  return cached
}
// The catalogue in the order shoppers see it.
function loadData(){
  return inAdminOrder(loadNewestFirst())
}
// The admin can drag products into the order they want (Products section).
// Products placed there follow that order; any product not placed yet (one
// added since) comes first, newest first, so a new product still shows at the top.
let _orderFor = null, _orderList = null, _ordered = null
function inAdminOrder(list){
  const order = getSite().productOrder || []
  if(!order.length) return list
  if(_orderFor === list && _orderList === order) return _ordered
  const pos = new Map(order.map((id, i) => [id, i]))
  const fresh = list.filter(p => !pos.has(p.id))
  const placed = list.filter(p => pos.has(p.id)).sort((a, b) => pos.get(a.id) - pos.get(b.id))
  _orderFor = list; _orderList = order; _ordered = fresh.concat(placed)
  return _ordered
}
async function ensureStorageBucket(){
  if(!supabase) return
  try{
    await supabase.storage.createBucket('product-images',{public:true})
    console.log('[storage] product-images bucket ready')
  }catch(e){
    if(!String(e?.message||e).includes('already exists')) console.warn('[storage] bucket setup failed:',e?.message||e)
  }
}
async function syncFromSupabase(){
  if(!supabase) return
  try{
    const { data, error } = await supabase.from('products').select('*')
    if(error){ console.warn('[supabase] read error:', error.message); return }
    if(!data?.length){ console.log('[supabase] products table empty — using data.json'); return }
    cached = newestFirst(data.map(p=>({
      ...p,
      oldPrice: p.old_price ?? undefined,
      images: toArr(p.images),
      sizes:  toArr(p.sizes),
      colors: toArr(p.colors),
    })))
    PRODUCT_CACHE.clear()
    console.log(`[supabase] loaded ${cached.length} products`)
  }catch(e){ console.warn('[supabase] sync failed:', e.message) }
}

function toArr(v){ return Array.isArray(v)?v:(typeof v==='string'?JSON.parse(v||'[]'):[]) }

function computeFacets(list){
  const sizes = {}
  const colors = {}
  const fabrics = {}
  list.forEach(p=>{
    toArr(p.sizes).forEach(s=> sizes[s] = (sizes[s]||0)+1)
    toArr(p.colors).forEach(c=> colors[c] = (colors[c]||0)+1)
    if(p.fabric) fabrics[p.fabric] = (fabrics[p.fabric]||0)+1
  })
  return { sizes, colors, fabrics }
}

function applyFilters(list, params){
  let out = list.slice()
  if(params.min) out = out.filter(p=> p.price >= Number(params.min))
  if(params.max) out = out.filter(p=> p.price <= Number(params.max))
  if(params.category || params.cat){
    const cats = (params.category || params.cat).split(',')
    out = out.filter(p=> cats.includes(p.category))
  }
  if(params.size){ const sizes = params.size.split(','); out = out.filter(p=> toArr(p.sizes).some(s=> sizes.includes(s))) }
  if(params.color){ const cols = params.color.split(','); out = out.filter(p=> toArr(p.colors).some(c=> cols.includes(c))) }
  if(params.fabric){ const fac = params.fabric.split(','); out = out.filter(p=> fac.includes(p.fabric)) }
  // ?q= search: every word must appear in the title, category, fabric, colours or description.
  const q = String(params.q || '').toLowerCase().trim().slice(0, 100)
  if(q){
    const words = q.split(/\s+/)
    out = out.filter(p=>{
      const hay = [p.title, p.category, p.fabric, toArr(p.colors).join(' '), p.description].join(' ').toLowerCase()
      return words.every(w=> hay.includes(w))
    })
  }
  return out
}

function sortList(list, sort){
  const out = list.slice()
  if(!sort || sort==='popular') return out
  if(sort==='price_asc') return out.sort((a,b)=> a.price - b.price)
  if(sort==='price_desc') return out.sort((a,b)=> b.price - a.price)
  if(sort==='rating_desc') return out.sort((a,b)=> (b.rating||0) - (a.rating||0))
  return out
}

// cursor helpers
function encodeCursor(idx){ return Buffer.from(String(idx)).toString('base64') }
function decodeCursor(cur){ try{ return parseInt(Buffer.from(cur,'base64').toString('utf8'),10) }catch(e){ return 0 } }

app.get('/api/products', (req, res)=>{
  CACHE_STATS.requests += 1
  const key = qsKey(req.query)
  const now = Date.now()
  const cachedEntry = PRODUCT_CACHE.get(key)
  if(cachedEntry && (now - cachedEntry.ts) < CACHE_TTL){
    CACHE_STATS.hits += 1
    // return cached body (string)
    res.setHeader('x-cache','HIT')
    res.setHeader('content-type','application/json')
    return res.send(cachedEntry.body)
  }
  CACHE_STATS.misses += 1
  const all = loadData()
  const params = req.query || {}
  // initial filtering for facets counts
  const filtered = applyFilters(all, params)
  const facets = computeFacets(filtered)

  // apply sorting
  const sorted = sortList(filtered, params.sort)

  // when no results, provide recommendations using simple similarity scoring
  let recommendations = null
  if((sorted||[]).length === 0){
    // build candidate list from full catalog
    const candidates = all.slice()
    const paramsSizes = params.size ? params.size.split(',') : []
    const paramsColors = params.color ? params.color.split(',') : []
    const paramsFabrics = params.fabric ? params.fabric.split(',') : []
    const paramsCat = params.cat || params.category || null

    // score each candidate by overlap with requested attributes + rating
    const scored = candidates.map(p=>{
      let score = 0
      if(paramsSizes.length) score += (p.sizes||[]).filter(s=> paramsSizes.includes(s)).length * 2
      if(paramsColors.length) score += (p.colors||[]).filter(c=> paramsColors.includes(c)).length * 1
      if(paramsFabrics.length && paramsFabrics.includes(p.fabric)) score += 3
      if(paramsCat && p.category && p.category === paramsCat) score += 2
      // fall back to popularity via rating
      score += (p.rating||0) * 0.5
      return { p, score }
    })
    // boost by co-occurrence popularity
    const co = loadCooc()
    scored.forEach(s=>{
      const id = s.p.id
      const boost = (co[id]||0)
      s.score += boost * 0.1
    })
    scored.sort((a,b)=> b.score - a.score)
    recommendations = scored.slice(0,6).map(s=>s.p)
    // if no clear matches, fall back to top-rated
    if(!recommendations.length) recommendations = sortList(all, 'rating_desc').slice(0,6)
  }

  // pagination: support cursor or page
  const perPage = Math.min(200, Math.max(1, Number(params.perPage) || 12))
  let page = Number(params.page) || 1
  if(params.cursor){
    const start = decodeCursor(params.cursor) || 0
    const slice = sorted.slice(start, start + perPage)
    const next = (start + perPage) < sorted.length ? encodeCursor(start + perPage) : null
    return res.json({ products: withProductUrls(slice), facets, total: sorted.length, cursor: params.cursor, nextCursor: next })
  }

  const total = sorted.length
  const totalPages = Math.max(1, Math.ceil(total / perPage))
  page = Math.min(Math.max(1, page), totalPages)
  const start = (page-1)*perPage
  const slice = sorted.slice(start, start+perPage)
  const resp = { products: withProductUrls(slice), facets, total, page, perPage }
  if(recommendations) resp.recommendations = withProductUrls(recommendations)
  const bodyStr = JSON.stringify(resp)
  try{ PRODUCT_CACHE.set(key, { ts: Date.now(), body: bodyStr }) }catch(e){}
  CACHE_STATS.totalResponseBytes += bodyStr.length
  res.setHeader('x-cache','MISS')
  res.json(resp)
})

app.post('/api/products/admin', requireAdminAuth, (req, res)=>{
  try{
    const body = req.body || {}
    const products = loadNewestFirst().slice()
    const existingIndex = products.findIndex(p => p.id === body.id)
    const oldPath = existingIndex >= 0 ? productPath(products[existingIndex]) : null
    // Validate and sanitize all fields — bounds prevent prototype pollution and XSS vectors
    const VALID_CATEGORIES = ['Dresses','Tops','Bottoms','Two-piece','Accessories','General']
    const VALID_AVAIL = ['In Stock','Made to Order','Limited Stock','Out of Stock']
    const price = Math.max(0, Math.min(99999999, Number(body.price) || 0))
    const oldPrice = Math.max(0, Math.min(99999999, Number(body.oldPrice) || 0))
    const product = {
      id: body.id ? String(body.id).slice(0,100).replace(/[^\w\-]/g,'') : `product-${Date.now()}`,
      title: String(body.title || 'Untitled Product').slice(0, 200),
      category: VALID_CATEGORIES.includes(body.category) ? body.category : 'General',
      price,
      oldPrice,
      rating: Math.max(0, Math.min(5, Number(body.rating) || 4.5)),
      availability: VALID_AVAIL.includes(body.availability) ? body.availability : 'In Stock',
      sizes: (Array.isArray(body.sizes) ? body.sizes : String(body.sizes||'').split(',').map(v=>v.trim()).filter(Boolean)).slice(0,20).map(s=>String(s).slice(0,10)),
      colors: (Array.isArray(body.colors) ? body.colors : String(body.colors||'').split(',').map(v=>v.trim()).filter(Boolean)).slice(0,30).map(c=>String(c).slice(0,50)),
      fabric: String(body.fabric || 'Unknown').slice(0, 100),
      images: (Array.isArray(body.images) ? body.images : String(body.images||'').split(/\n|,/).map(v=>v.trim()).filter(Boolean)).slice(0,20).map(u=>String(u).slice(0,500)),
      description: String(body.description || '').slice(0, 2000),
      count: Math.max(0, Math.min(9999, Number(body.count) || 1)),
      video: body.video ? String(body.video).slice(0,500) : undefined,
    }
    // Keep the original creation date on edits: the product object above is
    // rebuilt from the form, and a row sent without created_at is written as
    // NULL by the upsert, which would drop the product to the end of the list.
    const nowIso = new Date().toISOString()
    product.created_at = (existingIndex >= 0 && products[existingIndex].created_at) || nowIso
    product.updated_at = nowIso
    if(existingIndex >= 0) {
      products[existingIndex] = product
    } else {
      products.unshift(product)
    }
    saveProducts(products)
    // A renamed product moves address: send the old one too, so Bing drops it.
    indexNow([oldPath, productPath(product), '/shop', '/'])
    res.json({ ok:true, message: existingIndex >= 0 ? 'Product updated' : 'Product created', product })
  } catch(e){
    reportError(e)
    serverError(res, e)
  }
})

app.delete('/api/products/admin', requireAdminAuth, async (req, res)=>{
  try{
    const { id } = req.body || {}
    if(!id) return res.status(400).json({ ok:false, error:'missing id' })
    const gone = loadNewestFirst().find(p => p.id === id)
    const gonePath = gone ? productPath(gone) : null
    const products = loadNewestFirst().filter(p => p.id !== id)
    saveProducts(products)
    indexNow([gonePath, '/shop', '/'])
    // saveProducts() only upserts the remaining rows — it never deletes, so the row
    // must be removed from Supabase explicitly or syncFromSupabase() resurrects it
    // on the next server restart/deploy.
    if(supabase){
      const { error } = await supabase.from('products').delete().eq('id', id)
      if(error){ console.warn('[supabase] delete error:', error.message); reportError(new Error('Product delete failed: '+error.message), { productId: id }) }
    }
    res.json({ ok:true, message:'Product deleted' })
  } catch(e){
    serverError(res, e)
  }
})

// cache metrics endpoints
app.get('/api/cache-metrics', requireAdminAuth, (_req,res)=>{
  try{
    const keys = []
    for(const [k,v] of PRODUCT_CACHE.entries()){
      keys.push({ key: k, ts: v.ts, size: v.body.length })
      if(keys.length >= 200) break
    }
    res.json({ ok:true, stats: CACHE_STATS, entries: keys, cacheSize: PRODUCT_CACHE.size })
  }catch(e){ serverError(res, e) }
})

app.post('/api/cache/clear', requireAdminAuth, (_req,res)=>{
  try{ PRODUCT_CACHE.clear(); CACHE_STATS.hits = CACHE_STATS.misses = CACHE_STATS.requests = CACHE_STATS.totalResponseBytes = 0; res.json({ ok:true }) }catch(e){ serverError(res, e) }
})

app.post('/api/cache/prune', requireAdminAuth, (req,res)=>{
  try{
    const maxEntries = Number(req.body.maxEntries) || 200
    const maxAgeMs = Number(req.body.maxAgeMs) || CACHE_TTL
    const now = Date.now()
    // remove by age
    for(const [k,v] of PRODUCT_CACHE.entries()){
      if((now - v.ts) > maxAgeMs) PRODUCT_CACHE.delete(k)
    }
    // enforce max entries
    if(PRODUCT_CACHE.size > maxEntries){
      const arr = Array.from(PRODUCT_CACHE.entries()).map(([k,v])=>({k,ts:v.ts})).sort((a,b)=>a.ts-b.ts)
      const toRemove = arr.slice(0, PRODUCT_CACHE.size - maxEntries)
      toRemove.forEach(r=> PRODUCT_CACHE.delete(r.k))
    }
    res.json({ ok:true, cacheSize: PRODUCT_CACHE.size })
  }catch(e){ serverError(res, e) }
})

// session logging endpoint for collaborative recommendations
app.post('/api/session', mutationRateLimit, (req,res)=>{
  const body = req.body || {}
  // Only accept well-formed string IDs — prevents prototype pollution via __proto__ keys
  const ids = Array.isArray(body.products) ? body.products.filter(id=>typeof id==='string'&&id.length<=100&&/^[\w\-]+$/.test(id)).slice(0,50) : []
  const rawEvents = Array.isArray(body.events) ? body.events.slice(0,50) : []
  if(!ids.length && !rawEvents.length) return res.status(400).json({error:'no products or events'})
  const co = loadCooc()
  ids.forEach(id=>{ if(Object.prototype.hasOwnProperty.call(co,id)||true) co[id] = Math.min(99999,(co[id]||0)+1) })
  if(rawEvents.length){
    const events = rawEvents.map(ev=>({
      id: typeof ev.id==='string'&&/^[\w\-]+$/.test(ev.id) ? ev.id.slice(0,100) : null,
      type: typeof ev.type==='string' ? ev.type.slice(0,20) : 'view',
    })).filter(ev=>ev.id)
    events.forEach(ev=>{ co[ev.id] = Math.min(99999,(co[ev.id]||0)+1) })
    // async write so it doesn't block
    const pathS = path.join(__dirname, 'session_events.json')
    fs.promises.readFile(pathS,'utf8').then(raw=>{
      const existing = JSON.parse(raw||'[]')
      existing.push({ ts: Date.now(), events })
      return fs.promises.writeFile(pathS, JSON.stringify(existing.slice(-1000)), 'utf8')
    }).catch(()=>fs.promises.writeFile(pathS,JSON.stringify([{ts:Date.now(),events}]),'utf8').catch(()=>{}))
  }
  // async write co-occurrence
  fs.promises.writeFile(COO_PATH, JSON.stringify(co), 'utf8').catch(()=>{})
  res.json({ ok:true })
})

// admin endpoint to read session events (recent)
app.get('/api/session-events', requireAdminAuth, (_req,res)=>{
  try{
    const pathS = path.join(__dirname, 'session_events.json')
    const existing = fs.existsSync(pathS) ? JSON.parse(fs.readFileSync(pathS,'utf8')||'[]') : []
    res.json({ ok:true, events: existing })
  }catch(e){ serverError(res, e) }
})

// admin endpoint to read co-occurrence counts
app.get('/api/cooccurrence', requireAdminAuth, (_req,res)=>{
  try{
    const co = loadCooc()
    res.json({ ok:true, co })
  }catch(e){ serverError(res, e) }
})

// Full-text search endpoint
app.get('/api/search', (req,res)=>{
  try{
    const q = String(req.query.q || '').trim().toLowerCase()
    if(!q) return res.status(400).json({ ok:false, error:'query required' })
    const all = loadData()
    const terms = q.split(/\s+/).filter(Boolean)
    const scored = all.map(p=>{
      let score = 0
      const fields = [
        (p.title||'').toLowerCase(),
        (p.category||'').toLowerCase(),
        (p.fabric||'').toLowerCase(),
        (p.description||'').toLowerCase(),
        ...(p.colors||[]).map(c=>c.toLowerCase()),
      ]
      terms.forEach(term=>{
        fields.forEach((f,fi)=>{
          if(f.includes(term)){
            // weight: title match highest (idx 0), then category (1), fabric (2), desc (3), colors (4+)
            score += [10, 6, 5, 3, 2][fi] || 2
            if(f.startsWith(term)) score += 3
          }
        })
      })
      return { p, score }
    }).filter(s=>s.score>0).sort((a,b)=>b.score-a.score)
    const limit = Math.min(Number(req.query.limit)||20, 50)
    const results = scored.slice(0,limit).map(s=>s.p)
    res.json({ ok:true, query:q, total:scored.length, results })
  }catch(e){ serverError(res, e) }
})

// Resolve userId from session cookie (Supabase JWT or bcrypt JWT).
// Returns the authenticated userId or 'anonymous' — never trusts client-supplied userId.
async function getSessionUserId(req) {
  if (supabase) {
    const access = req.cookies?.[COOKIE_ACCESS]
    if (!access) return 'anonymous'
    try {
      // getClaims() verifies locally against the project's cached JWKS when
      // asymmetric signing keys are in use — no per-request round trip to
      // Supabase Auth. Transparently falls back to a getUser()-equivalent
      // call for symmetric-secret projects, so this is never worse than
      // before and gets faster the moment the project upgrades signing keys.
      const { data } = await supabase.auth.getClaims(access)
      return data?.claims?.sub || 'anonymous'
    } catch(e) { return 'anonymous' }
  } else {
    // bcrypt fallback: read JWT from cookie
    try {
      const jwt = require('jsonwebtoken')
      const t = req.cookies?.[COOKIE_ACCESS]
      if (!t) return 'anonymous'
      const p = jwt.verify(t, JWT_SECRET, { algorithms: ['HS256'] })
      return p?.id || 'anonymous'
    } catch(e) { return 'anonymous' }
  }
}

// Orders fallback store — only read/written when Supabase is unavailable (a
// query error, or SUPABASE_URL unset for local dev). Backed by Redis when
// configured so every Railway replica sees the same fallback data instead of
// each one only knowing about the orders it personally handled — otherwise
// which orders a customer or admin can see would depend on which replica
// happens to answer the request, during the exact Supabase-outage window
// this store exists to survive. Falls back further to an in-memory Map when
// Redis isn't configured either (e.g. local dev with neither set).
const ORDERS_STORE = new Map()
const ORDERS_REDIS_PREFIX = 'orders:fallback:'
// A fallback store only needs to cover a Supabase outage window, not stand in
// as a second permanent order history — it was previously written on every
// single order (not just failed ones) with no expiry at all, silently turning
// Redis into an unaudited, unencrypted duplicate of every customer's name,
// email, phone and home address forever. 7 days is enough to cover and
// investigate an extended outage without becoming a shadow database.
const ORDERS_REDIS_TTL_SECONDS = 7 * 24 * 60 * 60

async function redisScanKeys(pattern) {
  const keys = []
  let cursor = '0'
  do {
    const [next, batch] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100)
    cursor = next
    keys.push(...batch)
  } while (cursor !== '0')
  return keys
}

async function fallbackOrderSave(order) {
  if (redis) {
    try { return await redis.set(ORDERS_REDIS_PREFIX + order.id, JSON.stringify(order), 'EX', ORDERS_REDIS_TTL_SECONDS) }
    catch (e) { console.warn('[redis] order fallback save failed:', e.message) }
    return
  }
  const orders = ORDERS_STORE.get(order.userId) || []
  const idx = orders.findIndex(o => o.id === order.id)
  if (idx >= 0) orders[idx] = order
  else orders.unshift(order)
  ORDERS_STORE.set(order.userId, orders)
}
async function fallbackOrdersAll() {
  if (redis) {
    try {
      const keys = await redisScanKeys(ORDERS_REDIS_PREFIX + '*')
      if (!keys.length) return []
      const vals = await redis.mget(keys)
      return vals.filter(Boolean).map(v => JSON.parse(v))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    } catch (e) { console.warn('[redis] order fallback read failed:', e.message); return [] }
  }
  const all = []
  for (const [, orders] of ORDERS_STORE) all.push(...orders)
  return all.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
}
async function fallbackOrdersForUser(userId) {
  return (await fallbackOrdersAll()).filter(o => o.userId === userId)
}
async function fallbackOrderById(orderId) {
  if (redis) {
    try {
      const raw = await redis.get(ORDERS_REDIS_PREFIX + orderId)
      return raw ? JSON.parse(raw) : null
    } catch (e) { console.warn('[redis] order fallback lookup failed:', e.message); return null }
  }
  for (const [, orders] of ORDERS_STORE) {
    const o = orders.find(x => x.id === orderId)
    if (o) return o
  }
  return null
}

// Re-fetches a full order by id for the email worker below — the queue job
// itself carries only the id, not the order, so a customer's name/email/
// phone/address isn't duplicated a second time into BullMQ's own Redis
// retention (1 day on success, 7 on failure) on top of the fallback store's.
// sendOrderEmail() already reads both snake_case (Supabase row) and camelCase
// (in-process object) field names, so either shape works here unmodified.
async function fetchOrderForEmail(orderId) {
  if (supabase) {
    const { data, error } = await supabase.from('orders').select('*').eq('id', orderId).single()
    if (!error && data) return data
  }
  return fallbackOrderById(orderId)
}
async function fallbackOrderUpdate(orderId, patch) {
  const order = await fallbackOrderById(orderId)
  if (!order) return null
  Object.assign(order, patch)
  await fallbackOrderSave(order)
  return order
}

app.get('/api/orders', async(req,res)=>{
  try{
    const userId = await getSessionUserId(req)
    if(userId === 'anonymous') return res.json({ ok:true, orders:[], total:0 })
    // Prefer Supabase for accuracy; fall back to the shared fallback store
    if(supabase){
      const { data, error } = await supabase.from('orders').select('*').eq('user_id', userId).order('created_at',{ascending:false}).limit(100)
      if(!error) return res.json({ ok:true, orders: data||[], total: (data||[]).length })
    }
    const orders = await fallbackOrdersForUser(userId)
    res.json({ ok:true, orders, total: orders.length })
  }catch(e){ serverError(res, e) }
})

app.get('/api/orders/:orderId', async(req,res)=>{
  try{
    const userId = await getSessionUserId(req)
    if(userId === 'anonymous') return res.status(401).json({ ok:false, error:'Not authenticated' })
    const orderId = req.params.orderId
    if(supabase){
      const { data, error } = await supabase.from('orders').select('*').eq('id', orderId).eq('user_id', userId).single()
      if(error || !data) return res.status(404).json({ ok:false, error:'Order not found' })
      return res.json({ ok:true, order: data })
    }
    const order = await fallbackOrderById(orderId)
    if(!order || order.userId !== userId) return res.status(404).json({ ok:false, error:'Order not found' })
    res.json({ ok:true, order })
  }catch(e){ serverError(res, e) }
})

// Re-derives each cart line's price from the authoritative catalog / custom-order
// config instead of trusting the client — the cart lives in localStorage, which
// anyone can edit via devtools before placing an order. Returns null items for
// anything that doesn't resolve to a real product so the caller can reject the order.
async function priceOrderItems(items) {
  const catalog = loadData()
  const customConfig = await getCustomConfig()
  let priceError = null
  const priced = items.map(raw => {
    if (priceError) return null
    const qty = Math.max(1, Math.min(20, Math.floor(Number(raw?.qty)) || 1))
    if (raw?.id === 'custom') {
      const garment = customConfig.garments.find(g => g.key === raw.garmentKey)
      const fabric = customConfig.fabrics.find(f => f.key === raw.fabricKey)
      if (!garment || !fabric) { priceError = 'Invalid custom-order selection'; return null }
      const base = garment.basePrice
      const fab = fabric.priceAdd
      const rushPercent = customConfig.delivery?.rushPercent ?? 40
      const rush = raw.rush ? Math.round((base + fab) * (rushPercent / 100)) : 0
      return {
        key: String(raw.key || `custom-${Date.now()}`).slice(0,100),
        id: 'custom', qty,
        price: base + fab + rush,
        title: `Custom ${garment.label}`,
        image: String(raw.image || '').slice(0,500),
        size: String(raw.size || 'Custom').slice(0,40),
        color: String(raw.color || 'As specified').slice(0,100),
      }
    }
    const product = catalog.find(p => p.id === raw?.id)
    if (!product) { priceError = `Unknown product: ${String(raw?.id||'').slice(0,50)}`; return null }
    return {
      key: String(raw.key || product.id).slice(0,100),
      id: product.id, qty,
      price: product.price,
      title: product.title,
      image: product.images?.[0] || '',
      size: String(raw.size || '').slice(0,40),
      color: String(raw.color || '').slice(0,100),
    }
  })
  return priceError ? { error: priceError } : { items: priced }
}

app.post('/api/orders', mutationRateLimit, async(req,res)=>{
  try{
    const sessionUserId = await getSessionUserId(req)
    const { userEmail='', items: rawItems=[], shipping={}, deliveryMethod='standard' } = req.body||{}
    const userId = sessionUserId // always use session-derived ID — never trust client
    if(!Array.isArray(rawItems) || !rawItems.length) return res.status(400).json({ ok:false, error:'items required' })
    if(rawItems.length > 50) return res.status(400).json({ ok:false, error:'Too many items' })
    const priced = await priceOrderItems(rawItems)
    if(priced.error) return res.status(400).json({ ok:false, error: priced.error })
    const items = priced.items
    const subtotal = items.reduce((s,i)=>s+(i.price*i.qty),0)
    const deliveryFee = deliveryFeeFor(deliveryMethod, subtotal)
    const safeShipping = {
      firstName: String(shipping.firstName||'').slice(0,60),
      lastName:  String(shipping.lastName||'').slice(0,60),
      email:     String(shipping.email||'').slice(0,200),
      phone:     String(shipping.phone||'').slice(0,30),
      address:   String(shipping.address||'').slice(0,300),
      address2:  String(shipping.address2||'').slice(0,300),
      city:      String(shipping.city||'').slice(0,100),
      state:     String(shipping.state||'').slice(0,100),
    }
    const order = {
      id: 'PH-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      userId,
      userEmail: String(userEmail||'').slice(0,200),
      items,
      shipping: safeShipping,
      payment: { method: 'bank_transfer' },
      deliveryMethod,
      subtotal,
      deliveryFee,
      total: subtotal + deliveryFee,
      status: 'pending_payment',
      createdAt: new Date().toISOString(),
    }
    // Save to Supabase — the source of truth the admin panel reads from. If this
    // write fails (network blip, constraint violation, an ID collision from the
    // Date.now()-based id under concurrent requests) the order must not be
    // reported as placed: the customer would be shown real bank details and told
    // to wire money for an order the business can never see or confirm.
    if(supabase){
      // Include deliveryMethod inside shipping JSON so it's never lost even if the
      // top-level delivery_method column doesn't exist in older table schemas.
      const shippingWithMethod = { ...order.shipping, deliveryMethod: order.deliveryMethod }
      const basePayload = {
        id: order.id,
        user_id: userId !== 'anonymous' ? userId : null,
        user_email: userEmail,
        items: order.items,
        shipping: shippingWithMethod,
        subtotal: order.subtotal,
        delivery_fee: order.deliveryFee,
        total: order.total,
        status: order.status,
        delivery_method: order.deliveryMethod,
      }
      let { error: insertError } = await supabase.from('orders').insert(basePayload)
      // Retry without delivery_method column if table schema doesn't have it yet
      if(insertError && /column.+delivery_method|delivery_method.+column/i.test(insertError.message)){
        const { delivery_method, ...payloadWithoutCol } = basePayload
        ;({ error: insertError } = await supabase.from('orders').insert(payloadWithoutCol))
      }
      if(insertError){
        console.error('[orders] insert failed:', insertError.message)
        reportError(new Error('Order insert failed: ' + insertError.message), { orderId: order.id, total: order.total })
        return res.status(500).json({ ok:false, error:'Could not save your order — please try again' })
      }
    }
    // Only write the fallback copy when Supabase isn't the source of truth for
    // this order (local dev with no Supabase configured — a real failure above
    // already returned before reaching here). Previously ran unconditionally on
    // every order regardless of whether Supabase succeeded, silently keeping a
    // second permanent, unaudited copy of every customer's PII in Redis for no
    // reason — the fallback only needs to exist for the outage window it's
    // actually covering.
    if(!supabase) await fallbackOrderSave(order)
    // Never delays the response. Durable + retried via BullMQ when Redis is
    // configured; falls back to a direct fire-and-forget send otherwise.
    if (emailQueue) emailQueue.add('order-confirmation', { orderId: order.id }).catch(e => console.warn('[email-queue] enqueue failed, email lost:', e.message))
    else sendOrderEmail(order).catch(()=>{})
    res.status(201).json({ ok:true, order })
  }catch(e){
    reportError(e)
    serverError(res, e)
  }
})

// ─── Admin orders management ───────────────────────────────────────────────────
app.get('/api/admin/orders', requireAdminAuth, async(req,res)=>{
  try{
    const page   = Math.max(0, parseInt(req.query.page)||0)
    const limit  = Math.min(100, Math.max(1, parseInt(req.query.limit)||50))
    const offset = page * limit
    const { status, from, to, q } = req.query
    if(supabase){
      let query = supabase.from('orders').select('*',{count:'exact'})
      if(status && status !== 'all') query = query.eq('status', status)
      if(from) query = query.gte('created_at', from)
      if(to)   query = query.lte('created_at', to + 'T23:59:59.999Z')
      if(q){
        const safe = q.replace(/[%_\\]/g, '\\$&')
        query = query.or(`user_email.ilike.%${safe}%`)
      }
      const { data, error, count } = await query.order('created_at',{ascending:false}).range(offset, offset+limit-1)
      if(error) return res.status(500).json({ok:false,error:error.message})
      return res.json({ok:true, orders: data, total: count, page, limit})
    }
    // Fallback store
    let all = await fallbackOrdersAll()
    if(status && status !== 'all') all = all.filter(o=>o.status===status)
    if(from) all = all.filter(o=>new Date(o.createdAt)>=new Date(from))
    if(to)   all = all.filter(o=>new Date(o.createdAt)<=new Date(to+'T23:59:59.999Z'))
    if(q){ const ql=q.toLowerCase(); all=all.filter(o=>(o.userEmail||'').toLowerCase().includes(ql)||(`${o.shipping?.firstName||''} ${o.shipping?.lastName||''}`).toLowerCase().includes(ql)) }
    res.json({ok:true, orders: all.slice(offset, offset+limit), total: all.length, page, limit})
  }catch(e){ serverError(res, e) }
})

// Traffic summary for the admin Traffic section. Rows are aggregated here
// rather than in SQL so the table needs nothing beyond traffic-setup.sql.
// Admin activity log: newest first, up to 200.
app.get('/api/admin/audit', requireAdminAuth, async (req, res) => {
  try {
    if (supabase && !_auditTableMissing) {
      const { data, error } = await supabase.from('admin_audit')
        .select('at, action, target, detail, ip, country, user_agent').order('at', { ascending: false }).limit(200)
      if (!error) return res.json({ ok: true, storage: 'database', entries: data || [] })
      if (/admin_audit|relation|does not exist|schema cache/i.test(error.message)) _auditTableMissing = true
      else console.warn('[audit] read failed:', error.message)
    }
    res.json({ ok: true, storage: supabase ? 'memory-table-missing' : 'memory', entries: _auditMem })
  } catch (e) { serverError(res, e) }
})

app.get('/api/admin/traffic', requireAdminAuth, async (req, res) => {
  try {
    const days = Math.min(365, Math.max(1, parseInt(req.query.days) || 30))
    const today = new Date()
    const since = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (days - 1)))
    const sinceDay = since.toISOString().slice(0, 10)
    let rows = []
    if (supabase) {
      await flushPageViews()
      const cols = 'ts,day,path,product_id,country,region,city,source,device,visitor'
      for (let from = 0; from < 300000; from += 1000) {
        const { data, error } = await supabase.from('page_views').select(cols).gte('day', sinceDay).order('id', { ascending: true }).range(from, from + 999)
        if (error) {
          const missing = /page_views|relation|does not exist|schema cache/i.test(error.message)
          return res.status(missing ? 503 : 500).json({ ok: false, setupNeeded: missing, error: error.message })
        }
        rows = rows.concat(data || [])
        if (!data || data.length < 1000) break
      }
    } else {
      rows = TRAFFIC_LOCAL.filter(r => r.day >= sinceDay)
    }

    const count = (keyFn, limit) => {
      const m = new Map()
      for (const r of rows) {
        const k = keyFn(r)
        if (k == null || k === '') continue
        let e = m.get(k); if (!e) { e = { key: k, views: 0, v: new Set() }; m.set(k, e) }
        e.views++; e.v.add(r.day + r.visitor)
      }
      return [...m.values()].map(e => ({ key: e.key, views: e.views, visitors: e.v.size }))
        .sort((a, b) => b.visitors - a.visitors || b.views - a.views).slice(0, limit)
    }
    const daily = []
    const byDay = new Map(count(r => r.day, 400).map(d => [d.key, d]))
    for (let i = 0; i < days; i++) {
      const d = new Date(since.getTime() + i * 86400000).toISOString().slice(0, 10)
      const e = byDay.get(d)
      daily.push({ day: d, views: e ? e.views : 0, visitors: e ? e.visitors : 0 })
    }
    const titles = new Map(loadData().map(p => [String(p.id), p.title]))
    const recent = Date.now() - 30 * 60000
    res.json({
      ok: true,
      days,
      since: sinceDay,
      storage: supabase ? 'supabase' : 'memory',
      totals: {
        views: rows.length,
        visitors: daily.reduce((s, d) => s + d.visitors, 0),
        activeNow: new Set(rows.filter(r => Date.parse(r.ts) >= recent).map(r => r.visitor)).size,
      },
      daily,
      countries: count(r => r.country || '??', 25),
      cities: count(r => r.city ? [r.city, r.region, r.country].filter(Boolean).join(', ') : null, 25),
      pages: count(r => r.path, 15),
      products: count(r => r.product_id, 15).map(p => ({ ...p, title: titles.get(p.key) || null })),
      // Only how people arrived; clicks between pages of the site are left out.
      sources: count(r => r.source === 'Internal' ? null : r.source, 15),
      devices: count(r => r.device, 5),
    })
  } catch (e) { serverError(res, e) }
})

// CSV export — must be before /:orderId routes so "export" isn't matched as an ID
app.get('/api/admin/orders/export', requireAdminAuth, async(req,res)=>{
  try{
    let orders = []
    if(supabase){
      const { data, error } = await supabase.from('orders').select('*').order('created_at',{ascending:false}).limit(5000)
      if(error) return res.status(500).json({ok:false,error:error.message})
      orders = data || []
    } else {
      orders = await fallbackOrdersAll()
    }
    // Neutralize formula injection — a customer-supplied shipping name/address starting
    // with =, +, -, or @ would otherwise execute as a formula when the admin opens this
    // CSV in Excel/Sheets.
    const csvCell = v => {
      let s = String(v??'')
      if (/^[=+\-@]/.test(s)) s = `'${s}`
      return (s.includes(',')||s.includes('"')||s.includes('\n'))?`"${s.replace(/"/g,'""')}"`:s
    }
    const headers = ['Order ID','Date','Status','Customer Name','Email','Phone','Address','City','State','Delivery','Items','Subtotal','Delivery Fee','Total']
    const rows = orders.map(o=>{
      const s=o.shipping||{}
      return [
        o.id,
        o.created_at||o.createdAt||'',
        o.status||'',
        `${s.firstName||''} ${s.lastName||''}`.trim(),
        o.user_email||o.userEmail||s.email||'',
        s.phone||'',
        s.address||'',
        s.city||'',
        s.state||'',
        o.delivery_method||o.deliveryMethod||'standard',
        (Array.isArray(o.items)?o.items:[]).map(i=>`${i.title||'?'} x${i.qty||1}`).join(' | '),
        o.subtotal||0,
        o.delivery_fee||o.deliveryFee||0,
        o.total||0,
      ].map(csvCell).join(',')
    })
    const csv = [headers.join(','), ...rows].join('\r\n')
    const filename = `pheran-orders-${new Date().toISOString().slice(0,10)}.csv`
    res.setHeader('Content-Type','text/csv; charset=utf-8')
    res.setHeader('Content-Disposition',`attachment; filename="${filename}"`)
    res.send('﻿'+csv) // BOM so Excel opens UTF-8 correctly
  }catch(e){ serverError(res, e) }
})

app.patch('/api/admin/orders/:orderId/payment', requireAdminAuth, async(req,res)=>{
  try{
    const { orderId } = req.params
    const { confirmed=true } = req.body||{}
    const status = confirmed ? 'confirmed' : 'pending_payment'
    if(supabase){
      const { data, error } = await supabase.from('orders').update({status,updated_at:new Date().toISOString()}).eq('id',orderId).select().single()
      if(error){ reportError(new Error('Payment update failed: '+error.message), { orderId }); return res.status(500).json({ok:false,error:error.message}) }
      return res.json({ok:true,order:data})
    }
    const updated = await fallbackOrderUpdate(orderId, { status, updatedAt: new Date().toISOString() })
    if(updated) return res.json({ok:true,order:updated})
    res.status(404).json({ok:false,error:'Order not found'})
  }catch(e){ serverError(res, e) }
})

app.patch('/api/admin/orders/:orderId/status', requireAdminAuth, async(req,res)=>{
  try{
    const { orderId } = req.params
    const { status } = req.body||{}
    const valid = ['pending_payment','confirmed','processing','dispatched','delivered','cancelled']
    if(!valid.includes(status)) return res.status(400).json({ok:false,error:'Invalid status'})
    if(supabase){
      const { data, error } = await supabase.from('orders').update({status,updated_at:new Date().toISOString()}).eq('id',orderId).select().single()
      if(error){ reportError(new Error('Status update failed: '+error.message), { orderId, status }); return res.status(500).json({ok:false,error:error.message}) }
      return res.json({ok:true,order:data})
    }
    const updated = await fallbackOrderUpdate(orderId, { status, updatedAt: new Date().toISOString() })
    if(updated) return res.json({ok:true,order:updated})
    res.status(404).json({ok:false,error:'Order not found'})
  }catch(e){ serverError(res, e) }
})

// ─── Auth ─────────────────────────────────────────────────────────────────────
const COOKIE_ACCESS  = 'pheran_token'
const COOKIE_REFRESH = 'pheran_refresh'
const COOKIE_BASE    = { httpOnly:true, sameSite:'lax', path:'/' }

function _pwError(password){
  if(typeof password!=='string'||password.length<8) return 'Password must be at least 8 characters'
  if(!/[A-Z]/.test(password)||!/[0-9]/.test(password)) return 'Password must contain at least one uppercase letter and one number'
  return null
}
const _EMAIL_RE=/^[^\s@]+@[^\s@]+\.[^\s@]+$/

if(supabase){
  // ── Supabase Auth (primary) ──────────────────────────────────────────────
  console.log('[auth] using Supabase Auth')

  function setSession(req, res, session){
    const secure = req.headers['x-forwarded-proto'] === 'https' || req.secure
    res.cookie(COOKIE_ACCESS,  session.access_token,  {...COOKIE_BASE, secure, maxAge:(session.expires_in||3600)*1000})
    res.cookie(COOKIE_REFRESH, session.refresh_token, {...COOKIE_BASE, secure, maxAge:30*24*60*60*1000})
  }
  function clearSession(res){
    res.clearCookie(COOKIE_ACCESS,  {path:'/'})
    res.clearCookie(COOKIE_REFRESH, {path:'/'})
  }
  function fmtUser(u){
    const m = u.user_metadata||{}
    return { id:u.id, email:u.email, firstName:m.firstName||'', lastName:m.lastName||'', phone:m.phone||'' }
  }
  // Shapes getClaims()'s JWT payload to look like the Supabase User object
  // fmtUser() and callers of resolveUser() already expect (u.id, u.user_metadata).
  function claimsToUser(claims){
    return { id: claims.sub, email: claims.email, user_metadata: claims.user_metadata || {} }
  }

  async function resolveUser(req, res){
    const access  = req.cookies?.[COOKIE_ACCESS]
    const refresh = req.cookies?.[COOKIE_REFRESH]
    if(access){
      // See getSessionUserId() — verifies locally via cached JWKS when possible
      // instead of round-tripping to Supabase Auth on every authenticated request.
      const { data, error } = await supabase.auth.getClaims(access)
      if(!error && data?.claims) return claimsToUser(data.claims)
    }
    // access token expired — try refresh
    if(refresh){
      const { data, error } = await supabase.auth.refreshSession({ refresh_token: refresh })
      if(!error && data.session){ setSession(req, res, data.session); return data.user }
    }
    return null
  }

  app.post('/api/auth/register', async(req,res)=>{
    try{
      const{firstName,lastName='',email,phone='',password}=req.body||{}
      if(!firstName||!email||!password) return res.status(400).json({ok:false,error:'firstName, email and password are required'})
      if(password.length<8) return res.status(400).json({ok:false,error:'Password must be at least 8 characters'})
      if(!/[A-Z]/.test(password)||!/[0-9]/.test(password)) return res.status(400).json({ok:false,error:'Password must contain at least one uppercase letter and one number'})
      if(typeof email!=='string'||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ok:false,error:'Invalid email address'})
      const{data,error}=await supabase.auth.signUp({ email: email.toLowerCase().trim(), password, options:{data:{firstName:String(firstName).slice(0,50),lastName:String(lastName).slice(0,50),phone:String(phone).slice(0,20)}} })
      if(error){
        // Anti-enumeration: "User already registered" returns identical success response
        // so attackers cannot discover which emails are registered
        const alreadyExists = error.status === 422 || /already registered/i.test(error.message||'')
        if(alreadyExists) return res.status(201).json({ ok:true, requiresVerification:true, message:'Check your email to verify your account before signing in.' })
        return res.status(400).json({ok:false,error:error.message})
      }
      // Supabase may require email verification before issuing a session
      const needsVerification = !data.session
      if(!needsVerification) setSession(req, res, data.session)
      res.status(201).json({
        ok:true,
        requiresVerification: needsVerification,
        message: needsVerification ? 'Check your email to verify your account before signing in.' : undefined,
        user: fmtUser(data.user)
      })
    }catch(e){ serverError(res, e) }
  })

  app.post('/api/auth/login', async(req,res)=>{
    try{
      const{email,password}=req.body||{}
      if(!email||!password) return res.status(400).json({ok:false,error:'Email and password are required'})
      const{data,error}=await supabase.auth.signInWithPassword({email,password})
      if(error) return res.status(401).json({ok:false,error:error.message})
      setSession(req, res, data.session)
      res.json({ok:true, user:fmtUser(data.user)})
    }catch(e){ serverError(res, e) }
  })

  app.get('/api/auth/me', async(req,res)=>{
    try{
      const user = await resolveUser(req,res)
      if(!user) return res.status(401).json({ok:false,error:'Not authenticated'})
      res.json({ok:true, user:fmtUser(user)})
    }catch(e){ serverError(res, e) }
  })

  // Exchange access+refresh tokens (from email confirmation hash) for httpOnly cookies.
  // Uses setSession which validates and rotates the refresh token (prevents replay).
  app.post('/api/auth/exchange', async(req,res)=>{
    const { access_token, refresh_token } = req.body || {}
    if(!access_token || !refresh_token) return res.status(400).json({ok:false,error:'Missing tokens'})
    try{
      const { data, error } = await supabase.auth.setSession({ access_token, refresh_token })
      if(error || !data?.session) return res.status(401).json({ok:false,error:'Invalid or expired token'})
      setSession(req, res, data.session)
      res.json({ok:true, user:fmtUser(data.user)})
    }catch(e){ serverError(res, e) }
  })

  // Backs the /verify page above — does the actual token_hash verification
  // server-to-server (Supabase's domain is never sent to the browser) and sets
  // the session cookie directly on success. Rate-limited via the /api/auth
  // prefix like every other auth endpoint, so this can't be brute-forced.
  app.post('/api/auth/verify', async(req,res)=>{
    try{
      const { token_hash, type } = req.body || {}
      if(!token_hash || !type || !_VALID_VERIFY_TYPES.has(type)) return res.status(400).json({ok:false,error:'Invalid verification request'})
      const { data, error } = await supabase.auth.verifyOtp({ token_hash, type })
      if(error || !data?.session) return res.status(401).json({ok:false,error:'This link has expired or was already used'})
      setSession(req, res, data.session)
      res.json({ok:true, user:fmtUser(data.user)})
    }catch(e){ serverError(res, e) }
  })

  // Silent refresh — called by client pages to renew access token using the httpOnly refresh cookie.
  // Rotates the refresh token on each use so stolen refresh tokens expire after one use.
  app.post('/api/auth/refresh', async(req,res)=>{
    const refresh = req.cookies?.[COOKIE_REFRESH]
    if(!refresh) return res.status(401).json({ok:false,error:'No refresh token'})
    try{
      const { data, error } = await supabase.auth.refreshSession({ refresh_token: refresh })
      if(error || !data?.session){ clearSession(res); return res.status(401).json({ok:false,error:'Session expired — please log in again'}) }
      setSession(req, res, data.session)
      res.json({ok:true, user:fmtUser(data.user)})
    }catch(e){ serverError(res, e) }
  })

  app.post('/api/auth/logout', async(req,res)=>{
    const access = req.cookies?.[COOKIE_ACCESS]
    if(access){ try{ await supabase.auth.admin.signOut(access,'local') }catch(e){} }
    clearSession(res)
    res.json({ok:true})
  })

  app.patch('/api/auth/profile', async(req,res)=>{
    try{
      const user = await resolveUser(req,res)
      if(!user) return res.status(401).json({ok:false,error:'Not authenticated'})
      const{firstName,lastName,phone}=req.body||{}
      const meta={...user.user_metadata}
      if(firstName!==undefined) meta.firstName=String(firstName).slice(0,50)
      if(lastName!==undefined)  meta.lastName=String(lastName).slice(0,50)
      if(phone!==undefined)     meta.phone=String(phone).slice(0,20)
      const{data,error}=await supabase.auth.admin.updateUserById(user.id,{user_metadata:meta})
      if(error) return res.status(500).json({ok:false,error:error.message})
      res.json({ok:true, user:fmtUser(data.user)})
    }catch(e){ serverError(res, e) }
  })


  // Password reset — step 1: email a recovery link. Always answers the same way so
  // the response can't be used to discover which emails have accounts.
  app.post('/api/auth/forgot', async(req,res)=>{
    try{
      const email=String(req.body?.email||'').toLowerCase().trim()
      if(!_EMAIL_RE.test(email)) return res.status(400).json({ok:false,error:'Enter a valid email address'})
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: (process.env.PUBLIC_SITE_URL || 'https://pheran.ng') + '/verify' })
      if(error && !/not found|no user/i.test(error.message||'')) console.warn('[auth] reset email failed:', error.message)
      res.json({ok:true, message:'If an account exists for that email, a reset link is on its way.'})
    }catch(e){ res.status(500).json({ok:false,error:'Could not send the reset email. Please try again.'}) }
  })

  // Password reset — step 2: the recovery link (via /verify) signs the user in;
  // this sets the new password for that signed-in user.
  app.post('/api/auth/update-password', async(req,res)=>{
    try{
      const user = await resolveUser(req,res)
      if(!user) return res.status(401).json({ok:false,error:'Your reset link has expired. Request a new one.'})
      const pwErr=_pwError(req.body?.password)
      if(pwErr) return res.status(400).json({ok:false,error:pwErr})
      const { error } = await supabase.auth.admin.updateUserById(user.id,{password:req.body.password})
      if(error) return res.status(500).json({ok:false,error:error.message})
      res.json({ok:true})
    }catch(e){ serverError(res, e) }
  })

} else {
  // ── Fallback: bcrypt + users.json ────────────────────────────────────────
  console.log('[auth] Supabase not configured — using local users.json')
  const USERS_PATH = path.join(__dirname,'..','users.json')
  function loadUsers(){ try{ return JSON.parse(fs.readFileSync(USERS_PATH,'utf8')||'[]') }catch(e){ return [] } }
  function saveUsersList(u){ fs.writeFileSync(USERS_PATH,JSON.stringify(u,null,2),'utf8') }

  try{
    const bcrypt=require('bcryptjs'), jwt=require('jsonwebtoken')
    const sign=(u)=>jwt.sign({id:u.id,email:u.email},JWT_SECRET,{expiresIn:'30d',algorithm:'HS256'})
    const verify=(t)=>{ try{ return jwt.verify(t,JWT_SECRET,{algorithms:['HS256']}) }catch(e){ return null } }
    const co={...COOKIE_BASE, maxAge:30*24*60*60*1000}
    const safe=(u)=>{ const{passwordHash,...r}=u; return r }

    app.post('/api/auth/register', async(req,res)=>{
      try{
        const{firstName,lastName='',email,phone='',password}=req.body||{}
        if(!firstName||!email||!password) return res.status(400).json({ok:false,error:'firstName, email and password are required'})
        if(password.length<8) return res.status(400).json({ok:false,error:'Password must be at least 8 characters'})
        const users=loadUsers()
        if(users.find(u=>u.email===email)) return res.status(409).json({ok:false,error:'An account with that email already exists'})
        const user={id:'usr_'+Date.now(),firstName,lastName,email,phone,passwordHash:await bcrypt.hash(password,12),createdAt:new Date().toISOString()}
        saveUsersList([...users,user])
        res.cookie(COOKIE_ACCESS,sign(user),co)
        res.status(201).json({ok:true,user:safe(user)})
      }catch(e){ serverError(res, e) }
    })
    app.post('/api/auth/login', async(req,res)=>{
      try{
        const{email,password}=req.body||{}
        if(!email||!password) return res.status(400).json({ok:false,error:'Email and password are required'})
        const user=loadUsers().find(u=>u.email===email)
        if(!user) return res.status(401).json({ok:false,error:'No account found with that email'})
        if(!(await bcrypt.compare(password,user.passwordHash))) return res.status(401).json({ok:false,error:'Incorrect password'})
        res.cookie(COOKIE_ACCESS,sign(user),co)
        res.json({ok:true,user:safe(user)})
      }catch(e){ serverError(res, e) }
    })
    app.get('/api/auth/me',(req,res)=>{
      try{
        const p=verify(req.cookies?.[COOKIE_ACCESS])
        if(!p) return res.status(401).json({ok:false,error:'Not authenticated'})
        const user=loadUsers().find(u=>u.id===p.id)
        if(!user) return res.status(401).json({ok:false,error:'Account not found'})
        res.json({ok:true,user:safe(user)})
      }catch(e){ serverError(res, e) }
    })
    app.post('/api/auth/logout',(_req,res)=>{ res.clearCookie(COOKIE_ACCESS,{path:'/'}); res.json({ok:true}) })
    // Local fallback has no email service: accept the request without revealing anything.
    app.post('/api/auth/forgot',(req,res)=>{
      const email=String(req.body?.email||'').toLowerCase().trim()
      if(!_EMAIL_RE.test(email)) return res.status(400).json({ok:false,error:'Enter a valid email address'})
      res.json({ok:true, message:'If an account exists for that email, a reset link is on its way.'})
    })
    app.post('/api/auth/update-password', async(req,res)=>{
      try{
        const p=verify(req.cookies?.[COOKIE_ACCESS])
        if(!p) return res.status(401).json({ok:false,error:'Not authenticated'})
        const pwErr=_pwError(req.body?.password)
        if(pwErr) return res.status(400).json({ok:false,error:pwErr})
        const users=loadUsers(), idx=users.findIndex(u=>u.id===p.id)
        if(idx<0) return res.status(404).json({ok:false,error:'User not found'})
        users[idx].passwordHash=await bcrypt.hash(req.body.password,10)
        saveUsersList(users)
        res.json({ok:true})
      }catch(e){ serverError(res, e) }
    })
    app.patch('/api/auth/profile',(req,res)=>{
      try{
        const p=verify(req.cookies?.[COOKIE_ACCESS])
        if(!p) return res.status(401).json({ok:false,error:'Not authenticated'})
        const users=loadUsers(), idx=users.findIndex(u=>u.id===p.id)
        if(idx<0) return res.status(404).json({ok:false,error:'User not found'})
        const _lens={firstName:50,lastName:50,phone:20}
        ;['firstName','lastName','phone'].forEach(k=>{ if(req.body[k]!==undefined) users[idx][k]=String(req.body[k]).slice(0,_lens[k]) })
        saveUsersList(users)
        res.json({ok:true,user:safe(users[idx])})
      }catch(e){ serverError(res, e) }
    })
  }catch(e){
    const err=(_,res)=>res.status(501).json({ok:false,error:'Auth unavailable'})
    ;['/api/auth/register','/api/auth/login','/api/auth/logout'].forEach(r=>app.post(r,err))
    app.get('/api/auth/me',err); app.patch('/api/auth/profile',err)
  }
}

// ─── Custom Order Config (admin-editable garments/fabrics/delivery) ───────────
const DEFAULT_CUSTOM_CONFIG = {
  garments: [
    { key:'dress', icon:'👗', label:'Dress', basePrice:35000 },
    { key:'blouse', icon:'👚', label:'Blouse', basePrice:22000 },
    { key:'trousers', icon:'👖', label:'Trousers', basePrice:24000 },
    { key:'skirt', icon:'🩱', label:'Skirt', basePrice:19000 },
    { key:'suit', icon:'🧥', label:'Co-ord Set', basePrice:65000 },
    { key:'gown', icon:'💃', label:'Evening Gown', basePrice:85000 }
  ],
  fabrics: [
    { key:'silk', icon:'🌟', label:'Silk Blend', priceAdd:8000 },
    { key:'linen', icon:'🍃', label:'Linen', priceAdd:3000 },
    { key:'cotton', icon:'☁️', label:'Cotton', priceAdd:2000 },
    { key:'ankara', icon:'🎨', label:'Ankara Print', priceAdd:4000 },
    { key:'aso-oke', icon:'👑', label:'Aso-oke', priceAdd:12000 },
    { key:'wool', icon:'🧶', label:'Wool Blend', priceAdd:7000 }
  ],
  delivery: {
    standardDays:'10–14 business days',
    standardDesc:'Our recommended timeframe for exceptional quality',
    standardLabel:'Standard',
    rushDays:'5–7 business days',
    rushDesc:'Priority handling by our lead tailors',
    rushLabel:'Rush',
    rushPercent:40
  }
}

function stripTags(str){
  return String(str==null?'':str).replace(/<[^>]*>/g,'').trim()
}

function sanitizeCustomConfig(body){
  const errors = []
  const garments = Array.isArray(body?.garments) ? body.garments : []
  const fabrics = Array.isArray(body?.fabrics) ? body.fabrics : []
  const delivery = (body && typeof body.delivery === 'object' && body.delivery) ? body.delivery : {}

  const seenGarmentKeys = new Set()
  const cleanGarments = garments.map((g, i) => {
    const key = stripTags(g?.key).toLowerCase().replace(/[^a-z0-9-]/g,'')
    const label = stripTags(g?.label).slice(0,60)
    const icon = stripTags(g?.icon).slice(0,8)
    const basePrice = Number(g?.basePrice)
    if(!key) errors.push(`Garment #${i+1}: missing key`)
    if(!label) errors.push(`Garment #${i+1}: missing label`)
    if(!Number.isFinite(basePrice) || basePrice < 0) errors.push(`Garment #${i+1}: invalid price`)
    if(key && seenGarmentKeys.has(key)) errors.push(`Garment #${i+1}: duplicate key "${key}"`)
    seenGarmentKeys.add(key)
    return { key, label, icon, basePrice: Number.isFinite(basePrice) ? Math.round(basePrice) : 0 }
  }).filter(g => g.key && g.label)

  const seenFabricKeys = new Set()
  const cleanFabrics = fabrics.map((f, i) => {
    const key = stripTags(f?.key).toLowerCase().replace(/[^a-z0-9-]/g,'')
    const label = stripTags(f?.label).slice(0,60)
    const icon = stripTags(f?.icon).slice(0,8)
    const priceAdd = Number(f?.priceAdd)
    if(!key) errors.push(`Fabric #${i+1}: missing key`)
    if(!label) errors.push(`Fabric #${i+1}: missing label`)
    if(!Number.isFinite(priceAdd) || priceAdd < 0) errors.push(`Fabric #${i+1}: invalid price`)
    if(key && seenFabricKeys.has(key)) errors.push(`Fabric #${i+1}: duplicate key "${key}"`)
    seenFabricKeys.add(key)
    return { key, label, icon, priceAdd: Number.isFinite(priceAdd) ? Math.round(priceAdd) : 0 }
  }).filter(f => f.key && f.label)

  const rushPercent = Number(delivery.rushPercent)
  const cleanDelivery = {
    standardDays: stripTags(delivery.standardDays).slice(0,60) || DEFAULT_CUSTOM_CONFIG.delivery.standardDays,
    standardDesc: stripTags(delivery.standardDesc).slice(0,200) || DEFAULT_CUSTOM_CONFIG.delivery.standardDesc,
    standardLabel: stripTags(delivery.standardLabel).slice(0,30) || DEFAULT_CUSTOM_CONFIG.delivery.standardLabel,
    rushDays: stripTags(delivery.rushDays).slice(0,60) || DEFAULT_CUSTOM_CONFIG.delivery.rushDays,
    rushDesc: stripTags(delivery.rushDesc).slice(0,200) || DEFAULT_CUSTOM_CONFIG.delivery.rushDesc,
    rushLabel: stripTags(delivery.rushLabel).slice(0,30) || DEFAULT_CUSTOM_CONFIG.delivery.rushLabel,
    rushPercent: Number.isFinite(rushPercent) && rushPercent >= 0 && rushPercent <= 500 ? Math.round(rushPercent) : DEFAULT_CUSTOM_CONFIG.delivery.rushPercent
  }

  if(!cleanGarments.length) errors.push('At least one garment type is required')
  if(!cleanFabrics.length) errors.push('At least one fabric type is required')

  return { garments: cleanGarments, fabrics: cleanFabrics, delivery: cleanDelivery, errors }
}

// Shared by the public GET endpoint below and by server-side order-price
// validation, so both always agree on the current garment/fabric/rush prices.
async function getCustomConfig() {
  if (supabase) {
    try {
      const { data, error } = await supabase.from('custom_config').select('*').eq('id',1).single()
      if (!error && data) {
        return { garments: data.garments||DEFAULT_CUSTOM_CONFIG.garments, fabrics: data.fabrics||DEFAULT_CUSTOM_CONFIG.fabrics, delivery: data.delivery||DEFAULT_CUSTOM_CONFIG.delivery }
      }
    } catch(e) { /* fall through to default */ }
  }
  return DEFAULT_CUSTOM_CONFIG
}

app.get('/api/custom-config', async (_req, res) => {
  const cfg = await getCustomConfig()
  res.json({ ok:true, ...cfg })
})

app.post('/api/custom-config', requireAdminAuth, async (req, res) => {
  try{
    const { garments, fabrics, delivery, errors } = sanitizeCustomConfig(req.body)
    if(errors.length) return res.status(400).json({ ok:false, error: errors.join('; ') })
    if(!supabase) return res.status(501).json({ ok:false, error:'Supabase not configured' })
    const { data, error } = await supabase.from('custom_config').upsert({ id:1, garments, fabrics, delivery, updated_at:new Date().toISOString() }).select().single()
    if(error) return res.status(500).json({ ok:false, error:error.message })
    res.json({ ok:true, garments:data.garments, fabrics:data.fabrics, delivery:data.delivery })
  }catch(e){
    serverError(res, e)
  }
})

// Proxy-chain diagnostic — confirms TRUST_PROXY_HOPS is correct for the current
// deployment. Every rate limit in this file keys on `resolved`, so if that shows
// a proxy address instead of your real IP the limits are shared site-wide (too
// few hops); if it echoes a value you injected into x-forwarded-for, they're
// bypassable (too many hops). Admin-only: it reflects request headers back.
app.get('/api/health-ip', requireAdminAuth, (req,res)=>{
  res.json({
    ok: true,
    resolved: clientIp(req),
    trustProxyHops: Number(process.env.TRUST_PROXY_HOPS) || 1,
    socketAddress: req.socket?.remoteAddress || null,
    xForwardedFor: req.headers['x-forwarded-for'] || null,
  })
})

// Health check
app.get('/api/health', (req,res)=>{
  try{
    const products = loadData()
    res.json({ ok:true, uptime: process.uptime(), products: products.length, cacheSize: PRODUCT_CACHE.size, ts: Date.now() })
  }catch(e){ serverError(res, e) }
})

// 404 — registered after every route/static handler above, so anything that
// reaches here genuinely doesn't exist. API callers get JSON; everyone else
// gets the branded page instead of Express's bare "Cannot GET /..." default.
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'Not found' })
  sendSitePage(res, '404.html', 404)
})

// Reports anything that reaches Express's error-handling chain to Sentry, then
// passes it on to our own handler below to format the response. Most routes in
// this file catch their own errors and never reach here — see the explicit
// Sentry.captureException calls at the handful of business-critical call sites
// (order creation, payment/status updates) for those.
if (process.env.SENTRY_DSN) Sentry.setupExpressErrorHandler(app)

// Catch-all error handler — never leak stack traces / internals to clients
app.use((err, req, res, _next) => {
  console.error('[unhandled]', err)
  if (res.headersSent) return
  // Body-parser errors are the client's fault: say so instead of "Internal server error".
  if (err.type === 'entity.parse.failed') return res.status(400).json({ ok: false, error: 'Invalid request body' })
  if (err.type === 'entity.too.large') return res.status(413).json({ ok: false, error: 'Request too large' })
  reportError(err)
  res.status(err.status || 500).json({ ok: false, error: 'Internal server error' })
})

const PORT = process.env.PORT || 4000
Promise.all([syncFromSupabase(), ensureStorageBucket(), refreshSite()]).then(()=>{
  app.listen(PORT, ()=> {
    console.log('PHERAN mock server running on port', PORT)
    setTimeout(() => prewarmImages(loadData()).catch(e => console.warn('[img] prewarm failed:', e.message)), 2000)
  })
})
