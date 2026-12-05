/* Imminence · LIBRARY view: effects, sources/generators and files. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { h, clear, haptic, toast, Scope, model, settings, store } = IMM;
  const ops = model.ops;

  const root = document.getElementById('view-library');
  let tab = 'effects';
  let group = 'video';
  let target = null; // {kind, id, group?}
  let query = '';
  let favOnly = false;

  const tabs = h('div.seg.lib-tabs',
    h('button.seg-btn.on', { type: 'button', 'data-tab': 'effects' }, 'Effects'),
    h('button.seg-btn', { type: 'button', 'data-tab': 'sources' }, 'Sources'),
    h('button.seg-btn', { type: 'button', 'data-tab': 'files' }, 'Files'));
  const targetEl = h('div.lib-target');
  const search = h('input.input.search', { type: 'search', placeholder: 'Search…', autocapitalize: 'off', spellcheck: 'false' });
  const favBtn = h('button.btn.sm.icon', { type: 'button', title: 'Favourites only' }, '★');
  const groupSeg = h('div.seg.sm',
    h('button.seg-btn.on', { type: 'button', 'data-group': 'video' }, 'Video'),
    h('button.seg-btn', { type: 'button', 'data-group': 'audio' }, 'Audio'));
  const tools = h('div.lib-tools', search, groupSeg, favBtn);
  const list = h('div.lib-list');
  root.append(tabs, targetEl, tools, list);

  tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
  groupSeg.addEventListener('click', (e) => { const b = e.target.closest('[data-group]'); if (!b) return; group = b.dataset.group; for (const x of groupSeg.children) x.classList.toggle('on', x === b); render(); });
  search.addEventListener('input', IMM.debounce(() => { query = search.value.trim().toLowerCase(); render(); }, 120));
  favBtn.addEventListener('click', () => { favOnly = !favOnly; favBtn.classList.toggle('on', favOnly); render(); });

  function setTab(t) {
    tab = t;
    for (const b of tabs.children) b.classList.toggle('on', b.dataset.tab === t);
    groupSeg.hidden = t !== 'effects';
    tools.hidden = t === 'files';
    render();
  }

  // ------------------------------------------------------------------ target
  function defaultTarget() {
    const sel = model.selection;
    if (tab === 'sources' || tab === 'files') return sel.clip ? { kind: 'clip', id: sel.clip.id } : null;
    if (sel.clip && !model.isEmptyClip(sel.clip)) return { kind: 'clip', id: sel.clip.id };
    if (sel.layer) return { kind: 'layer', id: sel.layer.id };
    if (sel.group) return { kind: 'layergroup', id: sel.group.id };
    return { kind: 'composition' };
  }
  function targetObj(t) {
    if (!t) return null;
    if (t.kind === 'clip') return model.clips.get(t.id);
    if (t.kind === 'layer') return model.layers.get(t.id);
    if (t.kind === 'layergroup') return model.groups.get(t.id);
    return model.comp;
  }
  function targetLabel(t) {
    const o = targetObj(t);
    if (!o) return null;
    if (t.kind === 'clip') {
      const l = model.clipLayer.get(o.id);
      return `Clip · ${model.clipName(o) || 'empty slot'} (${l ? model.layerName(l) : ''}, col ${o._column})`;
    }
    if (t.kind === 'layer') return `Layer · ${model.layerName(o)}`;
    if (t.kind === 'layergroup') return `Group · ${model.groupName(o)}`;
    return 'Composition (master output)';
  }
  function renderTarget() {
    clear(targetEl);
    const t = target || defaultTarget();
    const label = targetLabel(t);
    const verb = tab === 'effects' ? 'Add to' : 'Load into';
    targetEl.append(h('span.dim', verb), h('span.lib-target-name', label || 'No clip selected'));
    const change = h('button.btn.sm', { type: 'button' }, 'Change');
    change.addEventListener('click', pickTarget);
    targetEl.appendChild(change);
    targetEl.classList.toggle('warn', !label);
  }
  function pickTarget() {
    const sel = model.selection;
    const items = [];
    if (tab === 'effects') items.push({ label: 'Composition', action: () => { target = { kind: 'composition' }; renderTarget(); } });
    if (tab === 'effects' && sel.group) items.push({ label: 'Group · ' + model.groupName(sel.group), action: () => { target = { kind: 'layergroup', id: sel.group.id }; renderTarget(); } });
    if (tab === 'effects') {
      for (const r of model.rows()) {
        const ls = r.type === 'group' ? r.layers : [r.layer];
        for (const l of ls) items.push({ label: 'Layer · ' + model.layerName(l), action: () => { target = { kind: 'layer', id: l.id }; renderTarget(); } });
      }
    }
    if (sel.clip) items.push({ label: 'Selected clip · ' + (model.clipName(sel.clip) || 'empty slot'), action: () => { target = { kind: 'clip', id: sel.clip.id }; renderTarget(); } });
    items.push({ label: 'Pick a clip in the grid…', sub: 'Long-press a clip slot → Load source / Add effect', action: () => IMM.app.show('launch') });
    IMM.menu('Choose target', items);
  }

  // ------------------------------------------------------------------ favourites
  const favKey = () => 'fav.' + tab;
  const favs = () => new Set(store.get(favKey(), []));
  function toggleFav(key) {
    const f = favs();
    if (f.has(key)) f.delete(key); else f.add(key);
    store.set(favKey(), [...f]);
  }

  // ------------------------------------------------------------------ list
  function render() {
    renderTarget();
    clear(list);
    if (tab === 'files') return renderFiles();
    const data = tab === 'effects' ? (model.effects[group] || []) : Object.values(model.sources || {}).flat();
    if (!data.length) { list.appendChild(h('div.empty-state', h('p', tab === 'effects' ? 'No effects received yet.' : 'No sources received yet.'), h('p.dim', 'They arrive when the app connects to Resolume.'))); return; }
    const f = favs();
    const groupOf = (item) => item.category || 'Other';
    const shown = data.filter((it) => {
      if (favOnly && !f.has(it.name)) return false;
      if (!query) return true;
      return (it.name + ' ' + (it.description || '') + ' ' + groupOf(it) + ' ' + (it.presets || []).map((p) => p.name).join(' ')).toLowerCase().includes(query);
    });
    const byCat = new Map();
    for (const it of shown) { const c = groupOf(it); if (!byCat.has(c)) byCat.set(c, []); byCat.get(c).push(it); }
    if (!shown.length) list.appendChild(h('p.dim.pad', favOnly ? 'No favourites yet — tap ☆ on an item.' : 'Nothing matches.'));
    const srcGroup = (it) => {
      for (const [k, arr] of Object.entries(model.sources || {})) if (arr.includes(it)) return k;
      return 'video';
    };
    for (const [cat, items] of [...byCat.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      list.appendChild(h('div.list-title', cat));
      for (const it of items.sort((a, b) => a.name.localeCompare(b.name))) {
        const g = tab === 'effects' ? group : srcGroup(it);
        const base = `${tab === 'effects' ? 'effect' : 'source'}:///${g}/${encodeURIComponent(it.name)}`;
        const star = h('button.star' + (f.has(it.name) ? '.on' : ''), { type: 'button', 'aria-label': 'Favourite' }, f.has(it.name) ? '★' : '☆');
        star.addEventListener('click', (e) => { e.stopPropagation(); toggleFav(it.name); render(); });
        const presets = (it.presets || []).length ? h('div.presets', it.presets.map((p) => {
          const b = h('button.chip.preset', { type: 'button' }, p.name);
          b.addEventListener('click', (e) => { e.stopPropagation(); apply(`${base}/${encodeURIComponent(p.name)}`, `${it.name} · ${p.name}`); });
          return b;
        })) : null;
        const row = h('div.lib-item', h('div.lib-item-main', h('div.lib-name', it.name), it.description ? h('div.lib-desc', it.description) : null), star);
        row.addEventListener('click', () => apply(base, it.name));
        list.appendChild(h('div.lib-entry', row, presets));
      }
    }
  }

  async function apply(uri, label) {
    if (settings.get('perfLock')) { toast('Performance lock is on', 'error'); return; }
    const t = target || defaultTarget();
    const obj = targetObj(t);
    if (!obj) { toast('Select a clip first (long-press a slot in Launch)', 'error', 3000); return; }
    haptic(12);
    try {
      if (tab === 'effects') {
        await ops.addEffect(t.kind, obj, uri, group);
        toast(`${label} → ${targetLabel(t)}`, 'ok', 1600);
      } else {
        if (t.kind !== 'clip') { toast('Sources load into a clip slot', 'error'); return; }
        await ops.clipOpen(obj, uri);
        toast(`${label} loaded`, 'ok', 1400);
      }
    } catch (e) { toast(e.message || String(e), 'error', 4000); }
  }

  function renderFiles() {
    const recent = store.get('recentFiles', []);
    const input = h('input.input', { type: 'text', placeholder: 'C:\\Users\\VJ\\Videos\\clip.mov   or   /Users/vj/Movies/clip.mov', spellcheck: 'false', autocapitalize: 'off' });
    const load = async (p) => {
      const t = target || defaultTarget();
      const obj = targetObj(t);
      if (!obj || t.kind !== 'clip') { toast('Select a clip slot first', 'error'); return; }
      try {
        await ops.clipOpen(obj, IMM.toFileUrl(p));
        const r = [p, ...recent.filter((x) => x !== p)].slice(0, 25);
        store.set('recentFiles', r);
        toast('File loaded', 'ok', 1200);
        render();
      } catch (e) { toast(e.message, 'error', 4000); }
    };
    list.append(
      h('p.hint', 'Load any media file from the Resolume computer into the target clip. Paste the full path — spaces and Windows backslashes are handled for you.'),
      input,
      h('div.btn-row', h('button.btn.primary', { type: 'button', onclick: () => input.value.trim() && load(input.value.trim()) }, 'Load file')));
    if (recent.length) {
      list.appendChild(h('div.list-title', 'Recent'));
      for (const p of recent) {
        const b = h('button.lib-item', { type: 'button' }, h('div.lib-item-main', h('div.lib-name', p.split(/[\\/]/).pop()), h('div.lib-desc', p)));
        b.addEventListener('click', () => load(p));
        list.appendChild(b);
      }
    }
  }

  model.on('effects', () => { if (IMM.app && IMM.app.current === 'library') render(); });
  model.on('sources', () => { if (IMM.app && IMM.app.current === 'library') render(); });
  model.on('selection', () => { if (IMM.app && IMM.app.current === 'library') renderTarget(); });

  IMM.library = {
    show() { render(); },
    open(t, tgt) {
      if (tgt) target = { kind: tgt.kind, id: tgt.id };
      if (tgt && tgt.group) { group = tgt.group; for (const x of groupSeg.children) x.classList.toggle('on', x.dataset.group === group); }
      setTab(t || tab);
    },
    resetTarget() { target = null; },
  };
  setTab('effects');
})();
