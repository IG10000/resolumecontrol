/* Imminence · touch controls bound to Resolume parameters. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { h, params, press, haptic, fmtNum, humanize, clamp, sheet, toast, promptDialog } = IMM;

  // ------------------------------------------------------------------ value helpers
  function view(p) { return (p && p.view) || {}; }
  function displayValue(p) {
    if (!p) return '';
    const v = view(p);
    switch (p.valuetype) {
      case 'ParamRange': case 'ParamNumber': {
        const mul = v.multiplier || 1;
        let n = (Number(p.value) || 0) * mul;
        const step = v.step ? v.step * mul : 0;
        return fmtNum(n, step) + (v.suffix ? (v.suffix.length > 2 ? ' ' : '') + v.suffix : '');
      }
      case 'ParamBoolean': return p.value ? 'On' : 'Off';
      case 'ParamChoice': case 'ParamState': return String(p.value);
      default: return p.value === undefined ? '' : String(p.value);
    }
  }
  const range = (p) => {
    const lo = typeof p.in === 'number' && p.in > p.min ? p.in : p.min;
    const hi = typeof p.out === 'number' && p.out < p.max ? p.out : p.max;
    return [Number.isFinite(lo) ? lo : 0, Number.isFinite(hi) ? hi : 1];
  };
  const norm = (p) => { const [lo, hi] = range(p); return hi === lo ? 0 : clamp((p.value - lo) / (hi - lo), 0, 1); };

  // ------------------------------------------------------------------ fader
  /**
   * Horizontal fader. Relative drag by default (never jumps on touch — safe live).
   * Drag far up/down from the fader while moving for fine control. Double-tap resets.
   */
  function fader(scope, param, opts = {}) {
    if (!param) return h('div.fader.missing');
    const id = param.id;
    const fill = h('div.fader-fill');
    const thumb = h('div.fader-thumb');
    const center = h('div.fader-center');
    const valueEl = h('span.fader-value');
    const labelEl = opts.label ? h('span.fader-label', opts.label) : null;
    const track = h('div.fader-track', fill, center, thumb);
    const el = h('div.fader' + (opts.big ? '.big' : '') + (opts.compact ? '.compact' : '') + (opts.accent ? '.accent' : ''),
      { 'data-param': id }, h('div.fader-head', labelEl, valueEl), track);
    let bipolar = false;

    const render = (p) => {
      if (!p) return;
      const [lo, hi] = range(p);
      bipolar = lo < 0 && hi > 0 && opts.bipolar !== false;
      const n = norm(p);
      if (bipolar) {
        const z = (0 - lo) / (hi - lo);
        fill.style.left = (Math.min(n, z) * 100) + '%';
        fill.style.width = (Math.abs(n - z) * 100) + '%';
        center.style.left = (z * 100) + '%';
        center.hidden = false;
      } else {
        fill.style.left = '0';
        fill.style.width = (n * 100) + '%';
        center.hidden = true;
      }
      thumb.style.left = (n * 100) + '%';
      valueEl.textContent = opts.format ? opts.format(p) : displayValue(p);
    };
    scope.add(params.watch(param, render));

    let drag = null;
    let lastTap = 0;
    track.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      const p = params.get(id);
      if (!p) return;
      const rect = track.getBoundingClientRect();
      const now = performance.now();
      if (now - lastTap < 300) { // double tap → reset
        lastTap = 0;
        params.reset(id);
        haptic(12);
        toast(`${opts.label || 'Parameter'} reset`, 'info', 1000);
        return;
      }
      lastTap = now;
      const [lo, hi] = range(p);
      drag = { x: e.clientX, y: e.clientY, v: Number(p.value) || 0, lo, hi, w: rect.width, left: rect.left, pid: e.pointerId, active: false };
      if (IMM.settings.get('faderMode') === 'absolute') {
        drag.active = true;
        const v = lo + clamp((e.clientX - rect.left) / rect.width, 0, 1) * (hi - lo);
        drag.v = v; drag.x = e.clientX;
        params.set(id, v, { throttle: 30, hold: 500 });
        el.classList.add('dragging');
        try { track.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      }
    });
    track.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pid) return;
      const dx = e.clientX - drag.x;
      if (!drag.active) {
        if (Math.abs(dx) < 4) return;
        drag.active = true;
        drag.x = e.clientX;
        el.classList.add('dragging');
        try { track.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        return;
      }
      // Fine control: the further the finger strays vertically, the finer the move.
      const off = Math.abs(e.clientY - drag.y);
      const gain = off > 140 ? 0.05 : off > 70 ? 0.2 : 1;
      el.classList.toggle('fine', gain < 1);
      let v = drag.v + (dx / drag.w) * (drag.hi - drag.lo) * gain;
      v = clamp(v, drag.lo, drag.hi);
      const step = view(params.get(id)).step;
      if (step && step >= 1) v = Math.round(v / step) * step;
      drag.v = v;
      drag.x = e.clientX;
      params.set(id, v, { throttle: 30, hold: 500 });
      if (opts.onChange) opts.onChange(v);
    });
    const end = (e) => {
      if (!drag || (e && e.pointerId !== drag.pid)) return;
      if (drag.active) { params.flush(id); params.holdLocal(id, 350); }
      drag = null;
      el.classList.remove('dragging', 'fine');
    };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);

    if (labelEl || opts.menu !== false) {
      press(el.querySelector('.fader-head'), { long: () => paramMenu(params.get(id), opts.label), tap: () => { if (opts.tapValue !== false) exactValue(params.get(id), opts.label); } });
    }
    return el;
  }

  async function exactValue(p, label) {
    if (!p) return;
    const v = view(p);
    const mul = v.multiplier || 1;
    if (p.valuetype === 'ParamRange' || p.valuetype === 'ParamNumber') {
      const cur = (Number(p.value) || 0) * mul;
      const s = await promptDialog(`${label || 'Value'}${v.suffix ? ' (' + v.suffix + ')' : ''}`, String(Math.round(cur * 1000) / 1000), { inputmode: 'decimal', type: 'text', hint: p.valuetype === 'ParamRange' ? `Range ${fmtNum(p.min * mul)} … ${fmtNum(p.max * mul)}` : null });
      if (s === null || s.trim() === '') return;
      const n = parseFloat(s.replace(',', '.'));
      if (!Number.isFinite(n)) { toast('Not a number', 'error'); return; }
      let val = n / mul;
      if (p.valuetype === 'ParamRange') val = clamp(val, p.min, p.max);
      if (p.valuetype === 'ParamNumber') val = Math.round(val);
      params.set(p.id, val);
    } else if (p.valuetype === 'ParamString' || p.valuetype === 'ParamText' || p.valuetype === 'ParamFile') {
      const s = await promptDialog(label || 'Value', p.value || '', { multiline: p.valuetype === 'ParamText' });
      if (s !== null) params.set(p.id, s);
    }
  }

  const PHASE = [
    ['static', 'Static (no animation)'], ['timeline', 'Timeline'], ['bpm_sync', 'BPM Sync'], ['composition_fft', 'Audio FFT · Composition'],
    ['external_fft', 'Audio FFT · External'], ['entity_fft', 'Audio FFT · This clip/layer'], ['crossfader', 'Crossfader'],
    ['clip_position', 'Clip position'], ['transition', 'Transition'], ['dashboard', 'Dashboard dial'],
  ];

  /** Long-press menu for any parameter: exact value, reset, animation source. */
  async function paramMenu(p, label) {
    if (!p) return;
    const s = sheet(label || 'Parameter', { subtitle: `${p.valuetype.replace('Param', '')} · ${displayValue(p)}` });
    const add = (lbl, fn, cls = '') => {
      const b = h('button.menu-item' + cls, { type: 'button' }, h('span.menu-label', lbl));
      b.addEventListener('click', async () => { try { await fn(); } catch (e) { toast(e.message || String(e), 'error'); } });
      s.body.appendChild(b);
      return b;
    };
    if (['ParamRange', 'ParamNumber', 'ParamString', 'ParamText', 'ParamFile'].includes(p.valuetype)) add('Set exact value…', () => { s.close(); exactValue(p, label); });
    if (p.valuetype !== 'ParamEvent') {
      add('Reset to default', () => { params.reset(p.id); s.close(); toast('Reset', 'info', 900); });
      add('Reset value + animation', async () => { await IMM.model.ops.resetParam(p.id, true); s.close(); toast('Reset incl. animation', 'info', 900); });
    }
    if (p.valuetype === 'ParamRange') {
      const holder = h('div');
      s.body.appendChild(holder);
      try {
        const ps = await IMM.model.ops.phaseSource(p.id);
        holder.appendChild(h('div.menu-section', 'Animation source'));
        for (const [key, name] of PHASE) {
          const b = h('button.menu-item' + (ps && ps.phase_source === key ? '.active' : ''), { type: 'button' }, h('span.menu-label', name));
          b.addEventListener('click', async () => {
            let dial;
            if (key === 'dashboard') {
              const d = await promptDialog('Dashboard dial (1-8)', '1', { inputmode: 'numeric' });
              if (!d) return;
              dial = clamp(parseInt(d, 10) || 1, 1, 8);
            }
            try { await IMM.model.ops.setPhaseSource(p.id, key, dial); toast(`Animation: ${name}`, 'ok', 1200); s.close(); } catch (e) { toast(e.message, 'error'); }
          });
          holder.appendChild(b);
        }
        if (ps && ps.parameters) {
          holder.appendChild(h('div.menu-section', 'Animation settings'));
          const box = h('div.params');
          autoParams(s.scope, box, ps.parameters);
          holder.appendChild(box);
        }
      } catch { /* phase-source API not available in this Resolume version */ }
    }
  }

  // ------------------------------------------------------------------ other controls
  function toggle(scope, param, opts = {}) {
    if (!param) return h('span');
    const id = param.id;
    const b = h('button.toggle', { type: 'button', class: opts.cls, 'data-param': id }, opts.label || '');
    scope.add(params.watch(param, (p) => {
      const on = !!(p && p.value);
      b.classList.toggle('on', opts.invert ? !on : on);
      if (!opts.label) b.textContent = on ? 'On' : 'Off';
    }));
    press(b, {
      tap: () => { const p = params.get(id); params.set(id, !(p && p.value)); haptic(); },
      long: () => paramMenu(params.get(id), opts.title || opts.label),
    });
    return b;
  }

  function choice(scope, param, opts = {}) {
    if (!param) return h('span');
    const id = param.id;
    const p0 = params.get(id) || param;
    const options = p0.options || [];
    const short = options.length <= (opts.maxSeg || 4) && options.join('').length <= (opts.maxChars || 26);
    if (short && !opts.select) {
      const seg = h('div.seg', { 'data-param': id });
      const btns = options.map((o, i) => {
        const b = h('button.seg-btn', { type: 'button' }, opts.labels ? opts.labels(o, i) : o);
        b.addEventListener('click', () => { params.set(id, i); haptic(); });
        seg.appendChild(b);
        return b;
      });
      scope.add(params.watch(param, (p) => { btns.forEach((b, i) => b.classList.toggle('on', p && p.index === i)); }));
      press(seg, { long: () => paramMenu(params.get(id), opts.title) });
      return seg;
    }
    const sel = h('select.select', { 'data-param': id });
    options.forEach((o, i) => sel.appendChild(h('option', { value: i }, o)));
    sel.addEventListener('change', () => { params.set(id, parseInt(sel.value, 10)); haptic(); });
    scope.add(params.watch(param, (p) => {
      if (!p) return;
      if (p.options && p.options.length !== sel.options.length) {
        IMM.clear(sel);
        p.options.forEach((o, i) => sel.appendChild(h('option', { value: i }, o)));
      }
      sel.value = String(p.index);
    }));
    return sel;
  }

  function color(scope, param) {
    const id = param.id;
    const input = h('input.color', { type: 'color' });
    const sw = h('div.swatches');
    const wrap = h('div.color-wrap', { 'data-param': id }, input, sw);
    const apply = (hex) => {
      const cur = String((params.get(id) || {}).value || '#ffffffff');
      const alpha = cur.length === 9 ? cur.slice(7) : '';
      params.set(id, hex.slice(0, 7) + (hex.length === 9 ? hex.slice(7) : alpha), { throttle: 40 });
    };
    input.addEventListener('input', () => apply(input.value));
    scope.add(params.watch(param, (p) => {
      if (!p) return;
      const v = String(p.value || '#000000');
      if (/^#[0-9a-f]{6}/i.test(v)) input.value = v.slice(0, 7);
      if (Array.isArray(p.palette) && sw.childElementCount !== p.palette.length) {
        IMM.clear(sw);
        for (const c of p.palette) {
          const b = h('button.swatch', { type: 'button', style: { background: String(c).slice(0, 7) }, 'aria-label': c });
          b.addEventListener('click', () => { apply(String(c)); haptic(); });
          sw.appendChild(b);
        }
      }
    }));
    return wrap;
  }

  function text(scope, param, opts = {}) {
    const id = param.id;
    const multi = param.valuetype === 'ParamText';
    const input = h(multi ? 'textarea.input' : 'input.input', { type: 'text', spellcheck: 'false', 'data-param': id });
    let editing = false;
    input.addEventListener('focus', () => { editing = true; });
    input.addEventListener('blur', () => { editing = false; commit(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !multi) input.blur(); });
    if (opts.live) input.addEventListener('input', () => params.set(id, input.value, { throttle: 120, hold: 800 }));
    const commit = () => { const p = params.get(id); if (!p || p.value !== input.value) params.set(id, input.value); };
    scope.add(params.watch(param, (p) => { if (!editing && p) input.value = p.value === undefined ? '' : String(p.value); }));
    return input;
  }

  function eventButton(scope, param, label, opts = {}) {
    const id = param.id;
    const b = h('button.btn.event', { type: 'button', class: opts.cls, 'data-param': id }, label);
    b.addEventListener('pointerdown', (e) => { if (e.button > 0) return; params.eventDown(id); b.classList.add('down'); haptic(); });
    const up = () => { if (b.classList.contains('down')) { params.eventUp(id); b.classList.remove('down'); } };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('pointerleave', up);
    return b;
  }

  function number(scope, param, opts = {}) {
    const id = param.id;
    const val = h('button.num-val', { type: 'button' });
    const dec = h('button.btn.sq', { type: 'button' }, '−');
    const inc = h('button.btn.sq', { type: 'button' }, '+');
    const step = () => (view(params.get(id)).step || 1);
    dec.addEventListener('click', () => { const p = params.get(id); params.set(id, (Number(p.value) || 0) - step()); haptic(); });
    inc.addEventListener('click', () => { const p = params.get(id); params.set(id, (Number(p.value) || 0) + step()); haptic(); });
    val.addEventListener('click', () => exactValue(params.get(id), opts.label));
    scope.add(params.watch(param, (p) => { val.textContent = displayValue(p); }));
    return h('div.stepper', { 'data-param': id }, dec, val, inc);
  }

  /** Pick a control for any parameter type. */
  function control(scope, param, opts = {}) {
    const p = params.get(param.id) || param;
    switch (p.valuetype) {
      case 'ParamRange':
        if ((view(p).control_type || '').includes('spinner')) return number(scope, param, opts);
        return fader(scope, param, Object.assign({ label: opts.label }, opts));
      case 'ParamNumber': return number(scope, param, opts);
      case 'ParamBoolean': return toggle(scope, param, { title: opts.label });
      case 'ParamChoice': case 'ParamState': return choice(scope, param, { title: opts.label });
      case 'ParamColor': return color(scope, param);
      case 'ParamString': case 'ParamText': return text(scope, param, opts);
      case 'ParamFile': return text(scope, param, opts);
      case 'ParamEvent': return eventButton(scope, param, opts.label || 'Trigger');
      default: return h('span.dim', String(p.value));
    }
  }

  /** A labelled row: label on the left (long-press for menu), control on the right. */
  function row(scope, label, param, opts = {}) {
    if (!param || typeof param.id !== 'number') return null;
    const p = params.get(param.id) || param;
    if (p.valuetype === 'ParamRange' && !(view(p).control_type || '').includes('spinner')) {
      return h('div.prow.prow-fader', fader(scope, param, Object.assign({ label }, opts)));
    }
    if (p.valuetype === 'ParamEvent') return h('div.prow', h('span.prow-label', label), eventButton(scope, param, opts.button || label));
    const lab = h('span.prow-label', label);
    press(lab, { long: () => paramMenu(params.get(param.id), label) });
    return h('div.prow' + (p.valuetype === 'ParamText' ? '.prow-col' : ''), lab, control(scope, param, Object.assign({ label }, opts)));
  }

  const SKIP = new Set(['id', 'selected', 'connected', 'clips', 'layers', 'columns', 'decks', 'layergroups', 'effects', 'thumbnail', 'fileinfo', 'description', 'active_clip', 'display_name', 'name', 'is_user_removable', 'idstring', 'closed']);

  /**
   * Render every parameter found in an object, recursing into sub-objects.
   * This is what makes the app future-proof: anything Resolume exposes shows up.
   */
  function autoParams(scope, container, obj, opts = {}) {
    if (!obj || typeof obj !== 'object') return container;
    const skip = opts.skip || SKIP;
    for (const [key, val] of Object.entries(obj)) {
      if (!val || typeof val !== 'object' || skip.has(key) || key.startsWith('_')) continue;
      const label = (opts.labels && opts.labels[key]) || humanize(key);
      if (typeof val.valuetype === 'string' && typeof val.id === 'number') {
        const r = row(scope, label, val);
        if (r) container.appendChild(r);
      } else if (!Array.isArray(val) && opts.depth !== 0) {
        const sub = h('div.params.sub');
        autoParams(scope, sub, val, Object.assign({}, opts, { depth: (opts.depth || 3) - 1, labels: null }));
        if (sub.childElementCount) container.appendChild(h('div.subgroup', h('div.subgroup-title', label), sub));
      }
    }
    return container;
  }

  /** Collapsible card. Open state is remembered per key. */
  function section(title, key, opts = {}) {
    const state = IMM.store.get('sec', {});
    const open = key && key in state ? state[key] : opts.open !== false;
    const body = h('div.card-body');
    const head = h('button.card-head', { type: 'button' }, h('span.card-title', title), opts.badge ? h('span.badge', opts.badge) : null, opts.right || null, h('span.chev'));
    const card = h('section.card' + (open ? '.open' : ''), head, body);
    head.addEventListener('click', (e) => {
      if (e.target.closest('.card-right')) return;
      const now = !card.classList.contains('open');
      card.classList.toggle('open', now);
      if (key) { const st = IMM.store.get('sec', {}); st[key] = now; IMM.store.set('sec', st); }
    });
    return { card, body };
  }

  IMM.ui = { fader, toggle, choice, color, text, eventButton, number, control, row, autoParams, section, paramMenu, exactValue, displayValue, norm };
})();
