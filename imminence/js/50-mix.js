/* Imminence · MIX view: master, crossfader, tempo, and a strip per layer / group. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { h, clear, params, press, haptic, Scope, model, ui } = IMM;
  const ops = model.ops;

  const root = document.getElementById('view-mix');
  let scope = new Scope();

  function build() {
    scope.dispose();
    scope = new Scope();
    clear(root);
    const c = model.comp;
    if (!c) { root.appendChild(h('div.empty-state', h('p', 'Waiting for Resolume…'))); return; }
    const wrap = h('div.stack');

    // ---- master
    {
      const s = ui.section('Composition', 'mix.comp');
      const right = h('div.card-right');
      if (c.bypassed) right.appendChild(ui.toggle(scope, c.bypassed, { label: 'BYPASS', cls: 'pill byp', title: 'Composition bypass' }));
      s.card.querySelector('.card-head').insertBefore(right, s.card.querySelector('.chev'));
      if (c.master) s.body.appendChild(ui.fader(scope, c.master, { label: 'Master', big: true, accent: true }));
      if (c.video && c.video.opacity) s.body.appendChild(ui.fader(scope, c.video.opacity, { label: 'Video opacity' }));
      if (c.audio && c.audio.volume) s.body.appendChild(ui.fader(scope, c.audio.volume, { label: 'Audio volume' }));
      if (c.speed) s.body.appendChild(ui.fader(scope, c.speed, { label: 'Speed' }));
      wrap.appendChild(s.card);
    }

    // ---- crossfader
    const xf = c.crossfader;
    if (xf && xf.phase) {
      const s = ui.section('Crossfader', 'mix.xf');
      const a = xf.sidea ? ui.eventButton(scope, xf.sidea, 'A', { cls: 'xf-side' }) : null;
      const b = xf.sideb ? ui.eventButton(scope, xf.sideb, 'B', { cls: 'xf-side' }) : null;
      s.body.appendChild(h('div.xf-row', a, ui.fader(scope, xf.phase, { big: true, label: 'A ⟷ B' }), b));
      const opts = h('div.params');
      if (xf.behaviour) opts.appendChild(ui.row(scope, 'Behaviour', xf.behaviour));
      if (xf.curve) opts.appendChild(ui.row(scope, 'Curve', xf.curve));
      if (xf.mixer) ui.autoParams(scope, opts, xf.mixer);
      s.body.appendChild(opts);
      wrap.appendChild(s.card);
    }

    // ---- tempo
    const tc = c.tempocontroller;
    if (tc && tc.tempo) {
      const s = ui.section('Tempo', 'mix.tempo');
      s.body.appendChild(IMM.tempoPanel(scope, tc));
      wrap.appendChild(s.card);
    }

    // ---- layers & groups
    wrap.appendChild(h('div.list-title', 'Layers'));
    for (const r of model.rows()) {
      if (r.type === 'group') {
        wrap.appendChild(groupStrip(r.group));
        for (const l of [...r.layers].reverse()) wrap.appendChild(layerStrip(l, true));
      } else wrap.appendChild(layerStrip(r.layer, false));
    }
    root.appendChild(wrap);
  }

  function layerStrip(l, inGroup) {
    const name = h('button.strip-name', { type: 'button' }, model.layerName(l));
    scope.add(params.watch(l.name, () => { name.textContent = model.layerName(l); }));
    press(name, { tap: () => { ops.layerSelect(l); haptic(); }, long: () => IMM.app.inspect({ kind: 'layer', id: l.id }, true) });
    const clearBtn = h('button.btn.sm', { type: 'button', onclick: () => { ops.layerClear(l); haptic(); } }, '✕');
    const strip = h('div.strip' + (inGroup ? '.ingroup' : ''), { 'data-layer': l.id },
      h('div.strip-head', name,
        l.crossfadergroup ? ui.choice(scope, l.crossfadergroup, { title: 'Crossfader group', labels: (o) => (/off|none/i.test(o) ? '–' : o) }) : null,
        l.bypassed ? ui.toggle(scope, l.bypassed, { label: 'B', cls: 'sq byp', title: 'Bypass' }) : null,
        l.solo ? ui.toggle(scope, l.solo, { label: 'S', cls: 'sq solo', title: 'Solo' }) : null,
        clearBtn),
      l.master ? ui.fader(scope, l.master, { label: 'Master' }) : null,
      l.video && l.video.opacity ? ui.fader(scope, l.video.opacity, { label: 'Opacity', compact: true }) : null,
      l.audio && l.audio.volume ? ui.fader(scope, l.audio.volume, { label: 'Volume', compact: true }) : null);
    if (l.selected) scope.add(params.watch(l.selected, (p) => strip.classList.toggle('sel', !!(p && p.value))));
    if (l.bypassed) scope.add(params.watch(l.bypassed, (p) => strip.classList.toggle('bypassed', !!(p && p.value))));
    return strip;
  }

  function groupStrip(g) {
    const name = h('button.strip-name', { type: 'button' }, h('span.gh-tag', 'GROUP'), ' ', model.groupName(g));
    press(name, { tap: () => { ops.groupSelect(g); haptic(); }, long: () => IMM.app.inspect({ kind: 'layergroup', id: g.id }, true) });
    const strip = h('div.strip.group', { 'data-group': g.id },
      h('div.strip-head', name,
        g.crossfadergroup ? ui.choice(scope, g.crossfadergroup, { title: 'Crossfader group', labels: (o) => (/off|none/i.test(o) ? '–' : o) }) : null,
        g.bypassed ? ui.toggle(scope, g.bypassed, { label: 'B', cls: 'sq byp', title: 'Bypass' }) : null,
        g.solo ? ui.toggle(scope, g.solo, { label: 'S', cls: 'sq solo' }) : null,
        h('button.btn.sm', { type: 'button', onclick: () => { ops.groupClear(g); haptic(); } }, '✕')),
      g.master ? ui.fader(scope, g.master, { label: 'Group master' }) : null,
      g.speed ? ui.fader(scope, g.speed, { label: 'Group speed', compact: true }) : null);
    if (g.selected) scope.add(params.watch(g.selected, (p) => strip.classList.toggle('sel', !!(p && p.value))));
    return strip;
  }

  // ------------------------------------------------------------------ tempo panel (shared with the BPM sheet)
  IMM.tempoPanel = function tempoPanel(sc, tc) {
    const big = h('button.tempo-big', { type: 'button' }, '---');
    sc.add(params.watch(tc.tempo, (p) => { big.textContent = p ? Number(p.value).toFixed(2) : '---'; }));
    big.addEventListener('click', () => ui.exactValue(params.get(tc.tempo.id), 'BPM'));
    const nudge = (d) => { const p = params.get(tc.tempo.id); params.set(tc.tempo.id, Math.round((Number(p.value) + d) * 100) / 100); haptic(); };
    const scale = (f) => { const p = params.get(tc.tempo.id); params.set(tc.tempo.id, Math.round(Number(p.value) * f * 100) / 100); haptic(); };
    const btn = (label, fn, cls = '') => h('button.btn' + cls, { type: 'button', onclick: fn }, label);
    const tap = tc.tempo_tap ? ui.eventButton(sc, tc.tempo_tap, 'TAP', { cls: 'tap-big' }) : null;
    const panel = h('div.tempo-panel',
      h('div.tempo-top', btn('−1', () => nudge(-1), '.sq'), btn('−.1', () => nudge(-0.1), '.sq'), big, btn('+.1', () => nudge(0.1), '.sq'), btn('+1', () => nudge(1), '.sq')),
      tap,
      h('div.btn-grid',
        btn('÷2', () => scale(0.5)), btn('×2', () => scale(2)),
        tc.resync ? ui.eventButton(sc, tc.resync, 'RESYNC') : null,
        tc.tempo_pull ? ui.eventButton(sc, tc.tempo_pull, '◀ NUDGE') : null,
        tc.tempo_push ? ui.eventButton(sc, tc.tempo_push, 'NUDGE ▶') : null,
        tc.play_state ? ui.choice(sc, tc.play_state, { title: 'Tempo play state' }) : null),
      ui.fader(sc, tc.tempo, { label: 'Tempo', compact: true }));
    return panel;
  };

  let dirty = true;
  model.on('structure', () => {
    if (IMM.app && IMM.app.current === 'mix') { dirty = false; build(); } else dirty = true;
  });
  IMM.mix = { build, show() { if (dirty) { dirty = false; build(); } } };
})();
