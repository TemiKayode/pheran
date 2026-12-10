// ─── Currency ─────────────────────────────────────────────────────────────────
function formatCurrency(value){
  return new Intl.NumberFormat('en-NG',{style:'currency',currency:'NGN',maximumFractionDigits:0}).format(Number(value||0))
}

// ─── XSS guard ────────────────────────────────────────────────────────────────
function escapeHtml(str){
  return String(str??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
}
const esc = escapeHtml

// ─── Responsive images ────────────────────────────────────────────────────────
// Supabase product photos go through the server's /img route, which resizes
// them and returns AVIF/WebP. Other images (local files) are used as they are.
// data-full keeps the original URL for zoom and for the broken-image fallback.
const _SUPA_IMG_RE=/^https:\/\/[a-z0-9]{20}\.supabase\.co\/storage\/v1\/object\/public\//
const _IMG_WIDTHS=[320,480,640,800,1200]
function imgUrl(u,w){ return u&&_SUPA_IMG_RE.test(u) ? '/img?w='+w+'&u='+encodeURIComponent(u) : (u||'') }
function imgSrcset(u){ return u&&_SUPA_IMG_RE.test(u) ? _IMG_WIDTHS.map(w=>imgUrl(u,w)+' '+w+'w').join(', ') : '' }
function imgAttrs(u,sizes,w){
  const ss=imgSrcset(u)
  return 'src="'+esc(imgUrl(u,w||640))+'"'+(ss?' srcset="'+esc(ss)+'" sizes="'+esc(sizes)+'" data-full="'+esc(u)+'"':'')
}
function setImg(img,u,sizes,w){
  const ss=imgSrcset(u)
  if(ss){ img.srcset=ss; img.sizes=sizes; img.dataset.full=u } else { img.removeAttribute('srcset'); delete img.dataset.full }
  img.src=imgUrl(u,w||640)
}

// ─── Data ──────────────────────────────────────────────────────────────────────
// Fetch from the API first so IDs always match what the server/Supabase returns.
// Falls back to the local data.json when the server is unreachable.
async function loadData(){
  try{
    const res = await fetch('/api/products?perPage=200')
    if(!res.ok) throw new Error('API '+res.status)
    const data = await res.json()
    if(Array.isArray(data.products) && data.products.length) return data.products
    throw new Error('Empty API response')
  }catch(e){
    try{
      const res = await fetch('data.json')
      const data = await res.json()
      return data.products || []
    }catch(e2){
      console.warn('Could not load products',e2)
      return []
    }
  }
}

// ─── Session tracking (module-scope) ──────────────────────────────────────────
const USER_ID = (()=>{
  try{
    let id = localStorage.getItem('pheran_uid')
    if(!id){id='uid_'+Math.random().toString(36).slice(2);localStorage.setItem('pheran_uid',id)}
    return id
  }catch(e){return 'uid_anon'}
})()
const sessionBuffer = []
let sessionFlushTimer = null
function enqueueSessionEvents(events){
  sessionBuffer.push(...events)
  if(sessionFlushTimer) clearTimeout(sessionFlushTimer)
  sessionFlushTimer = setTimeout(()=>{ flushSessionBuffer() },2000)
}
async function flushSessionBuffer(){
  if(sessionFlushTimer){clearTimeout(sessionFlushTimer);sessionFlushTimer=null}
  if(!sessionBuffer.length) return
  const payloadEvents = sessionBuffer.splice(0,sessionBuffer.length)
  const payload = {userId:USER_ID,ts:Date.now(),events:payloadEvents}
  try{
    if('sendBeacon' in navigator){
      navigator.sendBeacon('/api/session',JSON.stringify(payload))
    }else{
      await fetch('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),keepalive:true})
    }
  }catch(e){}
}
function sendSessionEvent(items){
  try{
    const now = Date.now()
    const events = (items||[]).map(it=>typeof it==='string'?{id:it,type:'view',ts:now}:Object.assign({ts:now},it))
    enqueueSessionEvents(events)
  }catch(e){}
}
window.addEventListener('beforeunload',()=>{try{flushSessionBuffer()}catch(e){}})

// ─── Cart ──────────────────────────────────────────────────────────────────────
function getCart(){
  try{
    const raw=JSON.parse(localStorage.getItem('pheran_cart')||'[]')
    return Array.isArray(raw)?raw.filter(i=>i&&typeof i==='object'&&typeof i.key==='string'&&typeof i.title==='string'):[]
  }catch(e){return[]}
}
function saveCart(cart){
  localStorage.setItem('pheran_cart',JSON.stringify(cart))
  updateCartBadge()
  renderCartDrawer()
}
function cartAdd(product,size,color,qty){
  qty = Number(qty)||1
  const cart = getCart()
  const key = `${product.id}|${size}|${color}`
  const existing = cart.find(i=>i.key===key)
  if(existing){existing.qty += qty}
  else{cart.push({key,id:product.id,title:product.title,price:product.price,image:product.images[0],size,color,qty})}
  saveCart(cart)
  if(typeof gtag==='function') gtag('event','add_to_cart',{
    currency:'NGN', value:product.price*qty,
    items:[{item_id:product.id,item_name:product.title,item_category:product.category,price:product.price,quantity:qty}]
  })
}
function cartRemove(key){
  saveCart(getCart().filter(i=>i.key!==key))
}
function cartSetQty(key,qty){
  const cart = getCart()
  const item = cart.find(i=>i.key===key)
  if(item){
    if(qty<1){cartRemove(key);return}
    item.qty = qty
    saveCart(cart)
  }
}
function cartTotal(cart){
  return cart.reduce((s,i)=>s+i.price*i.qty,0)
}
function cartCount(cart){
  return cart.reduce((s,i)=>s+i.qty,0)
}
function updateCartBadge(){
  const count = cartCount(getCart())
  document.querySelectorAll('#cart-count-badge,.cart-count').forEach(el=>{
    el.textContent = count
    el.style.display = count>0?'inline-flex':'none'
  })
  document.querySelectorAll('#cart-drawer-count').forEach(el=>el.textContent=count)
}
function renderCartDrawer(){
  const body = document.getElementById('cart-drawer-body')
  const footer = document.getElementById('cart-drawer-footer')
  if(!body) return
  const cart = getCart()
  if(!cart.length){
    const bagIcon = typeof ICONS!=='undefined'?ICONS.bag:'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round"><path d="M15.75 10.5V6a3.75 3.75 0 0 0-7.5 0v4.5M3.375 7.5h17.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125H3.375A1.125 1.125 0 0 1 2.25 19.875V8.625c0-.621.504-1.125 1.125-1.125Z"/></svg>'
    body.innerHTML = `<div class="cart-empty-msg">${bagIcon}<p>Your bag is empty</p><a href="/shop">Start shopping</a></div>`
    if(footer) footer.innerHTML=''
    return
  }
  body.innerHTML = cart.map(item=>`
    <div class="cart-item" data-key="${esc(item.key)}">
      <img ${imgAttrs(item.image||'','96px',320)} alt="${esc(item.title)}" loading="lazy">
      <div class="cart-item-info">
        <div class="cart-item-title">${esc(item.title)}</div>
        <div class="cart-item-meta">${esc(item.color||'')} ${item.size?'· '+esc(item.size):''}</div>
        <div class="cart-item-controls">
          <button class="cart-qty-btn" data-action="dec" data-key="${esc(item.key)}">−</button>
          <span class="cart-item-qty">${item.qty}</span>
          <button class="cart-qty-btn" data-action="inc" data-key="${esc(item.key)}">+</button>
          <button class="cart-item-remove" data-key="${esc(item.key)}">Remove</button>
        </div>
      </div>
      <div class="cart-item-price">${formatCurrency(item.price*item.qty)}</div>
    </div>`).join('')
  body.querySelectorAll('.cart-qty-btn').forEach(btn=>{
    btn.addEventListener('click',()=>{
      const k=btn.dataset.key, item=getCart().find(i=>i.key===k)
      if(!item) return
      cartSetQty(k, item.qty + (btn.dataset.action==='inc'?1:-1))
    })
  })
  body.querySelectorAll('.cart-item-remove').forEach(btn=>{
    btn.addEventListener('click',()=>cartRemove(btn.dataset.key))
  })
  const total = cartTotal(cart)
  const D=(window.PHERAN_SITE&&window.PHERAN_SITE.delivery)||{standard:{fee:1500},express:{fee:3500},freeOver:100000} // set in admin → Site content
  const free = D.freeOver>0&&total>=D.freeOver, shipping = free?0:D.standard.fee
  if(footer) footer.innerHTML=`
    <div class="cart-summary-row"><span>Subtotal</span><span>${formatCurrency(total)}</span></div>
    <div class="cart-summary-row"><span>Shipping</span><span>${shipping===0?'Free':formatCurrency(shipping)}</span></div>
    ${D.freeOver>0&&!free?`<div class="cart-free-note">Add ${formatCurrency(D.freeOver-total)} more for free delivery</div>`:''}
    <div class="cart-summary-row total"><span>Total</span><span>${formatCurrency(total+shipping)}</span></div>
    <a class="cart-checkout-btn" href="/checkout">Checkout</a>
    <a class="cart-view-full" href="/cart">View full bag</a>
    <div class="cart-trust"><span>${typeof ICONS!=='undefined'?ICONS.shield:'🔒'} Secure</span><span>${typeof ICONS!=='undefined'?ICONS.refresh:'↩'} Returns</span><span>${typeof ICONS!=='undefined'?ICONS.truck:'🚚'} Delivery</span></div>`
}
function openCartDrawer(){
  document.getElementById('cart-overlay')?.classList.add('open')
  document.getElementById('cart-drawer')?.classList.add('open')
  setTimeout(()=>document.getElementById('cart-drawer-close')?.focus(),60)
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.getElementById('cart-drawer')?.classList.contains('open')) closeCartDrawer()})
function closeCartDrawer(){
  document.getElementById('cart-overlay')?.classList.remove('open')
  document.getElementById('cart-drawer')?.classList.remove('open')
}
function initCartDrawer(){
  document.getElementById('cart-overlay')?.addEventListener('click',closeCartDrawer)
  document.getElementById('cart-drawer-close')?.addEventListener('click',closeCartDrawer)
  document.getElementById('cart-btn')?.addEventListener('click',e=>{if(document.getElementById('cart-drawer')){e.preventDefault();openCartDrawer()}})
  document.getElementById('mobile-cart-btn')?.addEventListener('click',e=>{if(document.getElementById('cart-drawer')&&!/\/cart$/.test(location.pathname)){e.preventDefault();openCartDrawer()}})
  renderCartDrawer()
  updateCartBadge()
}

