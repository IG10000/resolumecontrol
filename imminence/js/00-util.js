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
    boothDim: false,         // lowers the whole screen's brightness for dark rooms
    mascot: true,            // Imp, the Imminence mascot, in calm and happy moments
    liveGlow: true,          // live clips breathe on the beat
    gameLayer: true,         // show XP, ranks, badges, the weekly streak and the recap
    sounds: false,           // short chimes for rank-ups, badges and the recap (off: the phone sits in a venue)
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
  // One pattern per meaning (Apple HIG): a tick for fire and cue, a double
  // pulse for success, a long buzz only for danger and a new big file.
  const HAPTICS = { tick: 7, fire: 6, success: [12, 70, 18], warn: [26, 60, 26], danger: 42, select: 5 };
  let iosSwitch = null;
  function haptic(kind = 8) {
    if (!settings.haptics) return;
    const pat = typeof kind === 'string' ? HAPTICS[kind] || 8 : kind;
    try {
      if (navigator.vibrate) { navigator.vibrate(pat); return; }
      // iPhone Safari has no Vibration API. Toggling a hidden native switch makes
      // iOS play its own tick. Not an official API, so it may stop working; it fails silently.
      if (!iosSwitch && /iP(hone|ad|od)/.test(navigator.userAgent || '')) {
        const id = 'imm-haptic-switch';
        const input = document.createElement('input');
        input.type = 'checkbox'; input.id = id; input.setAttribute('switch', '');
        const label = document.createElement('label');
        label.htmlFor = id; label.className = 'haptic-switch'; label.setAttribute('aria-hidden', 'true');
        label.appendChild(input);
        document.body.appendChild(label);
        iosSwitch = label;
      }
      if (iosSwitch) {
        const n = Array.isArray(pat) ? Math.ceil(pat.length / 2) : 1;
        for (let i = 0; i < n; i++) setTimeout(() => iosSwitch.click(), i * 90);
      }
    } catch { /* ignore */ }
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

  // ---------------------------------------------------------------- Imp, the Imminence mascot
  // A small gold LED pixel with square eyes and two little horns. It only shows
  // up in calm or happy moments (empty states, the PIN screen, an upload landing,
  // a saved show), never in errors, warnings or on the clip grid.
  // moods: sleep | wake | happy | proud
  const IMP_SVG = '<svg class="imp-svg" viewBox="0 0 64 64" aria-hidden="true">' +
    '<ellipse class="imp-shadow" cx="32" cy="60" rx="16" ry="2.6" fill="rgba(0,0,0,.45)" stroke="none"/>' +
    '<g class="imp-body">' +
    '<path d="M17 15 L21.5 4 L27 13.5 Z M37 13.5 L42.5 4 L47 15 Z" fill="#C99B2E" stroke="none"/>' +
    '<rect x="18" y="49" width="8" height="7" rx="2.5" fill="#A8801F" stroke="none"/><rect x="38" y="49" width="8" height="7" rx="2.5" fill="#A8801F" stroke="none"/>' +
    '<rect x="9" y="12" width="46" height="41" rx="13" fill="url(#imp-gold)" stroke="none"/>' +
    '<path d="M20.5 12.5v40M32 12.5v40M43.5 12.5v40M9.5 22.5h45M9.5 32.5h45M9.5 42.5h45" stroke="rgba(26,18,6,.13)" stroke-width="1"/>' +
    '<rect x="11" y="14" width="42" height="9" rx="4.5" fill="rgba(255,250,225,.32)" stroke="none"/>' +
    '<circle cx="16.5" cy="40" r="3" fill="rgba(214,108,64,.38)" stroke="none"/><circle cx="47.5" cy="40" r="3" fill="rgba(214,108,64,.38)" stroke="none"/>' +
    '<g class="imp-eyes-open" fill="#1A1206" stroke="none"><rect class="imp-eye" x="20" y="26" width="7" height="9" rx="1.6"/><rect class="imp-eye" x="37" y="26" width="7" height="9" rx="1.6"/>' +
    '<rect x="21.4" y="27.2" width="2.2" height="2.6" rx=".6" fill="#FFF6D8"/><rect x="38.4" y="27.2" width="2.2" height="2.6" rx=".6" fill="#FFF6D8"/></g>' +
    '<path class="imp-eyes-happy" d="M19 33 q4.5 -6.5 9 0 M36 33 q4.5 -6.5 9 0" stroke="#1A1206" stroke-width="3" fill="none"/>' +
    '<path class="imp-eyes-sleep" d="M19.5 31.5 h8 M36.5 31.5 h8" stroke="#1A1206" stroke-width="3" fill="none"/>' +
    '<path class="imp-mouth" d="M28.5 41 q3.5 3 7 0" stroke="#1A1206" stroke-width="2.4" fill="none"/>' +
    '</g>' +
    '<path class="imp-z" d="M50 6 h6 l-6 7 h6" stroke="#E3C25F" stroke-width="2" fill="none"/>' +
    '<path class="imp-spark" d="M56 18 l1.6 4 4 1.6 -4 1.6 -1.6 4 -1.6 -4 -4 -1.6 4 -1.6 Z M6 10 l1 2.5 2.5 1 -2.5 1 -1 2.5 -1 -2.5 -2.5 -1 2.5 -1 Z" fill="#F7E8A8" stroke="none"/>' +
    '<defs><linearGradient id="imp-gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F7E8A8"/><stop offset=".45" stop-color="#E3C25F"/><stop offset="1" stop-color="#B8891F"/></linearGradient></defs>' +
    '</svg>';
  /** Imp in a mood. Returns null when the mascot is switched off. */
  function imp(mood = 'wake', size = 72, opts = {}) {
    if (!settings.mascot && !opts.always) return null;
    const el = document.createElement('div');
    el.className = 'imp ' + mood;
    el.style.setProperty('--imp', size + 'px');
    el.innerHTML = IMP_SVG;
    return el;
  }

  // ---------------------------------------------------------------- tonight: a small tally of the show
  // Clips fired, uploads delivered and when the app first went live. It starts
  // over after 8 hours without use, so each show gets its own count.
  const tonightBus = new Emitter();
  const tonight = {
    data() {
      let t = store.get('tonight', null);
      if (!t || Date.now() - (t.last || 0) > 8 * 3600e3) t = { fired: 0, delivered: 0, since: 0, last: Date.now() };
      return t;
    },
    bump(key, n = 1) {
      const t = tonight.data();
      t[key] = (t[key] || 0) + n;
      t.last = Date.now();
      store.set('tonight', t);
      tonightBus.emit('change', t);
    },
    live() {
      const t = tonight.data();
      if (!t.since) t.since = Date.now();
      t.last = Date.now();
      store.set('tonight', t);
    },
    on: (fn) => tonightBus.on('change', fn),
  };

  /** A short, self-dismissing moment of celebration (an upload landed, the show saved). */
  function celebrate(text, mood = 'happy') {
    const root = document.getElementById('toasts');
    if (!root) return;
    const face = imp(mood, 34);
    const t = h('div.toast.ok.cheer', face, h('span', text));
    root.appendChild(t);
    requestAnimationFrame(() => t.classList.add('in'));
    haptic('success');
    setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 300); }, 2600);
  }

  /** Press and hold to arm a dangerous button: a ring fills over `ms`, then fn runs.
      Letting go early cancels. Keeps one-tap mistakes off Disconnect all and New. */
  function holdToArm(btn, fn, ms = 600) {
    btn.classList.add('hold-arm');
    btn.style.setProperty('--hold-ms', ms + 'ms');
    let t = 0;
    const cancel = () => { clearTimeout(t); btn.classList.remove('arming'); };
    btn.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      btn.classList.add('arming');
      haptic('select');
      t = setTimeout(() => { btn.classList.remove('arming'); haptic('danger'); fn(); }, ms);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, cancel));
    btn.addEventListener('click', (e) => e.preventDefault());
    btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
    return btn;
  }

  Object.assign(IMM, { holdToArm, imp, tonight, celebrate, lockup, h, clear, Emitter, Scope, store, haptic, toast, sheet, menu, confirmDialog, promptDialog, press, humanize, fmtNum, fmtTime, debounce, rafThrottle, clamp, toFileUrl });
})();
