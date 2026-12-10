(function () {
  // Site navigation drawer. Styles live in /css/components.css (.nav-drawer*).
  function init() {
    if (document.getElementById('nav-drawer')) return
    const path = location.pathname.replace(/\/$/, '') || '/'
    const pageKey = path.split('/').pop().replace('.html', '') || 'homepage'
    const isActive = (keys) => keys.some(k => k === pageKey)

    function navLink(href, label, keys) {
      const active = isActive(keys)
      return `<a class="nav-drawer-link${active ? ' active' : ''}" href="${href}"${active ? ' aria-current="page"' : ''}>${label}</a>`
    }

    const overlay = document.createElement('div')
    overlay.className = 'nav-drawer-overlay'
    overlay.id = 'nav-drawer-overlay'

    const drawer = document.createElement('div')
    drawer.className = 'nav-drawer'
    drawer.id = 'nav-drawer'
    drawer.setAttribute('role', 'dialog')
    drawer.setAttribute('aria-modal', 'true')
    drawer.setAttribute('aria-label', 'Site navigation')
    drawer.innerHTML = `
      <div class="nav-drawer-head">
        <a class="nav-drawer-logo" href="/"><img src="/logo-cream.webp" alt="PHERAN" width="357" height="160"></a>
        <button class="nav-drawer-close" id="nav-drawer-close" type="button" aria-label="Close menu">✕</button>
      </div>
      <nav class="nav-drawer-links" aria-label="Main">
        ${navLink('/', 'Home', ['homepage', '', 'index'])}
        ${navLink('/shop', 'Shop all', ['shop', 'category'])}
        ${navLink('/shop?category=Dresses', 'Dresses', [])}
        ${navLink('/shop?category=Two-piece', 'Two-piece sets', [])}
        ${navLink('/custom', 'Bespoke', ['custom'])}
        ${navLink('/gallery', 'Gallery', ['gallery'])}
        ${navLink('/about', 'Our story', ['about'])}
        <div class="nav-drawer-divider"></div>
        <div class="nav-drawer-sub">
          <a href="/account">My account</a>
          <a href="/support">Help &amp; support</a>
          <a href="https://wa.me/2347013046873" target="_blank" rel="noopener">Chat on WhatsApp</a>
        </div>
      </nav>
      <div class="nav-drawer-foot">
        <a class="btn gold block" href="/custom">Book a bespoke piece</a>
      </div>`

    document.body.appendChild(overlay)
    document.body.appendChild(drawer)

    const menuBtn = document.getElementById('menu-btn')
    const closeBtn = document.getElementById('nav-drawer-close')
    if (menuBtn) { menuBtn.setAttribute('aria-expanded', 'false'); menuBtn.setAttribute('aria-controls', 'nav-drawer') }

    function focusables() { return drawer.querySelectorAll('a[href], button:not([disabled])') }
    function openMenu() {
      overlay.classList.add('open'); drawer.classList.add('open')
      document.body.style.overflow = 'hidden'
      menuBtn && menuBtn.setAttribute('aria-expanded', 'true')
      setTimeout(() => closeBtn.focus(), 50)
    }
    function closeMenu() {
      if (!drawer.classList.contains('open')) return
      overlay.classList.remove('open'); drawer.classList.remove('open')
      document.body.style.overflow = ''
      if (menuBtn) { menuBtn.setAttribute('aria-expanded', 'false'); menuBtn.focus() }
    }

    menuBtn && menuBtn.addEventListener('click', openMenu)
    overlay.addEventListener('click', closeMenu)
    closeBtn.addEventListener('click', closeMenu)
    document.addEventListener('keydown', (e) => {
      if (!drawer.classList.contains('open')) return
      if (e.key === 'Escape') { closeMenu(); return }
      if (e.key === 'Tab') {
        const f = focusables(); const first = f[0]; const last = f[f.length - 1]
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    })
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
  else init()
})()