// ─── Wishlist ──────────────────────────────────────────────────────────────────
function getWishlist(){
  try{
    const raw=JSON.parse(localStorage.getItem('pheran_wishlist')||'[]')
    return Array.isArray(raw)?raw.filter(i=>typeof i==='string'):[]
  }catch(e){return[]}
}
function toggleWishlist(id){
  const list = getWishlist()
  const idx = list.indexOf(id)
  if(idx>=0) list.splice(idx,1)
  else list.push(id)
  localStorage.setItem('pheran_wishlist',JSON.stringify(list))
  return idx<0
}

// ─── Search overlay ────────────────────────────────────────────────────────────
function initSearch(products){
  const overlay = document.getElementById('search-overlay')
  const input = document.getElementById('search-input')
  const resultsEl = document.getElementById('search-results')
  const openBtn = document.getElementById('search-btn')
  const closeBtn = document.getElementById('search-close')
  if(!overlay) return
  function openSearch(){overlay.classList.add('open');setTimeout(()=>input?.focus(),80)}
  function closeSearch(){overlay.classList.remove('open');if(input) input.value='';if(resultsEl) resultsEl.innerHTML=''}
  openBtn?.addEventListener('click',e=>{e.preventDefault();openSearch()})
  closeBtn?.addEventListener('click',closeSearch)
  overlay.addEventListener('click',e=>{if(e.target===overlay) closeSearch()})
  document.addEventListener('keydown',e=>{if(e.key==='Escape') closeSearch()})
  let searchTimer = null
  input?.addEventListener('input',()=>{
    clearTimeout(searchTimer)
    searchTimer = setTimeout(()=>{
      const q = (input.value||'').trim().toLowerCase()
      if(!q){resultsEl.innerHTML='';return}
      const hits = products.filter(p=>
        p.title.toLowerCase().includes(q)||
        p.category.toLowerCase().includes(q)||
        (p.fabric||'').toLowerCase().includes(q)||
        (p.description||'').toLowerCase().includes(q)
      ).slice(0,8)
      if(!hits.length){
        resultsEl.innerHTML='<div class="search-empty">No results found — try a different search.</div>'
        return
      }
      resultsEl.innerHTML = hits.map(p=>`
        <div class="search-result-item" data-id="${esc(p.id)}" tabindex="0">
          <img ${imgAttrs(p.images[0]||'','96px',320)} alt="${esc(p.title)}" loading="lazy">
          <div class="search-result-meta">
            <strong>${esc(p.title)}</strong>
            <span>${esc(p.category)} · ${formatCurrency(p.price)}</span>
          </div>
        </div>`).join('') +
        `<a class="search-see-all" href="/shop">See all products →</a>`
      resultsEl.querySelectorAll('.search-result-item').forEach(el=>{
        const go=()=>{closeSearch();window.location.href='/product?id='+el.dataset.id}
        el.addEventListener('click',go)
        el.addEventListener('keydown',e=>{if(e.key==='Enter') go()})
      })
    },200)
  })
}

// ─── PWA ───────────────────────────────────────────────────────────────────────
let deferredPrompt = null
function initPWA(){
  // No service worker is registered here on purpose — see kill-sw.js, which
  // actively unregisters any that exist. The last one (sw.js) cached opaque
  // 206 Partial Content responses via Cache.put(), which throws, and that
  // broke admin image uploads (this was live and self-reinflicted: this
  // function used to re-register the very sw.js kill-sw.js had just removed,
  // on every single page load).
  window.addEventListener('beforeinstallprompt',e=>{
    e.preventDefault()
    deferredPrompt = e
    const banner = document.getElementById('pwa-banner')
    if(banner && !localStorage.getItem('pwa_dismissed')){
      // Wait until the visitor has scrolled past the hero so the banner never covers the main CTAs
      const reveal=()=>{if(window.scrollY>window.innerHeight*0.9){banner.classList.add('show');window.removeEventListener('scroll',reveal)}}
      window.addEventListener('scroll',reveal,{passive:true})
    }
  })
  document.getElementById('pwa-install-btn')?.addEventListener('click',async ()=>{
    if(!deferredPrompt) return
    deferredPrompt.prompt()
    const {outcome} = await deferredPrompt.userChoice
    if(outcome==='accepted') document.getElementById('pwa-banner')?.classList.remove('show')
    deferredPrompt = null
  })
  document.getElementById('pwa-dismiss')?.addEventListener('click',()=>{
    localStorage.setItem('pwa_dismissed','1')
    document.getElementById('pwa-banner')?.classList.remove('show')
  })
}

// ─── Bestsellers ───────────────────────────────────────────────────────────────
function renderBestsellers(products){
  const container = document.getElementById('bestsellers')
  if(!container) return
  container.innerHTML=''
  const wishlist = getWishlist()
  products.slice(0,8).forEach(p=>{
    const card = document.createElement('article')
    card.className='product-card'
    const saved = wishlist.includes(p.id)
    const heartFilled = typeof ICONS!=='undefined'?ICONS.heartFilled:'♥'
    const heartOutline = typeof ICONS!=='undefined'?ICONS.heartOutline:'♡'
    card.innerHTML=`
      <div class="card-media">
        <img class="card-img-base" ${imgAttrs(p.images[0],'(min-width: 1280px) 22vw, (min-width: 1024px) 28vw, (min-width: 640px) 33vw, 50vw')} alt="${esc(p.title)}" loading="lazy" width="800" height="1000">
        ${p.images[1] ? `<img class="card-img-alt" ${imgAttrs(p.images[1],'(min-width: 1280px) 22vw, (min-width: 1024px) 28vw, (min-width: 640px) 33vw, 50vw')} alt="" loading="lazy" width="800" height="1000">` : ''}
        <button class="wishlist-btn${saved?' active':''}" data-id="${esc(p.id)}" aria-pressed="${saved}" aria-label="${saved?'Remove from':'Save to'} wishlist">${saved?heartFilled:heartOutline}</button>
      </div>
      <div class="card-body">
        ${p.category?`<div class="card-eyebrow">${esc(p.category)}</div>`:''}
        <h3 class="card-title"><a href="/product?id=${encodeURIComponent(p.id)}">${esc(p.title)}</a></h3>
        <div class="card-price">${formatCurrency(p.price)}</div>
      </div>`
    card.querySelector('.wishlist-btn').addEventListener('click',e=>{
      e.stopPropagation()
      const btn = e.currentTarget
      const nowSaved = toggleWishlist(p.id)
      btn.innerHTML = nowSaved?heartFilled:heartOutline
      btn.classList.toggle('active',nowSaved)
    })
    card.addEventListener('click',()=>{sendSessionEvent([p.id]);window.location.href='/product?id='+p.id})
    container.appendChild(card)
  })
}

