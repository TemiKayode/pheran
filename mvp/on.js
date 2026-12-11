// Runs the page's small event handlers written as data-onclick="fn('a', this)"
// (and data-onchange, data-oninput, ...) without eval or inline onclick=, so the
// Content-Security-Policy can forbid inline script.
//
// A handler is one or more statements separated by ";". Each is either
// event.stopPropagation() / event.preventDefault(), or a call to a global
// function: fn(arg, ...). Arguments may be quoted strings, numbers, true /
// false / null, this, this.value, this.checked or event. Anything else is
// skipped with a console warning rather than run.
(function () {
  'use strict'

  function splitTop(src, sep) {
    const out = []
    let cur = '', quote = null
    for (let i = 0; i < src.length; i++) {
      const c = src[i]
      if (quote) {
        cur += c
        if (c === '\\' && i + 1 < src.length) { cur += src[++i]; continue }
        if (c === quote) quote = null
      } else if (c === "'" || c === '"') { quote = c; cur += c }
      else if (c === sep) { out.push(cur); cur = '' }
      else cur += c
    }
    out.push(cur)
    return out.map(s => s.trim()).filter(s => s !== '')
  }

  function value(tok, el, ev) {
    const q = /^(['"])([\s\S]*)\1$/.exec(tok)
    if (q) return q[2].replace(/\\(.)/g, '$1')
    if (/^-?\d+(\.\d+)?$/.test(tok)) return Number(tok)
    switch (tok) {
      case 'true': return true
      case 'false': return false
      case 'null': return null
      case 'this': return el
      case 'this.value': return el.value
      case 'this.checked': return el.checked
      case 'event': return ev
    }
    throw new Error('unsupported argument: ' + tok)
  }

  function run(el, code, ev) {
    for (const stmt of splitTop(code, ';')) {
      try {
        if (stmt === 'event.stopPropagation()') { ev.stopPropagation(); continue }
        if (stmt === 'event.preventDefault()' || stmt === 'return false') { ev.preventDefault(); continue }
        const m = /^([A-Za-z_$][\w$]*)\(([\s\S]*)\)$/.exec(stmt)
        if (!m || typeof window[m[1]] !== 'function') throw new Error('unsupported handler')
        window[m[1]].apply(el, splitTop(m[2], ',').map(t => value(t, el, ev)))
      } catch (e) {
        console.warn('[on.js]', e.message, '—', stmt)
      }
    }
  }

  function handle(ev) {
    const attr = 'data-on' + ev.type
    // Walk up from the target like a bubbling inline handler would, stopping
    // where a handler calls event.stopPropagation().
    for (let el = ev.target; el && el !== document; el = el.parentElement) {
      if (el.nodeType === 1 && el.hasAttribute(attr)) {
        run(el, el.getAttribute(attr), ev)
        if (ev.cancelBubble) break
      }
      if (ev.type === 'error' || ev.type === 'load') break // these don't bubble
    }
  }

  for (const type of ['click', 'change', 'input', 'keydown', 'submit']) document.addEventListener(type, handle)
  // Image load errors don't bubble, so catch them on the way down.
  document.addEventListener('error', handle, true)
})()
