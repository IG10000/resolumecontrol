/* Imminence · composition model, selection tracking and every Resolume operation. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { Emitter, api, conn, params, trigger, toast } = IMM;

  const model = new Emitter();
  Object.assign(model, {
    comp: null,
    product: null,
    effects: { video: [], audio: [] },
    sources: { video: [] },
    clips: new Map(),
    layers: new Map(),
    groups: new Map(),
    columns: new Map(),
    groupColumns: new Map(),
    decks: new Map(),
    clipLayer: new Map(),   // clip id -> layer
    layerGroup: new Map(),  // layer id -> group
    structureVersion: 0,
    selection: { clip: null, layer: null, group: null, composition: false },
    caps: {},               // feature detection results
  });

  // ------------------------------------------------------------------ ingest
  function walkParams(obj, fn, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 12) return;
    if (Array.isArray(obj)) { for (const x of obj) walkParams(x, fn, depth + 1); return; }
    if (typeof obj.valuetype === 'string' && typeof obj.id === 'number') { fn(obj); return; }
    for (const k in obj) {
      const v = obj[k];
      if (v && typeof v === 'object') walkParams(v, fn, depth + 1);
    }
  }

  let selectionScope = new IMM.Scope();

  function setComposition(c) {
    model.comp = c;
    model.clips.clear(); model.layers.clear(); model.groups.clear(); model.columns.clear();
    model.groupColumns.clear(); model.decks.clear(); model.clipLayer.clear(); model.layerGroup.clear();
    (c.layers || []).forEach((l, i) => {
      l._index = i + 1;
      model.layers.set(l.id, l);
      (l.clips || []).forEach((clip, j) => { clip._column = j + 1; model.clips.set(clip.id, clip); model.clipLayer.set(clip.id, l); });
    });
    (c.columns || []).forEach((col, i) => { col._index = i + 1; model.columns.set(col.id, col); });
    (c.decks || []).forEach((d, i) => { d._index = i + 1; model.decks.set(d.id, d); });
    (c.layergroups || []).forEach((g, i) => {
      g._index = i + 1;
      model.groups.set(g.id, g);
      for (const gl of g.layers || []) model.layerGroup.set(gl.id, g);
      (g.columns || []).forEach((col, j) => { col._index = j + 1; col._group = g; model.groupColumns.set(col.id, col); });
    });
    walkParams(c, (p) => params.ingest(p, false));
    model.structureVersion++;
    trackSelection();
    model.emit('structure', c);
  }

  // Selection: watch every "selected" flag so the inspector can follow Resolume.
  function trackSelection() {
    selectionScope.dispose();
    const c = model.comp;
    if (!c) return;
    const recompute = IMM.debounce(computeSelection, 30);
    for (const clip of model.clips.values()) if (clip.selected) selectionScope.add(params.watch(clip.selected, recompute, { immediate: false }));
    for (const l of model.layers.values()) if (l.selected) selectionScope.add(params.watch(l.selected, recompute, { immediate: false }));
    for (const g of model.groups.values()) if (g.selected) selectionScope.add(params.watch(g.selected, recompute, { immediate: false }));
    for (const d of model.decks.values()) if (d.selected) selectionScope.add(params.watch(d.selected, () => model.emit('decks'), { immediate: false }));
    computeSelection();
  }
  const isSel = (p) => !!(p && params.get(p.id) && params.get(p.id).value);
  function computeSelection() {
    const sel = { clip: null, layer: null, group: null };
    for (const clip of model.clips.values()) if (isSel(clip.selected)) { sel.clip = clip; break; }
    for (const l of model.layers.values()) if (isSel(l.selected)) { sel.layer = l; break; }
    for (const g of model.groups.values()) if (isSel(g.selected)) { sel.group = g; break; }
    const prev = model.selection;
    model.selection = sel;
    if (prev.clip !== sel.clip || prev.layer !== sel.layer || prev.group !== sel.group) model.emit('selection', sel);
  }

  conn.on('composition', setComposition);
  conn.on('sources_update', (v) => { model.sources = v || { video: [] }; model.emit('sources'); });
  conn.on('effects_update', (v) => { model.effects = v || { video: [], audio: [] }; model.emit('effects'); });
  conn.on('thumbnail_update', (v) => {
    if (!v) return;
    const clip = model.clips.get(v.id);
    if (clip) { clip.thumbnail = Object.assign({}, clip.thumbnail, v); model.emit('thumb', clip); refreshClip(clip.id); }
  });
  conn.on('state', async (s) => {
    model.emit('conn', s);
    if (s === 'open') {
      try { model.product = await api.get('/product'); model.emit('product', model.product); } catch { /* ignore */ }
      detectCaps();
    }
  });

  /** After a thumbnail update the clip may have new media: refresh its name/state. */
  const refreshQueue = new Set();
  const flushRefresh = IMM.debounce(async () => {
    const ids = [...refreshQueue];
    refreshQueue.clear();
    for (const id of ids) {
      try {
        const fresh = await api.get(`/composition/clips/by-id/${id}`, { quiet: true });
        walkParams(fresh, (p) => params.ingest(p, false));
        const clip = model.clips.get(id);
        if (clip) {
          for (const k of ['name', 'connected', 'transport', 'video', 'audio', 'dashboard', 'thumbnail']) clip[k] = fresh[k];
          model.emit('clip', clip);
        }
      } catch { /* ignore */ }
    }
  }, 150);
  function refreshClip(id) { refreshQueue.add(id); flushRefresh(); }

  async function detectCaps() {
    const probe = async (key, path) => {
      try { await api.get(path, { quiet: true }); model.caps[key] = true; } catch (e) { model.caps[key] = e.status !== 404 && e.status !== 0 ? true : false; }
    };
    await probe('monitors', '/composition/monitors');
    model.emit('caps', model.caps);
  }

  // ------------------------------------------------------------------ naming
  function nameOf(obj, fallback) {
    if (!obj) return fallback || '';
    const p = obj.name && params.get(obj.name.id);
    let n = p ? p.value : obj.name && obj.name.value;
    if (typeof n !== 'string') n = '';
    if (n.includes('#') && obj._index) n = n.replace(/#/g, obj._index);
    return n || fallback || '';
  }
  const layerName = (l) => nameOf(l, l ? `Layer ${l._index}` : 'Layer');
  const clipName = (c) => nameOf(c, '');
  const columnName = (c) => nameOf(c, c ? `Column ${c._index}` : 'Column');
  const groupName = (g) => nameOf(g, g ? `Group ${g._index}` : 'Group');
  const deckName = (d) => nameOf(d, d ? `Deck ${d._index}` : 'Deck');

  /** Connected state of a clip: 0 Empty, 1 Disconnected, 2 Previewing, 3 Connected, 4 Connected & previewing. */
  function clipState(clip) {
    const p = clip && clip.connected && params.get(clip.connected.id);
    if (!p) return 0;
    if (typeof p.index === 'number') return p.index;
    if (typeof p.value === 'boolean') return p.value ? 3 : 1;
    const i = (p.options || []).indexOf(p.value);
    return i < 0 ? 0 : i;
  }
  const isEmptyClip = (clip) => clipState(clip) === 0 && (!clip.thumbnail || clip.thumbnail.is_default !== false);

  function thumbUrl(clip) {
    const t = clip && clip.thumbnail;
    if (!t || t.last_update === '0' || t.last_update === 0) return api.url('/composition/thumbnail/dummy');
    return api.url(`/composition/clips/by-id/${clip.id}/thumbnail/${t.last_update}`);
  }

  /** Display/ordering list of rows for the grid: groups and loose layers, top layer first. */
  function rows() {
    const c = model.comp;
    if (!c) return [];
    const out = [];
    const layers = c.layers || [];
    const groups = c.layergroups || [];
    const seen = new Set();
    // Walk layers bottom→top, emit group blocks where their first layer sits.
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i];
      if (seen.has(l.id)) continue;
      const g = model.layerGroup.get(l.id);
      if (g) {
        const members = (g.layers || []).map((gl) => model.layers.get(gl.id)).filter(Boolean);
        members.forEach((m) => seen.add(m.id));
        out.push({ type: 'group', group: g, layers: members });
      } else {
        seen.add(l.id);
        out.push({ type: 'layer', layer: l });
      }
    }
    for (const g of groups) if (!out.some((r) => r.group === g)) out.push({ type: 'group', group: g, layers: [] });
    return out.reverse(); // top of the stack first, like Arena
  }

  // ------------------------------------------------------------------ paths
  const P = {
    clip: (id) => `/composition/clips/by-id/${id}`,
    layer: (id) => `/composition/layers/by-id/${id}`,
    group: (id) => `/composition/layergroups/by-id/${id}`,
    column: (id) => `/composition/columns/by-id/${id}`,
    deck: (id) => `/composition/decks/by-id/${id}`,
  };
  function ownerPath(kind, obj) {
    if (kind === 'composition') return '/composition';
    return P[kind === 'layergroup' ? 'group' : kind](obj.id);
  }

  // ------------------------------------------------------------------ operations
  const ops = {
    // Clip triggering — down/up mirrors a mouse press, so Piano/Toggle styles behave like in Arena.
    clipDown: (clip) => trigger(P.clip(clip.id) + '/connect', true),
    clipUp: (clip) => trigger(P.clip(clip.id) + '/connect', false),
    clipFire(clip) { ops.clipDown(clip); setTimeout(() => ops.clipUp(clip), 40); },
    clipSelect: (clip) => trigger(P.clip(clip.id) + '/select'),
    columnDown: (col) => trigger(P.column(col.id) + '/connect', true),
    columnUp: (col) => trigger(P.column(col.id) + '/connect', false),
    columnFire(col) { ops.columnDown(col); setTimeout(() => ops.columnUp(col), 40); },
    columnSelect: (col) => trigger(P.column(col.id) + '/select'),
    groupColumnFire(g, col) {
      const path = `${P.group(g.id)}/columns/${col._index}/connect`;
      trigger(path, true); setTimeout(() => trigger(path, false), 40);
    },
    layerSelect: (l) => trigger(P.layer(l.id) + '/select'),
    layerClear: (l) => trigger(P.layer(l.id) + '/clear'),
    groupSelect: (g) => trigger(P.group(g.id) + '/select'),
    groupClear(g) { trigger(P.group(g.id) + '/clear', true); setTimeout(() => trigger(P.group(g.id) + '/clear', false), 40); },
    deckSelect: (d) => trigger(P.deck(d.id) + '/select'),
    compositionSelect: () => trigger('/composition/selected'),
    disconnectAll() { trigger('/composition/disconnect-all', true); setTimeout(() => trigger('/composition/disconnect-all', false), 40); },

    // Structure (REST, so errors are reported).
    addLayer: (before) => api.post('/composition/layers/add', before ? P.layer(before.id) : undefined),
    addColumn: (before) => api.post('/composition/columns/add', before ? P.column(before.id) : undefined),
    addDeck: () => api.post('/composition/decks/add'),
    addGroup: (layer) => api.post('/composition/layergroups/add', layer ? P.layer(layer.id) : undefined),
    groupAddLayer: (g) => api.post(P.group(g.id) + '/add-layer'),
    duplicateLayer: (l) => api.post(P.layer(l.id) + '/duplicate'),
    duplicateColumn: (c) => api.post(P.column(c.id) + '/duplicate'),
    duplicateDeck: (d) => api.post(P.deck(d.id) + '/duplicate'),
    duplicateGroup: (g) => api.post(P.group(g.id) + '/duplicate'),
    removeLayer: (l) => api.del(P.layer(l.id)),
    removeColumn: (c) => api.del(P.column(c.id)),
    removeDeck: (d) => api.del(P.deck(d.id)),
    removeGroup: (g) => api.del(P.group(g.id)),
    removeFromGroup: (l) => api.post(P.layer(l.id) + '/remove-from-group'),
    closeDeck: (d) => api.post(P.deck(d.id) + '/close'),
    openDeck: (d) => api.post(P.deck(d.id) + '/open'),
    clearClips: (l) => api.post(P.layer(l.id) + '/clearclips'),
    clipClear: (clip) => api.post(P.clip(clip.id) + '/clear'),
    clipOpen: (clip, uri) => api.post(P.clip(clip.id) + '/open', uri),
    clipRemoveVideo: (clip) => api.post(P.clip(clip.id) + '/remove-video-track'),
    clipRemoveAudio: (clip) => api.post(P.clip(clip.id) + '/remove-audio-track'),
    clipThumbRefresh: (clip) => api.post(P.clip(clip.id) + '/thumbnail/update'),
    clipThumbRevert: (clip) => api.del(P.clip(clip.id) + '/thumbnail'),
    clipSwap: (a, b) => api.post('/composition/clips/swap', [P.clip(a.id), P.clip(b.id)]),
    growTo: (cols, layers) => api.post('/composition/grow-to', Object.assign({}, cols ? { column_count: cols } : {}, layers ? { layer_count: layers } : {})),
    save: (fileUrl) => api.post('/composition/save', fileUrl || undefined),
    openComposition: (fileUrl) => api.post('/composition/open', fileUrl),
    newComposition: () => api.post('/composition/new'),
    undo: () => api.post('/composition/action', 'undo'),
    redo: () => api.post('/composition/action', 'redo'),
    addEffect: (kind, obj, uri, group = 'video') => api.post(`${ownerPath(kind, obj)}/effects/${group}/add`, uri),
    setEffectName: null, // assigned below
    phaseSource: (id) => api.get(`/parameter/by-id/${id}/phase-source`, { quiet: true }),
    setPhaseSource: (id, src, dial) => api.put(`/parameter/by-id/${id}/phase-source`, dial ? { phase_source: src, dial } : { phase_source: src }),
    resetParam: (id, withAnim) => api.post(`/parameter/by-id/${id}/reset`, { resetanimation: !!withAnim }),
  };

  // ------------------------------------------------------------------ effect chains
  // Resolume addresses effects in a chain by "offset". Whether that offset starts at
  // 0 or 1 isn't documented, so the first removal calibrates it: we verify which
  // effect actually disappeared and undo + retry if it was the wrong one.
  const BASE_KEY = 'effectOffsetBase';
  const getBase = () => IMM.store.get(BASE_KEY, null);
  const setBase = (b) => IMM.store.set(BASE_KEY, b);

  async function fetchOwner(kind, obj) {
    return api.get(ownerPath(kind, obj));
  }
  function chainOf(owner, group) {
    const track = group === 'audio' ? owner.audio : owner.video;
    return (track && track.effects) || [];
  }

  async function removeEffect(kind, obj, group, effect) {
    const path = ownerPath(kind, obj);
    let owner = await fetchOwner(kind, obj);
    let chain = chainOf(owner, group);
    let idx = chain.findIndex((e) => e.id === effect.id);
    if (idx < 0) throw new Error('Effect not found — it may already be removed');
    const known = getBase();
    const order = known === null ? [1, 0] : [known, 1 - known];
    for (let attempt = 0; attempt < order.length; attempt++) {
      const base = order[attempt];
      try {
        await api.del(`${path}/effects/${group}/${idx + base}`, { quiet: true });
      } catch (e) {
        if (known !== null || attempt === order.length - 1) throw e;
        continue; // wrong base gave 404/412 — try the other one
      }
      const after = chainOf(await fetchOwner(kind, obj), group);
      const targetGone = !after.some((e) => e.id === effect.id);
      const othersKept = chain.filter((e) => e.id !== effect.id).every((e) => after.some((a) => a.id === e.id));
      if (targetGone && othersKept) { setBase(base); return true; }
      if (!targetGone) {
        // Removed the wrong effect: put it back, flip base, retry.
        try { await ops.undo(); } catch (e) { toast('Removed the wrong effect and undo failed — check Resolume', 'error', 5000); throw e; }
        owner = await fetchOwner(kind, obj);
        chain = chainOf(owner, group);
        idx = chain.findIndex((e) => e.id === effect.id);
        if (idx < 0) throw new Error('Effect chain changed');
        if (known !== null) setBase(1 - known);
        continue;
      }
      setBase(base);
      return true;
    }
    throw new Error('Could not remove effect');
  }

  /** Move an effect within its chain to newIndex (array position). */
  async function moveEffect(kind, obj, group, effect, newIndex) {
    const path = ownerPath(kind, obj);
    const known = getBase();
    const bases = known === null ? [1, 0] : [known];
    for (const base of bases) {
      let chain = chainOf(await fetchOwner(kind, obj), group);
      const from0 = chain.findIndex((e) => e.id === effect.id);
      // The documented ways to name the effect being moved: by unique id, or by its chain offset.
      const sources = [`effects/by-id/${effect.id}`, `${path}/effects/${group}/${from0 + base}`];
      for (const src of sources) {
        chain = chainOf(await fetchOwner(kind, obj), group);
        const from = chain.findIndex((e) => e.id === effect.id);
        if (from < 0) throw new Error('Effect not found');
        if (from === newIndex) return true;
        try {
          await api.post(`${path}/effects/${group}/move/${newIndex + base}`, src, { quiet: true });
        } catch (e) { if (e.status === 400 || e.status === 404) continue; throw e; }
        chain = chainOf(await fetchOwner(kind, obj), group);
        const now = chain.findIndex((e) => e.id === effect.id);
        if (now === newIndex) { if (known === null) setBase(base); return true; }
        if (now !== from) {
          // Moved, but landed off by one (insert-before semantics): nudge once.
          const fix = newIndex + base + (now < newIndex ? 1 : -1);
          try { await api.post(`${path}/effects/${group}/move/${fix}`, src, { quiet: true }); } catch { /* ignore */ }
          return true;
        }
      }
    }
    throw new Error('Effect move not supported by this Resolume version');
  }

  async function renameEffect(kind, obj, group, effect, name) {
    const owner = await fetchOwner(kind, obj);
    const idx = chainOf(owner, group).findIndex((e) => e.id === effect.id);
    const base = getBase() === null ? 1 : getBase();
    return api.post(`${ownerPath(kind, obj)}/effects/${group}/${idx + base}/set-display-name`, name);
  }

  Object.assign(ops, { removeEffect, moveEffect, renameEffect });

  Object.assign(model, { ops, P, ownerPath, rows, layerName, clipName, columnName, groupName, deckName, clipState, isEmptyClip, thumbUrl, walkParams, computeSelection, refreshClip });
  IMM.model = model;
})();