// ─── Recently viewed ───────────────────────────────────────────────────────────
function getRecentlyViewed(){
  try{
    const raw=JSON.parse(localStorage.getItem('pheran_recently_viewed')||'[]')
    return Array.isArray(raw)?raw.filter(i=>typeof i==='string'):[]
  }catch(e){return[]}
}
function trackRecentlyViewed(id){
  const list = getRecentlyViewed().filter(item=>item!==id)
  list.unshift(id)
  localStorage.setItem('pheran_recently_viewed',JSON.stringify(list.slice(0,4)))
}

// ─── Mock reviews ──────────────────────────────────────────────────────────────
function generateReviews(product){
  const names = ['Adaeze O.','Fatima B.','Chisom E.','Ngozi A.','Blessing I.','Amara K.','Tolu M.','Sade F.']
  const cities = ['Lagos','Abuja','Port Harcourt','Ibadan','Kano','Enugu']
  const bodies = [
    'Absolutely stunning piece. The quality exceeded my expectations and the fit is perfect.',
    'I love this so much! The fabric feels luxurious and it arrived beautifully packaged.',
    'Great quality for the price. True to size and very flattering on my figure.',
    'This is my third purchase from PHERAN and they never disappoint. Highly recommended.',
    'The colour is even more beautiful in person. Fast delivery too!',
    'Perfect for the office and evening events. Very versatile piece.',
    'Great stitching and attention to detail. You can tell it\'s made with care.',
    'I received so many compliments wearing this. Worth every kobo.'
  ]
  const count = product.count || 20
  const rating = product.rating || 4.5
  const dist = {5:Math.round(count*0.62),4:Math.round(count*0.22),3:Math.round(count*0.1),2:Math.round(count*0.04),1:Math.round(count*0.02)}
  const reviews = Array.from({length:Math.min(6,count)},(_, i)=>{
    const starRating = i<3?5:i<5?4:3
    const d = new Date(2026,5-i,10-i*3)
    return{
      name:names[i%names.length],
      city:cities[i%cities.length],
      rating:starRating,
      date:d.toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}),
      body:bodies[i%bodies.length],
      helpful:Math.floor(Math.random()*18)+2
    }
  })
  return{rating,count,dist,reviews}
}

function renderReviews(product){
  const section = document.getElementById('reviews-section')
  if(!section) return
  const data = generateReviews(product)
  const bigRating = document.getElementById('big-rating')
  const starDisplay = document.getElementById('star-display')
  const reviewTotal = document.getElementById('review-total')
  const barsEl = document.getElementById('reviews-bars')
  const listEl = document.getElementById('reviews-list')
  const heading = document.getElementById('reviews-heading')
  if(bigRating) bigRating.textContent = data.rating.toFixed(1)
  if(starDisplay) starDisplay.textContent = '★'.repeat(Math.round(data.rating))+'☆'.repeat(5-Math.round(data.rating))
  if(reviewTotal) reviewTotal.textContent = `Based on ${data.count} reviews`
  if(heading) heading.textContent = `Customer Reviews (${data.count})`
  if(barsEl){
    barsEl.innerHTML = [5,4,3,2,1].map(star=>{
      const c = data.dist[star]||0
      const pct = data.count?Math.round(c/data.count*100):0
      return`<div class="bar-row">
        <span class="bar-label">${star}★</span>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
        <span class="bar-count">${c}</span>
      </div>`}).join('')
  }
  if(listEl){
    listEl.innerHTML = data.reviews.map(r=>`
      <div class="review-card">
        <div class="review-header">
          <div>
            <div class="reviewer-name">${esc(r.name)}</div>
            <div class="reviewer-badge">✓ Verified purchase · ${esc(r.city)}</div>
          </div>
          <div>
            <div class="review-stars">${'★'.repeat(r.rating)}${'☆'.repeat(5-r.rating)}</div>
            <div class="review-date">${esc(r.date)}</div>
          </div>
        </div>
        <p class="review-body">${esc(r.body)}</p>
        <div class="review-helpful">Helpful? <button onclick="this.textContent='Thanks! (${r.helpful})'">▲ ${r.helpful}</button></div>
      </div>`).join('')
  }
  document.getElementById('load-more-reviews')?.addEventListener('click',function(){
    this.textContent='All reviews shown'
    this.disabled=true
  })
}

