/* Imminence · INSPECT view: every property of a clip, layer, group or the composition. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { h, clear, params, press, haptic, toast, menu, promptDialog, Scope, model, ui, settings } = IMM;
  const ops = model.ops;

  const root = document.getElementById('view-inspect');
  let scope = new Scope();
  let target = { kind: 'composition' };
  let pinned = false; // user picked a target manually; still follows if followSelection

  const targetBar = h('div.target-bar');
  const body = h('div.stack.inspect-body');
  root.append(targetBar, body);

  function resolve(t) {
    if (!model.comp) return null;
    switch (t.kind) {
      case 'clip': return model.clips.get(t.id) || null;
      case 'layer': return model.layers.get(t.id) || null;
      case 'layergroup': return model.groups.get(t.id) || null;
      default: return model.comp;
    }
  }

  function setTarget(t, fromUser) {
    target = t;
    if (fromUser) pinned = true;
    build();
  }

  // Follow Resolume's selection.
  model.on('selection', (sel) => {
    if (!settings.get('followSelection')) { renderTargetBar(); return; }
    if (sel.clip && !model.isEmptyClip(sel.clip)) target = { kind: 'clip', id: sel.clip.id };
    else if (sel.group && !sel.layer) target = { kind: 'layergroup', id: sel.group.id };
    else if (sel.layer) target = { kind: 'layer', id: sel.layer.id };
    if (IMM.app && IMM.app.current === 'inspect') build(); else dirty = true;
  });
  let dirty = true;
  model.on('structure', () => { if (IMM.app && IMM.app.current === 'inspect') build(); else dirty = true; });
  model.on('clip', (c) => { if (target.kind === 'clip' && target.id === c.id && IMM.app.current === 'inspect') build(); });

  function renderTargetBar() {
    clear(targetBar);
    const sel = model.selection;
    const chips = [{ kind: 'composition', label: 'Composition' }];
    if (sel.group) chips.push({ kind: 'layergroup', id: sel.group.id, label: model.groupName(sel.group) });
    if (sel.layer) chips.push({ kind: 'layer', id: sel.layer.id, label: model.layerName(sel.layer) });
    if (sel.clip && !model.isEmptyClip(sel.clip)) chips.push({ kind: 'clip', id: sel.clip.id, label: model.clipName(sel.clip) || 'Clip' });
    if (target.kind !== 'composition' && !chips.some((c) => c.kind === target.kind && c.id === target.id)) {
      const o = resolve(target);
      if (o) chips.push({ kind: target.kind, id: target.id, label: target.kind === 'clip' ? model.clipName(o) : target.kind === 'layer' ? model.layerName(o) : model.groupName(o) });
    }
    for (const c of chips) {
      const on = c.kind === target.kind && (c.kind === 'composition' || c.id === target.id);
      const kindLabel = c.kind === 'composition' ? null : h('span.chip-kind', c.kind === 'layergroup' ? 'GROUP' : c.kind.toUpperCase());
      const b = h('button.chip' + (on ? '.on' : ''), { type: 'button', 'data-kind': c.kind }, kindLabel, kindLabel ? ' ' : null, c.label);
      b.addEventListener('click', () => setTarget({ kind: c.kind, id: c.id }, true));
      targetBar.appendChild(b);
    }
  }

  function build() {
    dirty = false;
    scope.dispose();
    scope = new Scope();
    clear(body);
    renderTargetBar();
    const obj = resolve(target);
    if (!obj) {
      if (model.comp) { target = { kind: 'composition' }; return build(); }
      body.appendChild(h('div.empty-state', h('p', 'Waiting for Resolume…')));
      return;
    }
    if (target.kind === 'clip') buildClip(obj);
    else if (target.kind === 'layer') buildLayer(obj);
    else if (target.kind === 'layergroup') buildGroup(obj);
    else buildComposition(obj);
  }

  // ------------------------------------------------------------------ shared pieces
  function card(title, key, fill, opts) {
    const s = ui.section(title, key, opts);
    fill(s.body);
    if (s.body.childElementCount) body.appendChild(s.card);
    return s;
  }
  function rows(container, obj, list) {
    for (const [key, label, opts] of list) {
      const p = key.split('.').reduce((o, k) => (o ? o[k] : undefined), obj);
      if (p && typeof p.id === 'number') { const r = ui.row(scope, label, p, opts); if (r) container.appendChild(r); }
    }
  }
  function nameEditor(obj, kind) {
    if (!obj.name || typeof obj.name.id !== 'number') return null;
    const input = ui.text(scope, obj.name);
    input.classList.add('title-input');
    if (settings.get('perfLock')) input.disabled = true;
    return input;
  }

  function effectChain(container, kind, obj, group) {
    const track = group === 'audio' ? obj.audio : obj.video;
    const list = (track && track.effects) || [];
    const locked = settings.get('perfLock');
    list.forEach((fx, i) => {
      const title = h('span.fx-name', fx.display_name || fx.name);
      const head = h('div.fx-head', h('span.chev'), title);
      const bodyEl = h('div.fx-body');
      const fxCard = h('div.fx', { 'data-effect': fx.id }, head, bodyEl);
      const key = 'fx.' + fx.name;
      const st = IMM.store.get('sec', {});
      if (st[key]) fxCard.classList.add('open');
      if (fx.bypassed && typeof fx.bypassed.id === 'number') {
        const b = ui.toggle(scope, fx.bypassed, { label: 'B', cls: 'sq byp', title: 'Bypass ' + fx.name });
        head.appendChild(b);
        scope.add(params.watch(fx.bypassed, (p) => fxCard.classList.toggle('bypassed', !!(p && p.value))));
      }
      if (!locked && fx.is_user_removable !== false) {
        const more = h('button.btn.sq.ghost', { type: 'button', title: 'Effect options' }, '⋯');
        more.addEventListener('click', (e) => { e.stopPropagation(); effectMenu(kind, obj, group, fx, i, list); });
        head.appendChild(more);
      }
      head.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const open = !fxCard.classList.contains('open');
        fxCard.classList.toggle('open', open);
        const s = IMM.store.get('sec', {}); s[key] = open; IMM.store.set('sec', s);
      });
      if (fx.mixer) ui.autoParams(scope, bodyEl, fx.mixer);
      if (fx.params) ui.autoParams(scope, bodyEl, fx.params);
      if (!bodyEl.childElementCount) bodyEl.appendChild(h('p.dim', 'No parameters'));
      container.appendChild(fxCard);
    });
    if (!list.length) container.appendChild(h('p.dim', 'No effects yet.'));
    if (!locked) {
      const add = h('button.btn.wide', { type: 'button' }, `+ Add ${group} effect`);
      add.addEventListener('click', () => IMM.app.library('effects', { kind, id: obj.id, group }));
      container.appendChild(add);
    }
  }

  function effectMenu(kind, obj, group, fx, i, list) {
    // Fixed effects (e.g. Transform) stay on top, so user effects can't move above them.
    const n = list.length;
    let minIndex = list.findIndex((e) => e.is_user_removable !== false);
    if (minIndex < 0) minIndex = 0;
    const run = (p, ok) => p.then(() => ok && toast(ok, 'ok', 1000)).catch((e) => toast(e.message || String(e), 'error', 4000));
    menu(fx.display_name || fx.name, [
      i > minIndex && { label: 'Move up', action: () => run(ops.moveEffect(kind, obj, group, fx, i - 1), 'Moved') },
      i < n - 1 && { label: 'Move down', action: () => run(ops.moveEffect(kind, obj, group, fx, i + 1), 'Moved') },
      { label: 'Rename…', action: async () => { const nm = await promptDialog('Effect name', fx.display_name || fx.name); if (nm) run(ops.renameEffect(kind, obj, group, fx, nm), 'Renamed'); } },
      { label: 'Remove effect', danger: true, confirmText: `Remove ${fx.display_name || fx.name}?`, action: () => run(ops.removeEffect(kind, obj, group, fx), 'Effect removed') },
    ]);
  }

  function dashboard(obj) {
    if (obj.dashboard && Object.keys(obj.dashboard).length) card('Dashboard', target.kind + '.dash', (b) => ui.autoParams(scope, b, obj.dashboard), { open: false });
  }

  // ------------------------------------------------------------------ clip
  function buildClip(clip) {
    const layer = model.clipLayer.get(clip.id);
    const img = h('img.hero-thumb', { src: model.thumbUrl(clip), alt: '' });
    const state = h('span.badge');
    scope.add(params.watch(clip.connected, () => {
      const st = model.clipState(clip);
      state.textContent = ['Empty', 'Ready', 'Preview', 'LIVE', 'LIVE + Preview'][st] || '';
      state.classList.toggle('live', st >= 3);
    }));
    const fire = h('button.btn.primary.fire', { type: 'button' }, 'TRIGGER');
    press(fire, { down: () => ops.clipDown(clip), up: () => ops.clipUp(clip) });
    fire.addEventListener('click', () => haptic(12));
    const hero = h('div.hero',
      img,
      h('div.hero-meta',
        nameEditor(clip, 'clip'),
        h('div.hero-sub', state, h('span.dim', `${layer ? model.layerName(layer) : ''} · Column ${clip._column || ''}`)),
        h('div.btn-row', fire,
          h('button.btn', { type: 'button', onclick: () => { ops.clipSelect(clip); haptic(); } }, 'Select'),
          layer ? h('button.btn', { type: 'button', onclick: () => { ops.layerClear(layer); haptic(); } }, 'Stop layer') : null)));
    body.appendChild(hero);

    if (clip.transport) {
      card('Transport', 'clip.transport', (b) => {
        const t = clip.transport;
        if (t.position) {
          const isTime = (t.position.view && (t.position.view.display_units === 'seconds' || t.position.view.display_units === 'milliseconds')) || t.position.max > 1000;
          b.appendChild(ui.fader(scope, t.position, { label: 'Position', big: true, bipolar: false, format: isTime ? (p) => `${IMM.fmtTime(p.value / 1000)} / ${IMM.fmtTime(p.max / 1000)}` : null }));
        }
        if (t.controls) {
          const c = t.controls;
          if (c.playdirection) b.appendChild(h('div.prow', h('span.prow-label', 'Direction'), ui.choice(scope, c.playdirection, { title: 'Play direction', labels: (o) => ({ '<': '◀', '||': '❚❚', '>': '▶' }[o] || o) })));
          ui.autoParams(scope, b, c, { skip: new Set(['playdirection']) });
        }
      });
    }
    card('Trigger & playback', 'clip.trigger', (b) => rows(b, clip, [
      ['transporttype', 'Transport'], ['triggerstyle', 'Trigger style'], ['target', 'Target'], ['beatsnap', 'Beat snap'],
      ['faderstart', 'Fader start'], ['ignorecolumntrigger', 'Ignore column trigger'], ['colorid', 'Colour'],
    ]), { open: false });
    if (clip.video) {
      card('Video', 'clip.video', (b) => {
        rows(b, clip.video, [['opacity', 'Opacity'], ['width', 'Width'], ['height', 'Height'], ['resize', 'Resize']]);
        if (clip.video.mixer) ui.autoParams(scope, b, clip.video.mixer);
        const rgba = ['r', 'g', 'b', 'a'].filter((k) => clip.video[k]);
        if (rgba.length) b.appendChild(h('div.prow', h('span.prow-label', 'Channels'), h('div.toggle-row', rgba.map((k) => ui.toggle(scope, clip.video[k], { label: k.toUpperCase(), cls: 'sq ch-' + k })))));
        if (clip.video.sourceparams) { b.appendChild(h('div.subgroup-title', 'Source')); ui.autoParams(scope, b, clip.video.sourceparams); }
      });
      card('Video effects', 'clip.vfx', (b) => effectChain(b, 'clip', clip, 'video'), { badge: String((clip.video.effects || []).length) });
    }
    if (clip.audio) {
      card('Audio', 'clip.audio', (b) => rows(b, clip.audio, [['volume', 'Volume'], ['pan', 'Pan']]));
      card('Audio effects', 'clip.afx', (b) => effectChain(b, 'clip', clip, 'audio'), { open: false });
    }
    dashboard(clip);
    if (clip.transition) card('Transition', 'clip.transition', (b) => ui.autoParams(scope, b, clip.transition), { open: false });
    // Info
    const info = [];
    if (clip.video && clip.video.description) info.push(clip.video.description);
    const fi = clip.video && clip.video.fileinfo;
    if (fi) info.push(`${fi.path || ''}\n${fi.width || '?'}×${fi.height || '?'} · ${fi.duration || ''}${fi.exists === false ? ' · FILE MISSING' : ''}`);
    if (clip.audio && clip.audio.description) info.push(clip.audio.description);
    if (info.length) card('Media info', 'clip.info', (b) => b.appendChild(h('pre.info', info.join('\n\n'))), { open: false });
    if (!settings.get('perfLock')) {
      card('Clip actions', 'clip.actions', (b) => b.appendChild(h('div.btn-grid',
        h('button.btn', { type: 'button', onclick: () => IMM.app.library('sources', { kind: 'clip', id: clip.id }) }, 'Load source'),
        h('button.btn', { type: 'button', onclick: () => IMM.app.library('effects', { kind: 'clip', id: clip.id }) }, 'Add effect'),
        h('button.btn', { type: 'button', onclick: () => ops.clipThumbRefresh(clip).then(() => toast('Thumbnail updated', 'ok', 900)).catch((e) => toast(e.message, 'error')) }, 'Refresh thumb'),
        h('button.btn.danger', { type: 'button', onclick: () => IMM.confirmDialog('Clear this clip?', 'Removes the media from this slot.').then((ok) => ok && ops.clipClear(clip)) }, 'Clear clip'))), { open: false });
    }
  }

  // ------------------------------------------------------------------ layer
  function buildLayer(l) {
    body.appendChild(h('div.hero.compact', h('div.hero-meta', nameEditor(l), h('div.btn-row',
      h('button.btn', { type: 'button', onclick: () => { ops.layerSelect(l); haptic(); } }, 'Select'),
      h('button.btn', { type: 'button', onclick: () => { ops.layerClear(l); haptic(); } }, 'Stop / clear'),
      l.bypassed ? ui.toggle(scope, l.bypassed, { label: 'Bypass', cls: 'pill byp' }) : null,
      l.solo ? ui.toggle(scope, l.solo, { label: 'Solo', cls: 'pill solo' }) : null))));
    card('Mix', 'layer.mix', (b) => rows(b, l, [
      ['master', 'Master'], ['video.opacity', 'Opacity'], ['audio.volume', 'Volume'], ['audio.pan', 'Pan'],
      ['crossfadergroup', 'Crossfader'], ['maskmode', 'Mask mode'], ['faderstart', 'Fader start'], ['ignorecolumntrigger', 'Ignore column trigger'], ['colorid', 'Colour'],
    ]));
    if (l.video) {
      card('Video', 'layer.video', (b) => {
        rows(b, l.video, [['width', 'Width'], ['height', 'Height'], ['autosize', 'Auto size']]);
        if (l.video.mixer) ui.autoParams(scope, b, l.video.mixer);
      }, { open: false });
      card('Video effects', 'layer.vfx', (b) => effectChain(b, 'layer', l, 'video'), { badge: String((l.video.effects || []).length) });
    }
    if (l.audio) card('Audio effects', 'layer.afx', (b) => effectChain(b, 'layer', l, 'audio'), { open: false });
    if (l.transition) card('Transition', 'layer.transition', (b) => ui.autoParams(scope, b, l.transition));
    if (l.autopilot) card('Autopilot', 'layer.autopilot', (b) => ui.autoParams(scope, b, l.autopilot), { open: false });
    dashboard(l);
  }

  // ------------------------------------------------------------------ group
  function buildGroup(g) {
    body.appendChild(h('div.hero.compact', h('div.hero-meta', nameEditor(g), h('div.btn-row',
      h('button.btn', { type: 'button', onclick: () => { ops.groupSelect(g); haptic(); } }, 'Select'),
      h('button.btn', { type: 'button', onclick: () => { ops.groupClear(g); haptic(); } }, 'Stop / clear'),
      g.bypassed ? ui.toggle(scope, g.bypassed, { label: 'Bypass', cls: 'pill byp' }) : null,
      g.solo ? ui.toggle(scope, g.solo, { label: 'Solo', cls: 'pill solo' }) : null))));
    card('Mix', 'group.mix', (b) => rows(b, g, [
      ['master', 'Master'], ['speed', 'Speed'], ['video.opacity', 'Opacity'], ['audio.volume', 'Volume'], ['audio.pan', 'Pan'],
      ['crossfadergroup', 'Crossfader'], ['ignorecolumntrigger', 'Ignore column trigger'], ['colorid', 'Colour'],
    ]));
    if (g.video) {
      if (g.video.mixer) card('Blend', 'group.blend', (b) => ui.autoParams(scope, b, g.video.mixer), { open: false });
      card('Video effects', 'group.vfx', (b) => effectChain(b, 'layergroup', g, 'video'), { badge: String((g.video.effects || []).length) });
    }
    if (g.audio) card('Audio effects', 'group.afx', (b) => effectChain(b, 'layergroup', g, 'audio'), { open: false });
    dashboard(g);
  }

  // ------------------------------------------------------------------ composition
  function buildComposition(c) {
    body.appendChild(h('div.hero.compact', h('div.hero-meta', nameEditor(c), h('div.btn-row',
      h('button.btn', { type: 'button', onclick: () => { ops.compositionSelect(); haptic(); } }, 'Select'),
      c.bypassed ? ui.toggle(scope, c.bypassed, { label: 'Bypass', cls: 'pill byp' }) : null))));
    card('Master', 'comp.master', (b) => rows(b, c, [['master', 'Master'], ['speed', 'Speed'], ['video.opacity', 'Video opacity'], ['audio.volume', 'Audio volume'], ['audio.pan', 'Pan']]));
    card('Clip defaults', 'comp.clipdefaults', (b) => rows(b, c, [['cliptarget', 'Clip target'], ['cliptriggerstyle', 'Clip trigger style'], ['clipbeatsnap', 'Clip beat snap']]), { open: false });
    card('Output', 'comp.output', (b) => rows(b, c, [['video.width', 'Width'], ['video.height', 'Height'], ['framerate', 'Frame rate'], ['highdetail', '16-bit colour'], ['description', 'Description']]), { open: false });
    if (c.video) card('Composition effects', 'comp.vfx', (b) => effectChain(b, 'composition', c, 'video'), { badge: String((c.video.effects || []).length) });
    if (c.audio) card('Audio effects', 'comp.afx', (b) => effectChain(b, 'composition', c, 'audio'), { open: false });
    dashboard(c);
    // Anything else Resolume exposes at composition level that we didn't place above.
    const known = new Set(['name', 'description', 'highdetail', 'framerate', 'selected', 'bypassed', 'master', 'speed', 'cliptarget', 'cliptriggerstyle', 'clipbeatsnap', 'dashboard', 'audio', 'video', 'crossfader', 'decks', 'layers', 'columns', 'layergroups', 'tempocontroller']);
    const extra = {};
    for (const [k, v] of Object.entries(c)) if (!known.has(k) && v && typeof v === 'object' && !Array.isArray(v)) extra[k] = v;
    if (Object.keys(extra).length) card('More', 'comp.more', (b) => ui.autoParams(scope, b, extra), { open: false });
  }

  IMM.inspect = {
    show() { if (dirty) build(); },
    open(t) { setTarget(t, true); },
  };
})();
