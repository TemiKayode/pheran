# PHERAN — Premium Nigerian Fashion Storefront
<img width="931" height="403" alt="image" src="https://github.com/user-attachments/assets/550f2e34-8ca4-4887-9b10-643efc890f0f" />

A full-storefront e-commerce prototype for **PHERAN**, a luxury Nigerian fashion label based in Ibadan. Handcrafted gowns, co-ord sets, and bespoke pieces for the modern African woman.

---

## What's inside

| Area | Detail |
|------|--------|
| **14 HTML pages** | Homepage, shop, product detail, cart, checkout, order confirmation, account, gallery, custom orders, about, admin, support, policies |
| **Hero Carousel** | 3-video crossfade carousel with 10 s auto-advance, animated progress dots, and per-slide text animation |
| **Product catalogue** | 6 products in `data.json` with images, video, sizes, colours, fabric, ratings |
| **Production auth** | bcrypt password hashing · JWT in httpOnly cookies · register / login / me / logout / profile routes |
| **Admin panel** | Full product management — add, edit, delete, image upload |
| **Mock API server** | Express.js on port 4000 — products, search, facets, cart, orders, session tracking |
| **Mobile nav** | Slide-out hamburger drawer on every page |
| **PWA** | Web app manifest + service worker |

---

## Quick start

**Prerequisites:** [Node.js](https://nodejs.org) 18+

```bash
# 1. Install server dependencies
cd mvp/mock-server
npm install

# 2. Start the server
npm start
# → Running on http://localhost:4000

# 3. Open the site
# http://localhost:4000/mvp/homepage.html
```

---

## Pages

| URL | Page |
|-----|------|
| `/mvp/homepage.html` | Landing — video carousel, collections, editorial |
| `/mvp/category.html` | Shop — product grid with filters + facets |
| `/mvp/product.html?id=<id>` | Product detail — images, video, size picker, cart |
| `/mvp/cart.html` | Shopping cart |
| `/mvp/checkout.html` | Checkout flow |
| `/mvp/confirmation.html` | Order confirmed |
| `/mvp/account.html` | Sign in · Sign up · Dashboard · Orders · Wishlist |
| `/mvp/gallery.html` | Lookbook gallery + video lightbox |
| `/mvp/about.html` | Brand story + founder |
| `/mvp/custom.html` | Bespoke / made-to-order form |
| `/mvp/support.html` | Help & FAQs |
| `/mvp/admin/` | Admin panel — product management |

---

## Design system

The storefront uses one design system ("quiet luxury": plum + gold). Every customer page loads the same four files, in this order:

| File | What lives there |
|---|---|
| `css/tokens.css` | Colours, type scale, spacing, motion. Also maps old variable names (`--purple-main`, …) to the new palette. |
| `css/base.css` | Reset, typography, `.container`, eyebrows, focus styles, scroll-reveal. |
| `css/components.css` | Header, menu drawer, search, cart drawer, buttons, forms, product cards, chips, accordions, modals, footer, mobile tab bar. |
| `css/pages.css` | Page-specific layouts (home, shop, product, cart, checkout, account, bespoke, gallery, about, support, policies, guides, 404). |

Rules of thumb:
- Use tokens, never raw hex values or inline `style=""` (only JS-toggled `display:none` is allowed inline).
- Gold text on light backgrounds is `--gold-text`; on dark backgrounds is `--gold`. Dark sections set this automatically.
- Logo files are SVGs traced from the original `logo.jpeg`: `logo-cream.svg` (dark backgrounds), `logo-purple.svg` (light), `logo-gold.svg` (accents and the missing-image placeholder).
- Every component and its states, plus a live contrast table, are on `/styleguide.html` (not linked, `noindex`).
- Product photos from Supabase go through `/img?w=<width>&u=<url>`, which resizes them with sharp and returns AVIF/WebP. Use `imgAttrs()` / `setImg()` in `script.js` for new product images. The server prepares each main photo after start-up (`IMG_PREWARM=0` turns this off).
- Hero video: `mvp/media/hero.{webm,mp4}` plays on desktop only; phones get `hero-poster.*`.
- Bump the `?v=` query on the CSS/JS links when changing those files.
- The admin panel keeps its own stylesheet (`mvp/admin/admin.css`).

## Auth API

All routes on `localhost:4000`:

| Method | Route | Action |
|--------|-------|--------|
| `POST` | `/api/auth/register` | Create account (bcrypt hash, JWT cookie) |
| `POST` | `/api/auth/login` | Sign in, receive 30-day cookie |
| `GET` | `/api/auth/me` | Return current user from cookie |
| `POST` | `/api/auth/logout` | Clear cookie |
| `PATCH` | `/api/auth/profile` | Update name / phone |

Users are stored in `mvp/users.json` (gitignored — never committed).

---

## Project structure

```
Pheran/
├── mvp/
│   ├── homepage.html … support.html   14 pages
│   ├── styles.css                     Base styles
│   ├── styles-upgrade.css             Luxury UI layer + CSS variables
│   ├── mobile-menu.js                 Hamburger drawer (injected on every page)
│   ├── script.js                      Page logic, cart, wishlist, search
│   ├── icons.js                       Inline SVG library
│   ├── data.json                      Product catalogue
│   ├── img-*.jpg  owner.jpg           Product photos + founder image
│   ├── admin/                         Admin panel
│   └── mock-server/
│       ├── server.js                  Express API
│       └── package.json
├── css/
│   └── variables.css                  Design tokens (colours, fonts, spacing)
├── videos/                            6 product + hero videos
├── manifest.json                      PWA manifest
└── sw.js                              Service worker
```

---

## Tech stack

- **Frontend** — Vanilla HTML / CSS / JS, no framework
- **Server** — Node.js · Express 4 · multer (image upload)
- **Auth** — bcryptjs · jsonwebtoken · cookie-parser
- **Data** — JSON flat files (`data.json`, `users.json`)
- **Fonts** — Cormorant Garamond · DM Sans · Playfair Display (Google Fonts)

---

## Roadmap

- [ ] Migrate products + orders to Supabase (PostgreSQL)
- [ ] Replace file-based auth with Supabase Auth
- [ ] Paystack payment integration
- [ ] Deploy to Railway + custom domain (pheran.ng via Cloudflare)

---

© 2026 PHERAN. All rights reserved.
