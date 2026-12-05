/* Imminence · Resolume Control — utilities
 * Plain browser JavaScript, no build step. Every file attaches to window.IMM. */
(function () {
  'use strict';
  const IMM = (window.IMM = window.IMM || {});

  // ---------------------------------------------------------------- DOM
  /** h('div.cls#id', {attrs}, ...children) — tiny element builder. */
  function h(sel, attrs, ...kids) {
    const m = sel.match(/^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i);
    const el = document.createElement((m && m[1]) || 'div');
    if (m && m[2]) {
      for (const part of m[2].match(/[.#][\w-]+/g)) {
        if (part[0] === '.') el.classList.add(part.slice(1));
        else el.id = part.slice(1);
      }
    }
    if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
      kids.unshift(attrs);
      attrs = null;
    }
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className += (el.className ? ' ' : '') + v;
        else if (k === 'style' && typeof v === 'object') {
          for (const [sk, sv] of Object.entries(v)) {
            if (sk.startsWith('--')) el.style.setProperty(sk, String(sv));
            else el.style[sk] = sv;
          }
        }
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k === 'html') el.innerHTML = v;
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, v);
      }
    }
    append(el, kids);
    return el;
  }
  function append(el, kids) {
    for (const k of kids) {
      if (k === null || k === undefined || k === false) continue;
      if (Array.isArray(k)) append(el, k);
      else el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
    }
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

  // ---------------------------------------------------------------- events
  class Emitter {
    constructor() { this._l = new Map(); }
    on(type, fn) {
      if (!this._l.has(type)) this._l.set(type, new Set());
      this._l.get(type).add(fn);
      return () => this._l.get(type).delete(fn);
    }
    emit(type, ...args) {
      const set = this._l.get(type);
      if (!set) return;
      for (const fn of [...set]) {
        try { fn(...args); } catch (e) { console.error('[IMM] listener error', type, e); }
      }
    }
  }

  /** A Scope collects disposers so a view can tear down everything it bound. */
  class Scope {
    constructor() { this._d = []; }
    add(fn) { if (typeof fn === 'function') this._d.push(fn); return fn; }
    dispose() { const d = this._d; this._d = []; for (const fn of d) { try { fn(); } catch (e) { console.error(e); } } }
  }

  // ---------------------------------------------------------------- storage
  const PREFIX = 'imm.';
  const store = {
    get(key, def) {
      try { const v = localStorage.getItem(PREFIX + key); return v === null ? def : JSON.parse(v); } catch { return def; }
    },
    set(key, val) { try { localStorage.setItem(PREFIX + key, JSON.stringify(val)); } catch { /* private mode */ } },
  };

  // ---------------------------------------------------------------- settings
  const DEFAULTS = {
    triggerMode: 'tap',      // 'tap' = fire on release (scroll-safe), 'instant' = fire on touch (supports piano/hold)
    cellSize: 'm',           // s | m | l
    showNames: true,
    haptics: true,
    faderMode: 'relative',   // 'relative' (no jumps) | 'absolute' (jump to finger)
    confirmDanger: true,
    perfLock: false,         // performance lock: hides destructive actions
    followSelection: true,   // inspector follows Resolume's selection
    previewFps: 4,
    beatLed: true,
  };
  const settings = Object.assign({}, DEFAULTS, store.get('settings', {}));
  const settingsBus = new Emitter();
  IMM.settings = {
    get: (k) => settings[k],
    set(k, v) { settings[k] = v; store.set('settings', settings); settingsBus.emit('change', k, v); settingsBus.emit(k, v); },
    on: (k, fn) => settingsBus.on(k, fn),
    all: () => Object.assign({}, settings),
    reset() { for (const k of Object.keys(settings)) delete settings[k]; Object.assign(settings, DEFAULTS); store.set('settings', settings); settingsBus.emit('change'); },
  };

  // ---------------------------------------------------------------- feedback
  function haptic(ms = 8) {
    if (!settings.haptics) return;
    try { if (navigator.vibrate) navigator.vibrate(ms); } catch { /* ignore */ }
  }

  let toastSeq = 0;
  function toast(msg, kind = 'info', ms = 2600) {
    const root = document.getElementById('toasts');
    if (!root) return;
    const id = ++toastSeq;
    const t = h('div.toast.' + kind, { 'data-id': id }, msg);
    root.appendChild(t);
    requestAnimationFrame(() => t.classList.add('in'));
    setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 300); }, ms);
  }

  // ---------------------------------------------------------------- overlays
  /** Bottom sheet. Returns { el, body, close }. */
  function sheet(title, opts = {}) {
    const root = document.getElementById('overlay-root');
    const scope = new Scope();
    const body = h('div.sheet-body');
    const closeBtn = h('button.sheet-close', { type: 'button', 'aria-label': 'Close' }, '✕');
    const panel = h('div.sheet' + (opts.tall ? '.tall' : ''), { role: 'dialog', 'aria-label': title },
      h('div.sheet-grip'),
      h('div.sheet-head', h('div.sheet-title', title), opts.subtitle ? h('div.sheet-sub', opts.subtitle) : null, closeBtn),
      body);
    const backdrop = h('div.backdrop');
    const wrap = h('div.overlay', backdrop, panel);
    root.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('open'));
    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      scope.dispose();
      wrap.classList.remove('open');
      setTimeout(() => wrap.remove(), 220);
      if (opts.onClose) opts.onClose();
    }
    backdrop.addEventListener('click', close);
    closeBtn.addEventListener('click', close);
    // Swipe down on the grip/head to close.
    let sy = null;
    panel.querySelector('.sheet-head').addEventListener('pointerdown', (e) => { sy = e.clientY; });
    panel.addEventListener('pointerup', (e) => { if (sy !== null && e.clientY - sy > 60) close(); sy = null; });
    return { el: panel, body, close, scope };
  }

  /** Action list sheet: items = [{label, sub, danger, action, disabled}] */
  function menu(title, items, opts = {}) {
    const s = sheet(title, opts);
    for (const it of items) {
      if (!it) continue;
      if (it.section) { s.body.appendChild(h('div.menu-section', it.section)); continue; }
      const b = h('button.menu-item' + (it.danger ? '.danger' : '') + (it.active ? '.active' : ''), { type: 'button', disabled: it.disabled },
        h('span.menu-label', it.label), it.sub ? h('span.menu-sub', it.sub) : null);
      b.addEventListener('click', async () => {
        if (it.keepOpen !== true) s.close();
        if (it.danger && it.confirm !== false && settings.confirmDanger) {
          const ok = await confirmDialog(it.confirmText || `${it.label}?`, it.confirmSub || 'This changes your Resolume composition.');
          if (!ok) return;
        }
        try { await it.action(); } catch (e) { console.error(e); toast(String(e.message || e), 'error'); }
      });
      s.body.appendChild(b);
    }
    return s;
  }

  function confirmDialog(title, sub, okLabel = 'Do it') {
    return new Promise((resolve) => {
      const s = sheet(title, { onClose: () => resolve(false) });
      s.body.appendChild(h('p.confirm-sub', sub || ''));
      const row = h('div.btn-row',
        h('button.btn', { type: 'button', onclick: () => { s.close(); } }, 'Cancel'),
        h('button.btn.danger', { type: 'button', onclick: () => { resolve(true); s.close(); } }, okLabel));
      s.body.appendChild(row);
    });
  }

  function promptDialog(title, value = '', opts = {}) {
    return new Promise((resolve) => {
      let done = false;
      const s = sheet(title, { onClose: () => { if (!done) resolve(null); } });
      const input = h(opts.multiline ? 'textarea.input' : 'input.input', { type: opts.type || 'text', inputmode: opts.inputmode, placeholder: opts.placeholder || '', spellcheck: 'false', autocapitalize: 'off' });
      input.value = value;
      if (opts.hint) s.body.appendChild(h('p.hint', opts.hint));
      s.body.appendChild(input);
      const ok = () => { done = true; resolve(input.value); s.close(); };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !opts.multiline) ok(); });
      s.body.appendChild(h('div.btn-row',
        h('button.btn', { type: 'button', onclick: () => s.close() }, 'Cancel'),
        h('button.btn.primary', { type: 'button', onclick: ok }, opts.okLabel || 'OK')));
      setTimeout(() => { input.focus(); if (input.select) input.select(); }, 250);
    });
  }

  // ---------------------------------------------------------------- gestures
  /**
   * Press handling that tells taps, long-presses and scroll-drags apart.
   * handlers: { down(e), up(e, {moved, long}), tap(e), long(e), cancel() }
   */
  function press(el, handlers, opts = {}) {
    const slop = opts.slop || 10;
    const longMs = opts.longMs || 480;
    let st = null;
    const onDown = (e) => {
      if (e.button !== undefined && e.button > 0) return;
      st = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false, long: false, t: performance.now() };
      if (handlers.down) handlers.down(e);
      if (handlers.long) {
        st.timer = setTimeout(() => {
          if (!st || st.moved) return;
          st.long = true;
          haptic(15);
          handlers.long(e);
        }, longMs);
      }
    };
    const onMove = (e) => {
      if (!st || e.pointerId !== st.id) return;
      if (!st.moved && Math.hypot(e.clientX - st.x, e.clientY - st.y) > slop) {
        st.moved = true;
        clearTimeout(st.timer);
        if (handlers.moved) handlers.moved(e);
      }
    };
    const finish = (e, cancelled) => {
      if (!st || (e && e.pointerId !== st.id)) return;
      clearTimeout(st.timer);
      const s = st;
      st = null;
      if (handlers.up) handlers.up(e, { moved: s.moved || cancelled, long: s.long });
      if (!cancelled && !s.moved && !s.long && handlers.tap) handlers.tap(e);
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', (e) => finish(e, false));
    el.addEventListener('pointercancel', (e) => finish(e, true));
    el.addEventListener('pointerleave', (e) => { if (st && e.pointerType === 'mouse') finish(e, true); });
    el.addEventListener('contextmenu', (e) => { if (handlers.long) e.preventDefault(); });
  }

  // ---------------------------------------------------------------- formatting
  function humanize(key) {
    return String(key).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  function fmtNum(v, step) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return String(v);
    const a = Math.abs(v);
    if (step && step >= 1 && Number.isInteger(step)) return String(Math.round(v));
    if (a >= 1000) return v.toFixed(0);
    if (a >= 100) return v.toFixed(1);
    if (a >= 10) return v.toFixed(2);
    return v.toFixed(2);
  }
  function fmtTime(sec) {
    if (!Number.isFinite(sec)) return '--:--';
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    const r = s - m * 60;
    return `${m}:${r < 10 ? '0' : ''}${r.toFixed(1)}`;
  }
  function debounce(fn, ms) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }
  function rafThrottle(fn) {
    let queued = false, lastArgs;
    return (...a) => {
      lastArgs = a;
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; fn(...lastArgs); });
    };
  }
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /** Convert a Windows/mac path into Resolume's file:/// URL format. */
  function toFileUrl(p) {
    p = String(p || '').trim().replace(/^"|"$/g, '');
    if (!p) return '';
    if (/^(file|source|effect):\/\//i.test(p)) return p;
    p = p.replace(/\\/g, '/');
    if (!p.startsWith('/')) p = '/' + p;
    return 'file://' + p.split('/').map((seg, i) => (i === 1 && /^[a-z]:$/i.test(seg) ? seg : encodeURIComponent(seg))).join('/');
  }

  // Brand lock-up: the Imminence wordmark (SVG sprite in index.html) over a gold hairline.
  function lockup(cls = '') {
    const el = document.createElement('div');
    el.className = 'lockup' + (cls ? ' ' + cls : '');
    el.innerHTML = '<svg class="wordmark" viewBox="0 0 7314 640" role="img" aria-label="Imminence"><use href="#imm-wordmark"/></svg><div class="lockup-line"></div>';
    return el;
  }

  Object.assign(IMM, { lockup, h, clear, Emitter, Scope, store, haptic, toast, sheet, menu, confirmDialog, promptDialog, press, humanize, fmtNum, fmtTime, debounce, rafThrottle, clamp, toFileUrl });
})();
