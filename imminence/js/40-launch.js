/* Imminence · LAUNCH view: decks, column triggers, layers and the clip grid. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { h, clear, params, press, haptic, toast, menu, promptDialog, Scope, model, settings } = IMM;
  const ops = model.ops;

  const root = document.getElementById('view-launch');
  let scope = new Scope();
  let deckScope = new Scope();
  let mode = 'play'; // play | edit
  let swapFrom = null;
  const cellEls = new Map(); // clip id -> element

  // ------------------------------------------------------------------ chrome
  const deckBar = h('div.deckbar');
  const modeSeg = h('div.seg.mode-seg',
    h('button.seg-btn.on', { type: 'button', 'data-mode': 'play' }, 'Play'),
    h('button.seg-btn', { type: 'button', 'data-mode': 'edit' }, 'Edit'));
  const sizeBtn = h('button.btn.sm', { type: 'button', title: 'Clip size' }, 'M');
  const lockBtn = h('button.btn.sm.icon', { type: 'button', title: 'Performance lock' });
  const killBtn = h('button.btn.sm.kill', { type: 'button', title: 'Disconnect all clips' }, 'STOP ALL');
  const banner = h('div.banner', { hidden: true });
  const tools = h('div.launch-tools', modeSeg, h('div.spacer'), sizeBtn, lockBtn, killBtn);
  const gridWrap = h('div.grid-wrap');
  const empty = h('div.empty-state', IMM.imp('sleep', 88) || IMM.lockup('pulse'), h('p', 'Waiting for Resolume…'), h('p.dim', 'Make sure Arena/Avenue is running with the webserver enabled.'));
  const head = h('div.launch-head', { hidden: true }, deckBar, tools);
  gridWrap.hidden = true; // shown once Resolume sends the composition
  root.append(head, banner, gridWrap, empty);

  modeSeg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    setMode(b.dataset.mode);
  });
  function setMode(m) {
    mode = m;
    for (const b of modeSeg.children) b.classList.toggle('on', b.dataset.mode === m);
    root.classList.toggle('edit-mode', m === 'edit');
    haptic();
  }

  const SIZES = ['s', 'm', 'l'];
  function applySize() {
    const s = settings.get('cellSize');
    sizeBtn.textContent = s.toUpperCase();
    root.dataset.size = s;
  }
  sizeBtn.addEventListener('click', () => {
    const s = settings.get('cellSize');
    settings.set('cellSize', SIZES[(SIZES.indexOf(s) + 1) % SIZES.length]);
    applySize();
  });
  applySize();

  function applyLock() {
    const on = settings.get('perfLock');
    lockBtn.innerHTML = on
      ? '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>'
      : '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/></svg>';
    lockBtn.classList.toggle('on', on);
    document.body.classList.toggle('perf-lock', on);
    if (on && mode === 'edit') setMode('play');
  }
  press(lockBtn, {
    tap: () => toast(settings.get('perfLock') ? 'Locked — hold to unlock' : 'Hold to lock editing for the show', 'info', 1600),
    long: () => { settings.set('perfLock', !settings.get('perfLock')); applyLock(); toast(settings.get('perfLock') ? 'Performance lock ON' : 'Performance lock OFF', 'ok', 1400); },
  });
  settings.on('perfLock', applyLock);
  applyLock();

  // Two-tap safety on STOP ALL.
  let killArmed = null;
  killBtn.addEventListener('click', () => {
    if (killArmed) {
      clearTimeout(killArmed); killArmed = null;
      killBtn.classList.remove('armed'); killBtn.textContent = 'STOP ALL';
      ops.disconnectAll(); haptic(30); toast('All clips disconnected', 'ok', 1200);
      return;
    }
    killBtn.classList.add('armed'); killBtn.textContent = 'TAP AGAIN';
    haptic(10);
    killArmed = setTimeout(() => { killArmed = null; killBtn.classList.remove('armed'); killBtn.textContent = 'STOP ALL'; }, 2200);
  });

  function showBanner(text, onCancel) {
    clear(banner);
    banner.hidden = !text;
    if (!text) return;
    banner.append(h('span', text), h('button.btn.sm', { type: 'button', onclick: onCancel }, 'Cancel'));
  }

  // ------------------------------------------------------------------ decks
  function renderDecks() {
    deckScope.dispose();
    deckScope = new Scope();
    const scope = deckScope;
    clear(deckBar);
    const c = model.comp;
    if (!c) return;
    for (const d of c.decks || []) {
      if (d.closed) continue;
      const chip = h('button.chip', { type: 'button', 'data-deck': d.id }, model.deckName(d));
      scope.add(params.watch(d.selected, (p) => chip.classList.toggle('on', !!(p && p.value))));
      scope.add(params.watch(d.name, () => { chip.textContent = model.deckName(d); }));
      press(chip, { tap: () => { ops.deckSelect(d); haptic(); }, long: () => deckMenu(d) });
      deckBar.appendChild(chip);
    }
    if (!settings.get('perfLock')) {
      const add = h('button.chip.add', { type: 'button', title: 'Add deck' }, '+');
      add.addEventListener('click', () => ops.addDeck().then(() => toast('Deck added', 'ok', 1000)).catch((e) => toast(e.message, 'error')));
      deckBar.appendChild(add);
    }
  }

  function deckMenu(d) {
    const locked = settings.get('perfLock');
    menu(model.deckName(d), [
      { label: 'Switch to this deck', action: () => ops.deckSelect(d) },
      !locked && { label: 'Rename…', action: async () => { const n = await promptDialog('Deck name', model.deckName(d)); if (n !== null) params.set(d.name.id, n); } },
      !locked && { label: 'Duplicate deck', action: () => ops.duplicateDeck(d) },
      !locked && { label: 'Add new deck', action: () => ops.addDeck() },
      !locked && { label: 'Close deck', action: () => ops.closeDeck(d) },
      !locked && { label: 'Remove deck', danger: true, action: () => ops.removeDeck(d) },
    ]);
  }

  // ------------------------------------------------------------------ grid
  function build() {
    const keepX = gridWrap.scrollLeft, keepY = gridWrap.scrollTop;
    scope.dispose();
    scope = new Scope();
    cellEls.clear();
    clear(gridWrap);
    const c = model.comp;
    empty.hidden = !!c;
    gridWrap.hidden = !c;
    head.hidden = !c; // nothing to control until Resolume answers
    if (!c) return;
    renderDecks();

    const cols = c.columns || [];
    const grid = h('div.grid', { style: { '--cols': cols.length } });

    // Corner: composition
    const corner = h('div.cell.corner', h('span.corner-label', 'COMP'));
    if (c.selected) scope.add(params.watch(c.selected, (p) => corner.classList.toggle('sel', !!(p && p.value))));
    press(corner, { tap: () => { ops.compositionSelect(); IMM.app.inspect({ kind: 'composition' }); }, long: () => IMM.app.inspect({ kind: 'composition' }, true) });
    grid.appendChild(corner);

    // Column triggers
    for (const col of cols) grid.appendChild(columnCell(col));

    for (const r of model.rows()) {
      if (r.type === 'group') {
        grid.appendChild(groupHeader(r.group));
        for (const col of r.group.columns || []) grid.appendChild(groupColumnCell(r.group, col));
        for (let i = (r.group.columns || []).length; i < cols.length; i++) grid.appendChild(h('div.cell.gcol.blank'));
        for (const l of [...r.layers].reverse()) addLayerRow(grid, l, true);
      } else {
        addLayerRow(grid, r.layer, false);
      }
    }
    gridWrap.appendChild(grid);
    gridWrap.scrollLeft = keepX;
    gridWrap.scrollTop = keepY;
    markSelection();
  }

  function addLayerRow(grid, l, inGroup) {
    grid.appendChild(layerHeader(l, inGroup));
    const cols = model.comp.columns || [];
    for (let i = 0; i < cols.length; i++) {
      const clip = (l.clips || [])[i];
      grid.appendChild(clip ? clipCell(clip, l) : h('div.cell.clip.empty'));
    }
  }

  // ---- column trigger cells
  function columnCell(col) {
    const label = h('span.col-name', model.columnName(col));
    const el = h('div.cell.colhead', { 'data-col': col.id }, label);
    // UPLOADS columns hold clients' clips: tinted teal so they read as uploads, not show content.
    scope.add(params.watch(col.name, () => { label.textContent = model.columnName(col); el.classList.toggle('uploads', /^UPLOADS(\s+\d+)?$/i.test(String(model.columnName(col) || '').trim())); }));
    if (col.connected) scope.add(params.watch(col.connected, (p) => {
      const on = p && (typeof p.index === 'number' ? p.index >= 3 : !!p.value);
      el.classList.toggle('live', !!on);
    }));
    if (col.selected) scope.add(params.watch(col.selected, (p) => el.classList.toggle('sel', !!(p && p.value))));
    // UPLOADS columns hold clients' clips (Imminence Drop). Firing the whole
    // column would also fire its empty cells, which can stop other layers, so ask first.
    const isUploads = () => /^UPLOADS(\s+\d+)?$/i.test(String(model.columnName(col) || '').trim());
    triggerBehaviour(el, {
      down: () => ops.columnDown(col),
      up: () => ops.columnUp(col),
      guard: isUploads,
      fire: () => {
        if (!isUploads()) return ops.columnFire(col);
        IMM.confirmDialog(`Fire the whole ${model.columnName(col)} column?`, 'Its empty cells can stop what is playing on those layers. Fire uploaded clips one at a time instead.', 'Fire column')
          .then((ok) => ok && ops.columnFire(col));
      },
      edit: () => ops.columnSelect(col),
      long: () => columnMenu(col),
    });
    return el;
  }
  function groupColumnCell(g, col) {
    const el = h('div.cell.gcol', { 'data-gcol': col.id }, h('span.col-name', model.columnName(col)));
    if (col.connected) scope.add(params.watch(col.connected, (p) => {
      const on = p && (typeof p.index === 'number' ? p.index >= 3 : !!p.value);
      el.classList.toggle('live', !!on);
    }));
    triggerBehaviour(el, { fire: () => ops.groupColumnFire(g, col), edit: () => ops.groupColumnFire(g, col) });
    return el;
  }

  function columnMenu(col) {
    const locked = settings.get('perfLock');
    menu(model.columnName(col), [
      { label: 'Trigger column', action: () => ops.columnFire(col) },
      { label: 'Select column', action: () => ops.columnSelect(col) },
      !locked && { label: 'Rename…', action: async () => { const n = await promptDialog('Column name', model.columnName(col)); if (n !== null) params.set(col.name.id, n); } },
      !locked && { label: 'Duplicate column', action: () => ops.duplicateColumn(col) },
      !locked && { label: 'Insert column before', action: () => ops.addColumn(col) },
      !locked && { label: 'Add column at end', action: () => ops.addColumn() },
      !locked && { label: 'Remove column', danger: true, action: () => ops.removeColumn(col) },
    ]);
  }

  // ---- layer / group headers
  function layerHeader(l, inGroup) {
    const name = h('span.lh-name', model.layerName(l));
    const level = h('div.lh-level', h('div.lh-level-fill'));
    const clearBtn = h('button.lh-btn.clear', { type: 'button', title: 'Clear layer' }, '✕');
    const bBtn = IMM.ui.toggle(scope, l.bypassed, { label: 'B', cls: 'lh-btn byp', title: 'Bypass' });
    const sBtn = IMM.ui.toggle(scope, l.solo, { label: 'S', cls: 'lh-btn solo', title: 'Solo' });
    const el = h('div.cell.layerhead' + (inGroup ? '.ingroup' : ''), { 'data-layer': l.id },
      h('div.lh-top', name), h('div.lh-btns', clearBtn, bBtn, sBtn), level);
    scope.add(params.watch(l.name, () => { name.textContent = model.layerName(l); }));
    if (l.master) scope.add(params.watch(l.master, (p) => { level.firstChild.style.width = (IMM.ui.norm(p) * 100) + '%'; }));
    if (l.bypassed) scope.add(params.watch(l.bypassed, (p) => el.classList.toggle('bypassed', !!(p && p.value))));
    if (l.selected) scope.add(params.watch(l.selected, (p) => el.classList.toggle('sel', !!(p && p.value))));
    clearBtn.addEventListener('click', (e) => { e.stopPropagation(); ops.layerClear(l); haptic(); });
    press(el.querySelector('.lh-top'), {
      tap: () => { ops.layerSelect(l); haptic(); if (mode === 'edit') IMM.app.inspect({ kind: 'layer', id: l.id }); },
      long: () => layerMenu(l),
    });
    return el;
  }

  function groupHeader(g) {
    const name = h('span.lh-name', model.groupName(g));
    const clearBtn = h('button.lh-btn.clear', { type: 'button', title: 'Clear group' }, '✕');
    const bBtn = IMM.ui.toggle(scope, g.bypassed, { label: 'B', cls: 'lh-btn byp', title: 'Bypass' });
    const sBtn = IMM.ui.toggle(scope, g.solo, { label: 'S', cls: 'lh-btn solo', title: 'Solo' });
    const el = h('div.cell.grouphead', { 'data-group': g.id }, h('div.lh-top', h('span.gh-tag', 'GROUP'), name), h('div.lh-btns', clearBtn, bBtn, sBtn));
    scope.add(params.watch(g.name, () => { name.textContent = model.groupName(g); }));
    if (g.selected) scope.add(params.watch(g.selected, (p) => el.classList.toggle('sel', !!(p && p.value))));
    clearBtn.addEventListener('click', (e) => { e.stopPropagation(); ops.groupClear(g); haptic(); });
    press(el.querySelector('.lh-top'), {
      tap: () => { ops.groupSelect(g); haptic(); if (mode === 'edit') IMM.app.inspect({ kind: 'layergroup', id: g.id }); },
      long: () => groupMenu(g),
    });
    return el;
  }

  function layerMenu(l) {
    const locked = settings.get('perfLock');
    const g = model.layerGroup.get(l.id);
    menu(model.layerName(l), [
      { label: 'Clear layer (stop)', action: () => ops.layerClear(l) },
      { label: 'Select layer', action: () => ops.layerSelect(l) },
      { label: 'Inspect layer', sub: 'Opacity, effects, transition, autopilot…', action: () => { ops.layerSelect(l); IMM.app.inspect({ kind: 'layer', id: l.id }, true); } },
      { label: 'Add effect…', action: () => IMM.app.library('effects', { kind: 'layer', id: l.id }) },
      !locked && { label: 'Rename…', action: async () => { const n = await promptDialog('Layer name', model.layerName(l)); if (n !== null) params.set(l.name.id, n); } },
      !locked && { label: 'Duplicate layer', action: () => ops.duplicateLayer(l) },
      !locked && { label: 'Insert new layer below', action: () => ops.addLayer(l) },
      !locked && { label: 'Add new layer on top', action: () => ops.addLayer() },
      !locked && !g && { label: 'Put in a new group', action: () => ops.addGroup(l) },
      !locked && g && { label: 'Remove from group', action: () => ops.removeFromGroup(l) },
      !locked && { label: 'Remove all clips', danger: true, action: () => ops.clearClips(l) },
      !locked && { label: 'Delete layer', danger: true, action: () => ops.removeLayer(l) },
    ]);
  }

  function groupMenu(g) {
    const locked = settings.get('perfLock');
    menu(model.groupName(g), [
      { label: 'Clear group (stop)', action: () => ops.groupClear(g) },
      { label: 'Select group', action: () => ops.groupSelect(g) },
      { label: 'Inspect group', action: () => { ops.groupSelect(g); IMM.app.inspect({ kind: 'layergroup', id: g.id }, true); } },
      { label: 'Add effect…', action: () => IMM.app.library('effects', { kind: 'layergroup', id: g.id }) },
      !locked && { label: 'Rename…', action: async () => { const n = await promptDialog('Group name', model.groupName(g)); if (n !== null) params.set(g.name.id, n); } },
      !locked && { label: 'Add layer to group', action: () => ops.groupAddLayer(g) },
      !locked && { label: 'Duplicate group', action: () => ops.duplicateGroup(g) },
      !locked && { label: 'Delete group', danger: true, action: () => ops.removeGroup(g) },
    ]);
  }

  // ---- clips
  function clipCell(clip, layer) {
    const img = h('img.thumb', { alt: '', draggable: 'false', decoding: 'async' });
    const name = h('div.clip-name');
    const prog = h('div.clip-prog', h('div.clip-prog-fill'));
    const el = h('div.cell.clip', { 'data-clip': clip.id }, img, name, prog);
    cellEls.set(clip.id, el);
    const cellScope = new Scope();
    scope.add(() => cellScope.dispose());

    const refresh = () => {
      const emptyClip = model.isEmptyClip(clip);
      el.classList.toggle('empty', emptyClip);
      name.textContent = model.clipName(clip);
      if (emptyClip) img.removeAttribute('src');
      else {
        const u = model.thumbUrl(clip);
        if (img.getAttribute('src') !== u) img.src = u;
      }
    };
    el._refresh = refresh;
    scope.add(params.watch(clip.name, () => { name.textContent = model.clipName(clip); }));

    let posScope = null;
    scope.add(params.watch(clip.connected, () => {
      const st = model.clipState(clip);
      // A quick ring pulse when a clip goes live. It plays after Resolume says the
      // clip is live, so it never delays the fire itself.
      if (st >= 3 && !el.classList.contains('live') && el.isConnected) { el.classList.remove('went-live'); void el.offsetWidth; el.classList.add('went-live'); setTimeout(() => el.classList.remove('went-live'), 520); }
      el.classList.toggle('live', st >= 3);
      el.classList.toggle('preview', st === 2 || st === 4);
      refresh();
      // Live clips show a playhead bar.
      if (st >= 3 && clip.transport && clip.transport.position && !posScope) {
        posScope = new Scope();
        cellScope.add(() => posScope && posScope.dispose());
        posScope.add(params.watch(clip.transport.position, (p) => {
          if (!p) return;
          prog.firstChild.style.width = (IMM.ui.norm(p) * 100) + '%';
        }));
      } else if (st < 3 && posScope) {
        posScope.dispose(); posScope = null;
        prog.firstChild.style.width = '0';
      }
    }));
    if (clip.selected) scope.add(params.watch(clip.selected, (p) => el.classList.toggle('sel', !!(p && p.value))));

    triggerBehaviour(el, {
      down: () => ops.clipDown(clip),
      up: () => ops.clipUp(clip),
      fire: () => {
        if (swapFrom) { doSwap(clip); return true; }
        ops.clipFire(clip);
      },
      edit: () => {
        if (swapFrom) { doSwap(clip); return; }
        ops.clipSelect(clip);
        IMM.app.inspect({ kind: 'clip', id: clip.id });
      },
      long: () => clipMenu(clip, layer),
    });
    return el;
  }

  /**
   * Trigger behaviour shared by clips and column buttons.
   * Play mode + "tap": fires on release if the finger didn't move (scroll-safe).
   * Play mode + "instant": press = connect down, release = up (Piano style works).
   * Edit mode: tap selects / inspects instead of firing.
   */
  function triggerBehaviour(el, fns) {
    let downSent = false;
    press(el, {
      down: (e) => {
        el.classList.add('pressing');
        if (mode === 'play' && settings.get('triggerMode') === 'instant' && fns.down && !swapFrom && !(fns.guard && fns.guard())) {
          fns.down(); downSent = true; haptic();
        }
      },
      moved: () => el.classList.remove('pressing'),
      up: () => {
        el.classList.remove('pressing');
        if (downSent) { downSent = false; fns.up && fns.up(); }
      },
      tap: () => {
        if (mode === 'edit') { fns.edit && fns.edit(); haptic(); return; }
        if (settings.get('triggerMode') === 'instant' && fns.down && !swapFrom && !(fns.guard && fns.guard())) return; // already fired on touch
        fns.fire && fns.fire();
        haptic();
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 180);
      },
      long: fns.long ? () => { if (downSent) { downSent = false; fns.up && fns.up(); } fns.long(); } : null,
    });
  }

  function clipMenu(clip, layer) {
    const locked = settings.get('perfLock');
    const isEmpty = model.isEmptyClip(clip);
    const sub = `${model.layerName(layer)} · ${model.columnName(model.comp.columns[clip._column - 1])}`;
    menu(model.clipName(clip) || 'Empty clip', [
      !isEmpty && { label: 'Trigger', action: () => ops.clipFire(clip) },
      { label: 'Select', action: () => ops.clipSelect(clip) },
      !isEmpty && { label: 'Inspect clip', sub: 'Transport, effects, video & audio', action: () => { ops.clipSelect(clip); IMM.app.inspect({ kind: 'clip', id: clip.id }, true); } },
      !locked && { label: isEmpty ? 'Load source / generator…' : 'Replace with source…', action: () => IMM.app.library('sources', { kind: 'clip', id: clip.id }) },
      !locked && { label: 'Load file by path…', action: () => loadFile(clip) },
      !locked && !isEmpty && { label: 'Add effect…', action: () => IMM.app.library('effects', { kind: 'clip', id: clip.id }) },
      !locked && { label: 'Swap with another clip…', action: () => { swapFrom = clip; showBanner(`Tap a clip to swap with “${model.clipName(clip) || 'empty'}”`, cancelSwap); } },
      !isEmpty && { label: 'Refresh thumbnail', action: () => ops.clipThumbRefresh(clip) },
      !locked && !isEmpty && { label: 'Remove audio track', danger: true, action: () => ops.clipRemoveAudio(clip) },
      !locked && !isEmpty && { label: 'Remove video track', danger: true, action: () => ops.clipRemoveVideo(clip) },
      !locked && !isEmpty && { label: 'Clear clip', danger: true, action: () => ops.clipClear(clip) },
    ], { subtitle: sub });
  }

  async function loadFile(clip) {
    const p = await promptDialog('File path on the Resolume computer', IMM.store.get('lastPath', ''), {
      placeholder: 'C:\\Users\\VJ\\Videos\\clip.mov', hint: 'Paste the full path to a video, image or audio file on the computer running Resolume.',
    });
    if (!p) return;
    IMM.store.set('lastPath', p.replace(/[^\\/]*$/, ''));
    try { await ops.clipOpen(clip, IMM.toFileUrl(p)); toast('Loaded', 'ok', 1000); } catch (e) { toast(e.message, 'error', 4000); }
  }

  function cancelSwap() { swapFrom = null; showBanner(null); }
  async function doSwap(target) {
    const a = swapFrom;
    cancelSwap();
    if (!a || a.id === target.id) return;
    try { await ops.clipSwap(a, target); toast('Clips swapped', 'ok', 1000); } catch (e) { toast(e.message, 'error'); }
  }

  function markSelection() { /* selection classes are driven by watchers */ }

  // ------------------------------------------------------------------ wiring
  model.on('structure', build);
  model.on('thumb', (clip) => { const el = cellEls.get(clip.id); if (el && el._refresh) el._refresh(); });
  model.on('clip', (clip) => { const el = cellEls.get(clip.id); if (el && el._refresh) el._refresh(); });
  settings.on('showNames', (v) => root.classList.toggle('hide-names', !v));
  root.classList.toggle('hide-names', !settings.get('showNames'));
  settings.on('perfLock', () => { if (model.comp) renderDecks(); });

  IMM.launch = { build, setMode };
})();