// ─── Product Detail Page ───────────────────────────────────────────────────────
function renderProductDetail(products){
  const id = new URLSearchParams(window.location.search).get('id')
  const product = products.find(p=>p.id===id)||(id?null:products[0])
  if(!product) return

  if(typeof gtag==='function') gtag('event','view_item',{
    currency:'NGN', value:product.price,
    items:[{item_id:product.id,item_name:product.title,item_category:product.category,price:product.price,quantity:1}]
  })

  const colorMap = {
    'Soft Pink':'#F5E6EA','Lilac':'#C8A2C8','White':'#FFFFFF','Blue':'#7EB8FF',
    'Black':'#111111','Beige':'#D6C4A4','Olive':'#7C8B4B','Natural':'#EFE6D6',
    'Navy':'#163A5F','Deep Purple':'#4B0082'
  }

  const main = document.getElementById('main-photo')
  const title = document.getElementById('p-title')
  const price = document.getElementById('p-price')
  const old = document.getElementById('p-old')
  const rating = document.getElementById('p-rating')
  const reviewCount = document.getElementById('p-count')
  const desc = document.getElementById('p-desc')
  const categoryEl = document.getElementById('product-category')
  const colorSwatches = document.getElementById('color-swatches')
  const sizeSelect = document.getElementById('size-select')
  const qtyInput = document.getElementById('qty-input')
  const qtyIncrease = document.getElementById('qty-increase')
  const qtyDecrease = document.getElementById('qty-decrease')
  const addToCartBtn = document.getElementById('add-to-cart')
  const buyNowBtn = document.getElementById('buy-now')
  const wishlistBtn = document.getElementById('wishlist-toggle')
  const sizeGuideBtn = document.getElementById('size-guide-btn')
  const modal = document.getElementById('size-guide-modal')
  const closeSizeGuide = document.getElementById('close-size-guide')
  const thumbs = document.getElementById('thumbs')
  const spinBtn = document.getElementById('spin-button')
  const fabricPanel = document.getElementById('p-fabric')
  const recommendationGrid = document.getElementById('recommendation-grid')
  const accordionToggles = document.querySelectorAll('.accordion-toggle')
  const availabilityEl = document.getElementById('availability')
  const urgencyPill = document.getElementById('urgency-pill')
  const urgencyText = document.getElementById('urgency-text')
  const socialProofLine = document.getElementById('social-proof-line')
  const stickyBar = document.getElementById('sticky-bar')
  const stickyTitle = document.getElementById('sticky-title')
  const stickyPrice = document.getElementById('sticky-price')
  const stickyColor = document.getElementById('sticky-color')
  const stickySize = document.getElementById('sticky-size')
  const stickyAdd = document.getElementById('sticky-add')

  let selectedColor = product.colors?.[0]||''
  let selectedSize = product.sizes?.[0]||''

  // Populate fields
  document.title = product.title + ' — PHERAN'
  const ogTitle = document.querySelector('meta[property="og:title"]')
  if(ogTitle) ogTitle.setAttribute('content', product.title + ' — PHERAN')
  const ogDesc = document.querySelector('meta[property="og:description"]')
  if(ogDesc) ogDesc.setAttribute('content', product.description||'')
  // Twitter/X reads its own tags rather than falling back to og:*, and link
  // previews (WhatsApp, Twitter) don't execute JS — this only helps crawlers
  // that do (Googlebot); real fix is server-rendering these per product.
  const twTitle = document.querySelector('meta[name="twitter:title"]')
  if(twTitle) twTitle.setAttribute('content', product.title + ' — PHERAN')
  const twDesc = document.querySelector('meta[name="twitter:description"]')
  if(twDesc) twDesc.setAttribute('content', product.description||'')
  if(product.images?.[0]){
    document.querySelector('meta[property="og:image"]')?.setAttribute('content', product.images[0])
    document.querySelector('meta[name="twitter:image"]')?.setAttribute('content', product.images[0])
  }
  const productUrl = 'https://pheran.ng/product?id=' + encodeURIComponent(product.id)
  document.querySelector('meta[property="og:url"]')?.setAttribute('content', productUrl)
  document.querySelector('link[rel="canonical"]')?.setAttribute('href', productUrl)
  if(title) title.textContent = product.title
  if(stickyTitle) stickyTitle.textContent = product.title
  if(price) price.textContent = formatCurrency(product.price)
  if(stickyPrice) stickyPrice.textContent = formatCurrency(product.price)
  if(old) old.textContent = product.oldPrice?formatCurrency(product.oldPrice):''
  if(rating) rating.textContent = product.rating?product.rating+' ★':''
  if(reviewCount) reviewCount.textContent = product.count?`(${product.count} reviews)`:''
  if(desc) desc.textContent = product.description||'Product information is coming soon.'
  if(categoryEl) categoryEl.textContent = product.category||''
  if(fabricPanel) fabricPanel.textContent = product.fabric?`${product.fabric}. Machine wash cold, hang to dry.`:'Premium fabric with easy care.'
  if(availabilityEl){
    availabilityEl.textContent = product.count>10?'In stock':product.count>0?'Low stock':'Out of stock'
    if(product.count>0&&product.count<=5){
      availabilityEl.textContent = `Only ${product.count} left`
      availabilityEl.style.background='#FFF5F0';availabilityEl.style.color='#C05621'
    }
  }
  // Urgency + social proof
  if(urgencyPill&&urgencyText&&product.count<=8&&product.count>0){
    urgencyText.textContent = `Only ${product.count} left — selling fast`
    urgencyPill.style.display='inline-flex'
  }
  if(socialProofLine){
    const viewers = Math.floor(Math.random()*12)+4
    socialProofLine.textContent = `${viewers} people are viewing this right now`
  }

  // Thumbnails + optional video thumb
  if(thumbs){
    thumbs.innerHTML=''
    product.images.forEach((img,index)=>{
      const t = document.createElement('img')
      setImg(t,img,'84px',320); t.loading='lazy'; t.alt=product.title+' view '+(index+1)
      t.addEventListener('click',()=>{switchToImage(img)})
      thumbs.appendChild(t)
    })
    // Video thumbnail (play button badge over first image)
    if(product.video){
      const vThumb = document.createElement('button')
      vThumb.type='button'
      vThumb.className='thumb-vid-btn'
      vThumb.setAttribute('aria-label','Watch product video')
      vThumb.style.cssText='position:relative;overflow:hidden;border:2px solid transparent;border-radius:6px;padding:0;cursor:pointer;background:#1c1917;flex-shrink:0;width:64px;height:72px'
      const vImg = document.createElement('img')
      setImg(vImg,product.images[0],'84px',320); vImg.alt='Video preview'; vImg.style.cssText='width:100%;height:100%;object-fit:cover;opacity:0.7'
      const playBadge = document.createElement('span')
      playBadge.style.cssText='position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#fff;pointer-events:none'
      playBadge.innerHTML='<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M8 6.82v10.36c0 .79.87 1.27 1.54.84l8.14-5.18c.62-.39.62-1.29 0-1.69L9.54 5.98C8.87 5.55 8 6.03 8 6.82z"/></svg>'
      vThumb.appendChild(vImg); vThumb.appendChild(playBadge)
      vThumb.addEventListener('click',()=>switchToVideo(product.video))
      thumbs.appendChild(vThumb)
    }
    if(product.images[0]){switchToImage(product.images[0])}
  }

  // Image zoom — hover-magnifies on desktop (pointer:fine), click opens a
  // larger lightbox on any device so the fabric/finish is easy to inspect.
  const zoomModal = document.getElementById('zoom-modal')
  const zoomImg = document.getElementById('zoom-img')
  const closeZoom = document.getElementById('close-zoom')
  const canHoverZoom = window.matchMedia('(hover: hover) and (pointer: fine)').matches
  if(main){
    if(canHoverZoom){
      main.addEventListener('mousemove', e=>{
        const rect = main.getBoundingClientRect()
        const x = ((e.clientX-rect.left)/rect.width)*100
        const y = ((e.clientY-rect.top)/rect.height)*100
        main.style.transformOrigin = `${x}% ${y}%`
        main.classList.add('zoom-active')
      })
      main.addEventListener('mouseleave', ()=>main.classList.remove('zoom-active'))
    }
    main.addEventListener('click', ()=>{
      if(zoomImg){ zoomImg.src = main.dataset.full || main.src; zoomImg.alt = main.alt }
      zoomModal?.classList.add('open')
      zoomModal?.setAttribute('aria-hidden','false')
    })
  }
  function closeZoomModal(){
    zoomModal?.classList.remove('open')
    zoomModal?.setAttribute('aria-hidden','true')
  }
  closeZoom?.addEventListener('click', closeZoomModal)
  zoomModal?.addEventListener('click', e=>{ if(e.target===zoomModal) closeZoomModal() })
  document.addEventListener('keydown', e=>{ if(e.key==='Escape') closeZoomModal() })

  function switchToImage(src){
    if(main){
      // The server already put the first photo in the HTML; don't reload it.
      if(main.dataset.full!==src) setImg(main,src,'(min-width: 1024px) 45vw, 100vw',800)
      main.alt=(title&&title.textContent)||main.alt
      main.style.display='block'
    }
    const vid = document.getElementById('product-vid')
    if(vid){ vid.style.display='none'; vid.pause(); vid.src='' }
    thumbs?.querySelectorAll('img').forEach(img=>img.classList.toggle('active',(img.dataset.full||img.src)===src))
    thumbs?.querySelectorAll('.thumb-vid-btn').forEach(b=>b.style.borderColor='transparent')
  }
  function switchToVideo(src){
    let vid = document.getElementById('product-vid')
    if(!vid){
      vid=document.createElement('video')
      vid.id='product-vid'; vid.controls=true; vid.muted=true; vid.playsinline=true
      vid.style.cssText='width:100%;height:100%;object-fit:cover;border-radius:10px;background:#000'
      main?.parentNode?.insertBefore(vid, main)
    }
    if(main) main.style.display='none'
    vid.src=src; vid.style.display='block'; vid.play()
    thumbs?.querySelectorAll('img').forEach(img=>img.classList.remove('active'))
    thumbs?.querySelectorAll('.thumb-vid-btn').forEach(b=>b.style.borderColor='var(--plum-500)')
  }
  function updateMainImage(src){switchToImage(src)}
  function setActiveThumb(selected){thumbs?.querySelectorAll('img').forEach(img=>img.classList.toggle('active',(img.dataset.full||img.src)===selected))}

  // Color swatches
  if(colorSwatches){
    colorSwatches.innerHTML=''
    product.colors?.forEach(color=>{
      const swatch = document.createElement('button')
      swatch.type='button'; swatch.className='swatch'
      const cv = colorMap[color]||'#E7E7E7'
      const dot=document.createElement('span');dot.className='swatch-dot';dot.style.background=cv;dot.setAttribute('aria-hidden','true')
      swatch.appendChild(dot);swatch.appendChild(document.createTextNode(color))
      swatch.dataset.color=color
      swatch.setAttribute('aria-pressed',String(color===selectedColor))
      swatch.addEventListener('click',()=>{
        selectedColor=color
        colorSwatches.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed','false'))
        swatch.setAttribute('aria-pressed','true')
        if(stickyColor) stickyColor.value=color
        sendSessionEvent([{id:product.id,type:'color-select',value:color,ts:Date.now()}])
      })
      colorSwatches.appendChild(swatch)
    })
  }

  // Size selector
  if(sizeSelect){
    sizeSelect.innerHTML=''
    product.sizes?.forEach(size=>{
      const opt=document.createElement('option');opt.value=size;opt.textContent=size;sizeSelect.appendChild(opt)
    })
    sizeSelect.addEventListener('change',()=>{selectedSize=sizeSelect.value;if(stickySize) stickySize.value=selectedSize;syncSizeChips()})
    // Size chips — the visible control. They drive the (visually hidden) select,
    // so every existing listener keeps working unchanged.
    let chipWrap=document.getElementById('size-chips')
    if(!chipWrap){
      chipWrap=document.createElement('div');chipWrap.id='size-chips';chipWrap.className='size-chips'
      chipWrap.setAttribute('role','group');chipWrap.setAttribute('aria-label','Size')
      sizeSelect.parentNode.insertBefore(chipWrap,sizeSelect)
    }
    sizeSelect.classList.add('sr-only');sizeSelect.setAttribute('tabindex','-1');sizeSelect.setAttribute('aria-hidden','true')
    chipWrap.innerHTML=''
    ;(product.sizes||[]).forEach(size=>{
      const b=document.createElement('button');b.type='button';b.className='size-chip';b.textContent=size;b.dataset.size=size
      b.addEventListener('click',()=>{sizeSelect.value=size;sizeSelect.dispatchEvent(new Event('change'))})
      chipWrap.appendChild(b)
    })
    function syncSizeChips(){chipWrap.querySelectorAll('.size-chip').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.size===sizeSelect.value)))}
    syncSizeChips()
    stickySize?.addEventListener('change',()=>{sizeSelect.value=stickySize.value;syncSizeChips()})
  }

  // Sticky bar selectors
  if(stickyColor){
    stickyColor.innerHTML=''
    product.colors?.forEach(c=>{const o=document.createElement('option');o.value=c;o.textContent=c;stickyColor.appendChild(o)})
    stickyColor.addEventListener('change',()=>selectedColor=stickyColor.value)
  }
  if(stickySize){
    stickySize.innerHTML=''
    product.sizes?.forEach(s=>{const o=document.createElement('option');o.value=s;o.textContent=s;stickySize.appendChild(o)})
    stickySize.addEventListener('change',()=>selectedSize=stickySize.value)
  }

  // Qty controls
  qtyIncrease?.addEventListener('click',()=>{qtyInput.value=Number(qtyInput.value||1)+1})
  qtyDecrease?.addEventListener('click',()=>{qtyInput.value=Math.max(1,Number(qtyInput.value||1)-1)})
  qtyInput?.addEventListener('input',()=>{if(Number(qtyInput.value)<1||isNaN(Number(qtyInput.value))) qtyInput.value=1})

  // Add to cart
  function doAddToCart(qty){
    cartAdd(product,selectedSize,selectedColor,qty)
    openCartDrawer()
    sendSessionEvent([{id:product.id,type:'add-to-cart',qty,ts:Date.now()}])
  }
  addToCartBtn?.addEventListener('click',()=>{
    const qty = Number(qtyInput?.value)||1
    doAddToCart(qty)
    addToCartBtn.textContent='Added to bag'
    setTimeout(()=>addToCartBtn.textContent='Add to bag',1400)
  })
  stickyAdd?.addEventListener('click',()=>{
    doAddToCart(1)
    stickyAdd.textContent='Added'
    setTimeout(()=>stickyAdd.textContent='Add to bag',1400)
  })
  buyNowBtn?.addEventListener('click',()=>{
    doAddToCart(Number(qtyInput?.value)||1)
    sendSessionEvent([{id:product.id,type:'buy-now',ts:Date.now()}])
    window.location.href='/checkout'
  })

  // Wishlist
  if(wishlistBtn){
    const saved = getWishlist().includes(product.id)
    wishlistBtn.textContent = saved?'♥':'♡'
    wishlistBtn.classList.toggle('saved',saved)
    wishlistBtn.addEventListener('click',()=>{
      const nowSaved = toggleWishlist(product.id)
      wishlistBtn.textContent = nowSaved?'♥':'♡'
      wishlistBtn.classList.toggle('saved',nowSaved)
    })
  }

  // Sticky bar show/hide on scroll
  const mainActions = document.getElementById('main-actions')
  if(stickyBar&&mainActions){
    const observer = new IntersectionObserver(entries=>{
      const show=!entries[0].isIntersecting&&entries[0].boundingClientRect.top<0
      stickyBar.classList.toggle('visible',show)
      document.body.classList.toggle('has-sticky-bar',show)
    },{threshold:0.1})
    observer.observe(mainActions)
  }

  // Size guide modal
  sizeGuideBtn?.addEventListener('click',()=>{modal?.classList.add('open');modal?.setAttribute('aria-hidden','false')})
  closeSizeGuide?.addEventListener('click',()=>{modal?.classList.remove('open');modal?.setAttribute('aria-hidden','true')})
  modal?.querySelector('.modal-close')?.addEventListener('click',()=>{modal.classList.remove('open');modal.setAttribute('aria-hidden','true')})
  modal?.addEventListener('click',e=>{if(e.target===modal){modal.classList.remove('open');modal.setAttribute('aria-hidden','true')}})

  // Accordions
  accordionToggles.forEach(toggle=>{
    const targetId=toggle.dataset.target; const panel=document.getElementById(targetId)
    if(!panel) return
    toggle.setAttribute('aria-controls',targetId)
    toggle.setAttribute('aria-expanded',String(panel.classList.contains('open')))
    toggle.addEventListener('click',()=>{
      const open=panel.classList.contains('open')
      document.querySelectorAll('.accordion-toggle').forEach(b=>{b.classList.remove('active');b.setAttribute('aria-expanded','false')})
      document.querySelectorAll('.accordion-panel').forEach(p=>p.classList.remove('open'))
      if(!open){panel.classList.add('open');toggle.classList.add('active');toggle.setAttribute('aria-expanded','true')}
    })
  })

  // 360° spin
  if(spinBtn){
    let spinInterval=null
    spinBtn.addEventListener('click',()=>{
      if(spinInterval) return
      const frames=product.images.length>1?product.images.slice():[product.images[0]]
      let index=0
      spinBtn.textContent='Spinning…'
      spinInterval=setInterval(()=>{
        index=(index+1)%frames.length
        updateMainImage(frames[index])
      },280)
      setTimeout(()=>{clearInterval(spinInterval);spinInterval=null;updateMainImage(product.images[0]);spinBtn.textContent='360° view'},2100)
    })
  }

  // Recommendations
  if(recommendationGrid){
    recommendationGrid.innerHTML=''
    const related=products.filter(p=>p.category===product.category&&p.id!==product.id).slice(0,3)
    const fallback=products.filter(p=>p.id!==product.id).sort((a,b)=>(b.rating||0)-(a.rating||0)).slice(0,3)
    const picks=related.length?related:fallback
    picks.forEach(p=>{
      const card=document.createElement('article');card.className='recommendation-card'
      card.innerHTML=`
        <div class="card-media"><img ${imgAttrs(p.images[0],'(min-width: 1024px) 25vw, 50vw')} alt="${esc(p.title)}" loading="lazy" width="800" height="1000"></div>
        <h3><a href="/product?id=${encodeURIComponent(p.id)}">${esc(p.title)}</a></h3>
        <div class="price">${formatCurrency(p.price)}</div>`
      card.addEventListener('click',()=>{
        sendSessionEvent([{id:p.id,type:'recommendation-click',ts:Date.now()}])
        window.location.href='/product?id='+p.id
      })
      recommendationGrid.appendChild(card)
    })
  }

  trackRecentlyViewed(product.id)
  sendSessionEvent([{id:product.id,type:'view',ts:Date.now()}])
  renderReviews(product)
}

// ─── Category page ─────────────────────────────────────────────────────────────
function renderCategory(products){
  const grid = document.getElementById('product-grid')
  const sizesEl = document.getElementById('filter-sizes')
  const colorsEl = document.getElementById('filter-colors')
  const fabricsEl = document.getElementById('filter-fabrics')
  const priceMin = document.getElementById('price-min')
  const priceMax = document.getElementById('price-max')
  const applyBtn = document.getElementById('apply-filters')
  const clearBtn = document.getElementById('clear-filters')
  const paginationEl = document.getElementById('pagination')
  const loadMoreBtn = document.getElementById('load-more')
  const mobileCount = document.getElementById('mobile-result-count')
  const mobileSortSelect = document.getElementById('sort-select-mobile')
  const categoryTitle = document.getElementById('category-title')
  const categoryBadge = document.getElementById('category-badge')
  const categoryButtons = document.querySelectorAll('.category-actions button')
  const presetButtons = document.querySelectorAll('.preset-buttons button')
  const savedPresetsWrap = document.getElementById('saved-presets')
  const savePresetButton = document.getElementById('save-preset')
  const openFiltersBtn = document.getElementById('open-filters')
  const recentlyViewedWrap = document.getElementById('recently-viewed')
  let currentPage = 1
  const perPage = 12
  let currentCategory = ''
  const spinner = document.getElementById('loading-spinner')
  const sortSelect = document.getElementById('sort-select')
  let currentSort = sortSelect?sortSelect.value:(mobileSortSelect?mobileSortSelect.value:'popular')
  const cacheTTL = 60*1000
  const respCache = new Map()

  if(sortSelect) sortSelect.addEventListener('change',()=>{currentSort=sortSelect.value;if(mobileSortSelect) mobileSortSelect.value=currentSort;currentPage=1;applyFilters()})
  if(mobileSortSelect) mobileSortSelect.addEventListener('change',()=>{currentSort=mobileSortSelect.value;if(sortSelect) sortSelect.value=currentSort;currentPage=1;applyFilters()})
  if(openFiltersBtn) openFiltersBtn.addEventListener('click',()=>document.querySelector('.filters')?.classList.toggle('open'))

  function setLoadingState(loading){
    const fw=document.querySelector('.filters'),pw=document.querySelector('.products')
    if(loading){
      fw?.classList.add('disabled-ui');pw?.classList.add('disabled-ui')
      if(sortSelect) sortSelect.disabled=true
      if(applyBtn) applyBtn.disabled=true
      if(clearBtn) clearBtn.disabled=true
    }else{
      fw?.classList.remove('disabled-ui');pw?.classList.remove('disabled-ui')
      if(sortSelect) sortSelect.disabled=false
      if(applyBtn) applyBtn.disabled=false
      if(clearBtn) clearBtn.disabled=false
    }
  }

  function updateActivePills(state){
    const container=document.getElementById('active-pills')
    if(!container) return
    container.innerHTML=''
    Object.keys(state).forEach(key=>{
      if(!state[key]||(Array.isArray(state[key])&&!state[key].length)) return
      const vals = Array.isArray(state[key])?state[key]:[state[key]]
      vals.forEach(v=>{
        const pill=document.createElement('span');pill.className='pill'
        pill.innerHTML=`${esc(key)}: ${esc(v)} <button class="remove" aria-label="Remove ${esc(v)}">✕</button>`
        pill.querySelector('.remove').addEventListener('click',()=>{
          if(key==='category') setCurrentCategory('')
          else if(key==='price'){priceMin.value='';priceMax.value=''}
          else document.querySelectorAll(`.filter-chip[data-value="${v}"]`).forEach(el=>el.classList.remove('active'))
          applyFilters()
        })
        container.appendChild(pill)
      })
    })
  }

  function setCurrentCategory(category){
    currentCategory=category||''
    if(categoryTitle) categoryTitle.textContent=category?`${category} Collection`:'All Products'
    if(categoryBadge) categoryBadge.textContent=category?`${category} edit`:'All edit'
    categoryButtons.forEach(btn=>{
      btn.classList.toggle('active',btn.dataset.category===category)
    })
    currentPage=1
  }

  function getSavedPresets(){
    try{
      const raw=JSON.parse(localStorage.getItem('pheran_saved_presets')||'[]')
      return Array.isArray(raw)?raw.filter(i=>i&&typeof i==='object'&&typeof i.name==='string'):[]
    }catch(e){return[]}
  }
  function renderSavedPresets(){
    if(!savedPresetsWrap) return
    const list=getSavedPresets()
    savedPresetsWrap.innerHTML=''
    if(!list.length){savedPresetsWrap.textContent='No saved presets yet';return}
    list.forEach((preset,index)=>{
      const btn=document.createElement('button');btn.className='btn tertiary preset-item';btn.textContent=preset.name||`Preset ${index+1}`
      btn.addEventListener('click',()=>applyPreset(preset))
      const del=document.createElement('button');del.className='preset-delete';del.textContent='✕'
      del.addEventListener('click',e=>{e.stopPropagation();const next=list.filter((_,i)=>i!==index);localStorage.setItem('pheran_saved_presets',JSON.stringify(next));renderSavedPresets()})
      const wrapper=document.createElement('div');wrapper.className='preset-row'
      wrapper.appendChild(btn);wrapper.appendChild(del);savedPresetsWrap.appendChild(wrapper)
    })
  }

  function applyPreset(preset){
    if(!preset) return
    setCurrentCategory(preset.category||'')
    if(preset.min!==undefined) priceMin.value=preset.min
    if(preset.max!==undefined) priceMax.value=preset.max
    if(preset.sort) currentSort=preset.sort
    if(sortSelect) sortSelect.value=currentSort
    document.querySelectorAll('.filter-chip').forEach(ch=>ch.classList.remove('active'))
    if(Array.isArray(preset.size)) preset.size.forEach(v=>{document.querySelector(`.filter-chip.size[data-value="${v}"]`)?.classList.add('active')})
    if(Array.isArray(preset.color)) preset.color.forEach(v=>{document.querySelector(`.filter-chip.color[data-value="${v}"]`)?.classList.add('active')})
    if(Array.isArray(preset.fabric)) preset.fabric.forEach(v=>{document.querySelector(`.filter-chip.fabric[data-value="${v}"]`)?.classList.add('active')})
    currentPage=1;applyFilters()
  }

  const sectionPresets = {
    new_arrivals:{name:'New arrivals',sort:'rating_desc',min:0,max:250},
    editor_pick:{name:"Editor's pick",sort:'popular',size:['M'],fabric:['Linen']}
  }

  function saveCurrentPreset(){
    const name=prompt('Name this preset');if(!name) return
    const preset={
      name,category:currentCategory,
      min:priceMin.value||'',max:priceMax.value||'',sort:currentSort,
      size:[...document.querySelectorAll('.filter-chip.size.active')].map(n=>n.dataset.value),
      color:[...document.querySelectorAll('.filter-chip.color.active')].map(n=>n.dataset.value),
      fabric:[...document.querySelectorAll('.filter-chip.fabric.active')].map(n=>n.dataset.value)
    }
    const list=getSavedPresets();list.unshift(preset)
    localStorage.setItem('pheran_saved_presets',JSON.stringify(list.slice(0,5)))
    renderSavedPresets()
  }

  function createFilterChip(category,value){
    const chip=document.createElement('button');chip.type='button';chip.className=`filter-chip ${category}`
    chip.dataset.value=value;chip.setAttribute('aria-pressed','false')
    chip.innerHTML=`<span>${esc(value)}</span>`;return chip
  }

  function populateFilterPanels(prods){
    const sizes=new Set(),colors=new Set(),fabrics=new Set()
    prods.forEach(p=>{(p.sizes||[]).forEach(s=>sizes.add(s));(p.colors||[]).forEach(c=>colors.add(c));if(p.fabric) fabrics.add(p.fabric)})
    if(sizesEl){sizesEl.innerHTML='';Array.from(sizes).sort().forEach(v=>sizesEl.appendChild(createFilterChip('size',v)))}
    if(colorsEl){colorsEl.innerHTML='';Array.from(colors).sort().forEach(v=>colorsEl.appendChild(createFilterChip('color',v)))}
    if(fabricsEl){fabricsEl.innerHTML='';Array.from(fabrics).sort().forEach(v=>fabricsEl.appendChild(createFilterChip('fabric',v)))}
  }

  function renderRecentlyViewed(){
    if(!recentlyViewedWrap) return
    const recent=getRecentlyViewed()
    if(!recent.length){recentlyViewedWrap.innerHTML='<h3>Recently viewed</h3><p class="text-muted">Your recent style previews will appear here.</p>';return}
    const cards=recent.map(id=>{
      const p=products.find(x=>x.id===id);if(!p) return''
      return`<button type="button" class="recent-item" data-id="${esc(p.id)}"><img ${imgAttrs(p.images[0],'96px',320)} alt="${esc(p.title)}" loading="lazy"><div class="meta"><strong>${esc(p.title)}</strong><div>${formatCurrency(p.price)}</div></div></button>`
    }).join('')
    recentlyViewedWrap.innerHTML=`<h3>Recently viewed</h3><div class="recent-list">${cards}</div>`
    recentlyViewedWrap.querySelectorAll('.recent-item').forEach(btn=>btn.addEventListener('click',()=>window.location.href='/product?id='+btn.dataset.id))
  }

  function renderGrid(list){
    grid.innerHTML=''
    if(!list.length){
      grid.innerHTML=`<div class="empty-full">
        <div class="ef-icon">🔍</div>
        <h3>No styles match your filters</h3>
        <p>Try adjusting your filters or browsing our full collection below.</p>
        <div class="ef-actions">
          <button class="btn primary" id="clear-empty-btn">Clear all filters</button>
          <a class="btn secondary" href="/shop">Browse all</a>
        </div>
      </div>`
      document.getElementById('clear-empty-btn')?.addEventListener('click',()=>{
        document.querySelectorAll('.filter-chip').forEach(n=>n.classList.remove('active'))
        priceMin.value='';priceMax.value='';currentPage=1;applyFilters()
      })
      return
    }
    const wishlist = getWishlist()
    list.forEach((p,i)=>{
      const card=document.createElement('article');card.className='product-card'
      const load=i<4?'eager':'lazy', prio=i<2?' fetchpriority="high"':''
      const saved = wishlist.includes(p.id)
      card.innerHTML=`
        <div class="card-media">
          <img class="card-img-base" ${imgAttrs(p.images[0],'(min-width: 1280px) 22vw, (min-width: 1024px) 28vw, (min-width: 640px) 33vw, 50vw')} alt="${esc(p.title)}" loading="${load}"${prio} width="800" height="1000">
          ${p.images[1] ? `<img class="card-img-alt" ${imgAttrs(p.images[1],'(min-width: 1280px) 22vw, (min-width: 1024px) 28vw, (min-width: 640px) 33vw, 50vw')} alt="" loading="lazy" width="800" height="1000">` : ''}
          <div class="card-actions">
            <button type="button" class="quick-add">Quick Add</button>
            <button type="button" class="wishlist-btn${saved?' active':''}" data-id="${esc(p.id)}" aria-pressed="${saved}" aria-label="${saved?'Remove from':'Save to'} wishlist">${saved?'♥':'♡'}</button>
          </div>
        </div>
        ${p.category?`<div class="card-eyebrow">${esc(p.category)}</div>`:''}
        <h3><a href="/product?id=${encodeURIComponent(p.id)}">${esc(p.title)}</a></h3>
        <div class="card-meta">
          <div class="price">${formatCurrency(p.price)}</div>
          ${p.rating?`<span class="card-rating" aria-label="Rated ${esc(p.rating)} out of 5">${esc(p.rating)} ★</span>`:''}
        </div>`
      card.querySelector('.quick-add').addEventListener('click',e=>{
        e.stopPropagation()
        cartAdd(p,p.sizes?.[0]||'',p.colors?.[0]||'',1)
        const btn=e.currentTarget;btn.textContent='Added ✓';setTimeout(()=>btn.textContent='Quick Add',900)
        sendSessionEvent([{id:p.id,type:'quick-add',ts:Date.now()}])
      })
      card.querySelector('.wishlist-btn').addEventListener('click',e=>{
        e.stopPropagation()
        const btn=e.currentTarget
        const nowSaved=toggleWishlist(p.id)
        btn.textContent=nowSaved?'♥':'♡';btn.classList.toggle('active',nowSaved)
      })
      card.addEventListener('click',()=>{trackRecentlyViewed(p.id);sendSessionEvent([p.id]);window.location.href='/product?id='+p.id})
      grid.appendChild(card)
    })
  }

  function renderPagination(total,page){
    if(!paginationEl) return
    paginationEl.innerHTML=''
    const totalPages=Math.max(1,Math.ceil(total/perPage))
    const prev=document.createElement('button');prev.textContent='Prev';prev.disabled=page<=1
    prev.addEventListener('click',()=>{if(prev.disabled) return;currentPage=Math.max(1,page-1);applyFilters()})
    paginationEl.appendChild(prev)
    const maxShown=7;let start=Math.max(1,page-Math.floor(maxShown/2));let end=Math.min(totalPages,start+maxShown-1)
    if(end-start<maxShown-1) start=Math.max(1,end-maxShown+1)
    for(let i=start;i<=end;i++){
      const b=document.createElement('button');b.className='page-num';b.textContent=i
      if(i===page) b.classList.add('active')
      b.addEventListener('click',()=>{currentPage=i;applyFilters()})
      paginationEl.appendChild(b)
    }
    const next=document.createElement('button');next.textContent='Next';next.disabled=page>=totalPages
    next.addEventListener('click',()=>{if(next.disabled) return;currentPage=Math.min(totalPages,page+1);applyFilters()})
    paginationEl.appendChild(next)
  }

  function updateLoadMore(total,page){
    const totalPages=Math.max(1,Math.ceil(total/perPage))
    if(loadMoreBtn){loadMoreBtn.style.display=page<totalPages?'inline-flex':'none'}
  }

  function computeFacetCounts(){
    const min=Number(priceMin?.value||0),max=Number(priceMax?.value||Infinity)
    const selSizes=[...document.querySelectorAll('.filter-chip.size.active')].map(n=>n.dataset.value)
    const selColors=[...document.querySelectorAll('.filter-chip.color.active')].map(n=>n.dataset.value)
    const selFabrics=[...document.querySelectorAll('.filter-chip.fabric.active')].map(n=>n.dataset.value)
    function count(excludedKey,option,category){
      let list=products.filter(p=>p.price>=min&&p.price<=max)
      if(currentCategory) list=list.filter(p=>p.category===currentCategory)
      if(category!=='size'&&selSizes.length) list=list.filter(p=>(p.sizes||[]).some(s=>selSizes.includes(s)))
      if(category!=='color'&&selColors.length) list=list.filter(p=>(p.colors||[]).some(c=>selColors.includes(c)))
      if(category!=='fabric'&&selFabrics.length) list=list.filter(p=>selFabrics.includes(p.fabric))
      if(category==='size') return list.filter(p=>(p.sizes||[]).includes(option)).length
      if(category==='color') return list.filter(p=>(p.colors||[]).includes(option)).length
      if(category==='fabric') return list.filter(p=>p.fabric===option).length
      return 0
    }
    ;['size','color','fabric'].forEach(cat=>{
      document.querySelectorAll(`.filter-chip.${cat}`).forEach(ch=>{
        const v=ch.dataset.value,c=count(cat,v,cat)
        let span=ch.querySelector('.chip-count')
        if(!span){span=document.createElement('span');span.className='chip-count small';ch.appendChild(span)}
        span.textContent=`(${c})`
        if(c===0) ch.classList.add('disabled');else ch.classList.remove('disabled')
      })
    })
  }

  async function fetchServerProducts(params){
    try{
      setLoadingState(true)
      if(spinner) spinner.setAttribute('aria-hidden','false')
      const qs=new URLSearchParams(params).toString()
      const now=Date.now();const cached=respCache.get(qs)
      if(cached&&(now-cached.ts)<cacheTTL) return cached.data
      const res=await fetch('/api/products?'+qs)
      if(!res.ok) return null
      const json=await res.json()
      respCache.set(qs,{ts:now,data:json});return json
    }catch(e){return null}finally{
      if(spinner) spinner.setAttribute('aria-hidden','true')
      setLoadingState(false)
    }
  }

  function buildParams(selSizes,selColors,selFabrics,min,max,page){
    const params={}
    if(currentCategory) params.category=currentCategory
    if(selSizes.length) params.size=selSizes.join(',')
    if(selColors.length) params.color=selColors.join(',')
    if(selFabrics.length) params.fabric=selFabrics.join(',')
    if(min>0) params.min=min
    if(max!==Infinity) params.max=max
    params.page=page;params.perPage=perPage
    if(currentSort) params.sort=currentSort
    return params
  }

  function syncUrl(params){
    const query=new URLSearchParams(params)
    history.replaceState({},'',query.toString()?`?${query.toString()}`:window.location.pathname)
  }

  async function applyFilters(){
    const min=Number(priceMin?.value||0),max=Number(priceMax?.value||Infinity)
    const selSizes=[...document.querySelectorAll('.filter-chip.size.active')].map(n=>n.dataset.value)
    const selColors=[...document.querySelectorAll('.filter-chip.color.active')].map(n=>n.dataset.value)
    const selFabrics=[...document.querySelectorAll('.filter-chip.fabric.active')].map(n=>n.dataset.value)
    currentSort=sortSelect?sortSelect.value:currentSort
    const state={size:selSizes,color:selColors,fabric:selFabrics}
    if(currentCategory) state.category=currentCategory
    if(priceMin?.value||priceMax?.value) state.price=`${priceMin.value||0}–${priceMax.value||''}`
    const params=buildParams(selSizes,selColors,selFabrics,min,max,currentPage)
    const serverResp=await fetchServerProducts(params)
    if(serverResp&&serverResp.products){
      const srv=serverResp
      updateActivePills(state);renderGrid(srv.products)
      const total=srv.total,pageNumber=srv.page||currentPage
      document.getElementById('results-count').textContent=`Showing ${total} result${total!==1?'s':''}`
      if(mobileCount) mobileCount.textContent=`Showing ${total} result${total!==1?'s':''}`
      renderPagination(total,pageNumber);updateLoadMore(total,pageNumber);syncUrl(params)
    }else{
      computeFacetCounts();updateActivePills(state)
      let filtered=products.filter(p=>p.price>=min&&p.price<=max)
      if(currentCategory) filtered=filtered.filter(p=>p.category===currentCategory)
      if(selSizes.length) filtered=filtered.filter(p=>p.sizes?.some(s=>selSizes.includes(s)))
      if(selColors.length) filtered=filtered.filter(p=>p.colors?.some(c=>selColors.includes(c)))
      if(selFabrics.length) filtered=filtered.filter(p=>selFabrics.includes(p.fabric))
      if(currentSort==='price_asc') filtered.sort((a,b)=>a.price-b.price)
      else if(currentSort==='price_desc') filtered.sort((a,b)=>b.price-a.price)
      else if(currentSort==='rating_desc') filtered.sort((a,b)=>(b.rating||0)-(a.rating||0))
      const total=filtered.length,start=(currentPage-1)*perPage
      const paged=filtered.slice(start,start+perPage)
      renderGrid(paged)
      document.getElementById('results-count').textContent=`Showing ${total} result${total!==1?'s':''}`
      if(mobileCount) mobileCount.textContent=`Showing ${total} result${total!==1?'s':''}`
      renderPagination(total,currentPage);updateLoadMore(total,currentPage);syncUrl(params)
    }
  }

  const debounce=(fn,wait)=>{let t;return function(...args){clearTimeout(t);t=setTimeout(()=>fn.apply(this,args),wait)}}
  const debouncedApply=debounce(()=>applyFilters(),250)

  // Init
  const urlCategory=new URLSearchParams(window.location.search).get('category')||''
  setCurrentCategory(urlCategory)
  populateFilterPanels(products)
  renderSavedPresets()
  renderRecentlyViewed()
  const params=new URLSearchParams(window.location.search)
  if(params.get('min')) priceMin.value=params.get('min')
  if(params.get('max')) priceMax.value=params.get('max')
  categoryButtons.forEach(btn=>btn.addEventListener('click',()=>{setCurrentCategory(btn.dataset.category);applyFilters()}))
  presetButtons.forEach(btn=>btn.addEventListener('click',()=>{const p=sectionPresets[btn.dataset.preset];if(p) applyPreset(p)}))
  savePresetButton?.addEventListener('click',saveCurrentPreset)
  document.querySelectorAll('.filter-chip').forEach(ch=>ch.addEventListener('click',e=>{
    const el=e.currentTarget;el.classList.toggle('active');el.setAttribute('aria-pressed',el.classList.contains('active'));currentPage=1;debouncedApply()
  }))
  applyBtn?.addEventListener('click',applyFilters)
  clearBtn?.addEventListener('click',()=>{
    document.querySelectorAll('.filter-chip').forEach(n=>n.classList.remove('active'))
    priceMin.value='';priceMax.value='';currentPage=1;applyFilters()
  })
  loadMoreBtn?.addEventListener('click',()=>{currentPage+=1;applyFilters()})
  priceMin?.addEventListener('input',debouncedApply)
  priceMax?.addEventListener('input',debouncedApply)
  // Infinite scroll on mobile
  let scrollTimer=null
  window.addEventListener('scroll',()=>{
    if(!loadMoreBtn||loadMoreBtn.style.display==='none') return
    if(scrollTimer) clearTimeout(scrollTimer)
    scrollTimer=setTimeout(()=>{
      if(window.scrollY>=document.body.scrollHeight-window.innerHeight-240){currentPage+=1;applyFilters()}
    },150)
  })
  applyFilters()
}

// ─── Header scroll effect ──────────────────────────────────────────────────────
function initHeaderScroll(){
  const header = document.querySelector('.site-header')
  if(!header) return
  const onScroll = ()=>header.classList.toggle('scrolled', window.scrollY > 12)
  window.addEventListener('scroll', onScroll, {passive:true})
  onScroll()
}

// ─── Stagger grid animation ────────────────────────────────────────────────────
function initStaggerGrids(){
  document.querySelectorAll('.collections-grid,.testimonial-grid,.editorial-grid,.values-grid,.support-cards-grid').forEach(el=>{
    el.classList.add('stagger-grid')
  })
}

// ─── Scroll reveal (respects prefers-reduced-motion) ──────────────────────────
function initReveal(){
  if(!('IntersectionObserver' in window)) return
  if(window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const els=document.querySelectorAll('.reveal')
  if(!els.length) return
  document.documentElement.classList.add('reveal-ready')
  const io=new IntersectionObserver(entries=>{
    entries.forEach(e=>{if(e.isIntersecting){e.target.classList.add('is-visible');io.unobserve(e.target)}})
  },{rootMargin:'0px 0px -8% 0px',threshold:0.08})
  els.forEach(el=>io.observe(el))
}

// ─── Broken image fallback — show the PHERAN mark instead of a broken icon ─────
function initImageFallback(){
  const FALLBACK='/logo-gold.svg'
  document.addEventListener('error',e=>{
    const img=e.target
    if(!(img instanceof HTMLImageElement)||img.dataset.fallback) return
    if(img.dataset.full&&!img.dataset.triedFull){
      img.dataset.triedFull='1';img.removeAttribute('srcset');img.src=img.dataset.full;return
    }
    img.dataset.fallback='1';img.classList.add('img-fallback');img.removeAttribute('srcset')
    img.src=FALLBACK
  },true)
}
initImageFallback()

// ─── Wishlist buttons: keep aria-pressed in step with the visual state ────────
document.addEventListener('click',e=>{
  const b=e.target.closest&&e.target.closest('.wishlist-btn')
  if(b) setTimeout(()=>b.setAttribute('aria-pressed',String(b.classList.contains('active'))),0)
})

// ─── DOMContentLoaded ──────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded',async ()=>{
  initReveal()
  const products = await loadData()
  initCartDrawer()
  initSearch(products)
  initPWA()
  initHeaderScroll()
  initStaggerGrids()
  renderBestsellers(products)
  if(document.body.classList.contains('product-page')){
    renderProductDetail(products)
  }
  if(document.body.classList.contains('category-page')){
    renderCategory(products)
  }
})
