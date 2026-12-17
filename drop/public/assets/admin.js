// Imminence Drop: your page (PIN protected).
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const S = { pin: sessionStorage.getItem('drop.pin') || '', status: null, items: new Map(), mapping: {} };
  const el = (tag, attrs = {}, ...children) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    }
    for (const c of children.flat()) if (c != null) e.append(c);
    return e;
  };

  async function api(path, opts = {}) {
    const headers = { 'X-Drop-Pin': S.pin };
    let body = opts.body;
    if (opts.json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.json); }
    const res = await fetch('/admin/api' + path, { method: opts.method || 'GET', headers, body });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { logout('Wrong PIN, or too many tries. Wait a minute.'); throw new Error('PIN'); }
    if (!res.ok) throw new Error(data.error || 'Failed');
    return data;
  }

  // ------------------------------------------------------------ login
  function logout(msg) {
    sessionStorage.removeItem('drop.pin');
    S.pin = '';
    if (S.es) S.es.close();
    $('admin').hidden = true; $('login').hidden = false;
    $('loginErr').textContent = msg || '';
  }
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    S.pin = $('pin').value.trim();
    try { await refresh(); sessionStorage.setItem('drop.pin', S.pin); start(); } catch { /* shown */ }
  });

  async function start() {
    $('login').hidden = true; $('admin').hidden = false;
    const items = await api('/items');
    S.items = new Map(items.map((i) => [i.id, i]));
    renderItems();
    stream();
    setInterval(() => refresh().catch(() => {}), 15000);
  }

  function stream() {
    if (S.es) S.es.close();
    const es = new EventSource('/admin/api/stream?pin=' + encodeURIComponent(S.pin));
    S.es = es;
    es.onopen = () => { $('live').className = 'status good'; $('live').textContent = 'Live'; };
    es.onerror = () => { $('live').className = 'status bad'; $('live').textContent = 'Reconnecting'; };
    es.addEventListener('snapshot', (e) => { S.items = new Map(JSON.parse(e.data).map((i) => [i.id, i])); renderItems(); });
    es.addEventListener('item', (e) => { const it = JSON.parse(e.data); S.items.set(it.id, it); renderItems(); });
    es.addEventListener('removed', (e) => { S.items.delete(JSON.parse(e.data).id); renderItems(); });
    es.addEventListener('resolume', (e) => { if (S.status) { S.status.resolume = JSON.parse(e.data); renderStatus(); } });
  }

  // ------------------------------------------------------------ status
  async function refresh() {
    S.status = await api('/status');
    renderStatus();
    return S.status;
  }

  function renderStatus() {
    const st = S.status;
    const ip = st.addresses[0] || location.hostname;
    $('clientUrl').textContent = `http://${ip}:${st.port}/`;
    $('code').textContent = st.event.code;
    $('ends').textContent = 'Works until ' + new Date(st.event.endsAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    const r = st.resolume;
    $('resStatus').className = 'status ' + (r.ok ? 'good' : 'bad');
    $('resStatus').textContent = r.ok ? 'Connected' : 'Not reachable';
    $('resInfo').innerHTML = '';
    if (r.ok) {
      const p = r.product || {};
      $('resInfo').append(el('div', {}, el('b', {}, `${p.name || 'Resolume'} ${[p.major, p.minor, p.micro].filter((x) => x != null).join('.')}`)),
        el('div', {}, `Composition ${r.comp.width}×${r.comp.height}, ${r.comp.layers.length} layers, ${r.comp.columns} columns`));
    } else $('resInfo').append(el('div', {}, r.error || ''), el('div', {}, `Looking at ${st.resolumeHost}. In Arena: Preferences > Webserver > turn it on.`));
    const f = st.ffmpeg;
    $('ffStatus').className = 'status ' + (f.ok ? (f.dxv ? 'good' : 'warn') : 'bad');
    $('ffStatus').textContent = f.ok ? (f.dxv ? 'DXV ready' : 'No DXV') : 'Missing';
    $('ffInfo').textContent = f.ok
      ? `Version ${f.version}. ${f.dxv ? 'Videos become DXV, transparent ones HAP Alpha.' : 'This FFmpeg can\'t make DXV, so videos become HAP. Install FFmpeg 8 or newer to get DXV.'}`
      : f.error;
    $('disk').innerHTML = '';
    $('disk').append(`Free space for clips: `, el('b', {}, `${st.freeGB} GB`));

    const alerts = $('alerts');
    alerts.innerHTML = '';
    if (!st.setup || !st.setup.source) alerts.append(el('div', { class: 'notice', style: 'margin-bottom:12px' }, 'No screen map loaded yet, so clients see one screen: the whole composition. Load your Advanced Output setup below.'));
    if (!Object.keys(st.mapping).length) alerts.append(el('div', { class: 'notice bad', style: 'margin-bottom:12px' }, 'No screen has a layer yet, so clients can upload but can\'t send. Pick a layer for each screen below and save.'));
    if (st.freeGB < 20) alerts.append(el('div', { class: 'notice bad', style: 'margin-bottom:12px' }, `Only ${st.freeGB} GB free on the clips drive.`));

    renderScreenFiles();
    if (!S.mapDirty) { S.mapping = JSON.parse(JSON.stringify(st.mapping)); renderScreens(); }
    const form = $('settings');
    if (!form.dataset.touched) {
      form.eventName.value = st.event.name;
      form.maxUploadGB.value = st.maxUploadGB;
      form.resolume.value = st.resolumeHost;
      form.ffmpeg.value = st.ffmpeg.ffmpeg;
      form.ffprobe.value = st.ffmpeg.ffprobe;
      form.mediaDir.value = st.mediaDir;
      form.yUp.checked = !!st.yUp;
    }
  }

  $('newCode').addEventListener('click', async () => {
    if (!confirm('Make a new code? Clients who already joined have to enter the new one.')) return;
    S.status = await api('/settings', { method: 'PUT', json: { event: { newCode: true } } });
    renderStatus();
  });

  // ------------------------------------------------------------ screens
  function renderScreenFiles() {
    const sel = $('screenFile');
    const st = S.status;
    const sig = st.candidates.map((c) => c.path).join('|') + st.screenFile;
    if (sel.dataset.sig === sig) return;
    sel.dataset.sig = sig;
    sel.innerHTML = '';
    if (!st.candidates.length) sel.append(el('option', { value: '' }, 'No setups found in Documents > Resolume Arena'));
    for (const c of st.candidates) sel.append(el('option', { value: c.path, selected: c.path === st.screenFile }, c.label));
    const s = st.setup;
    $('setupInfo').textContent = s && s.source ? `Loaded "${s.name}"${s.arena ? ' from ' + s.arena : ''}: composition ${s.comp.w}×${s.comp.h}, ${s.screens.length} screens.` : '';
  }
  $('loadFile').addEventListener('click', async () => {
    const path = $('screenFile').value;
    if (!path) return;
    try { S.status = await api('/screens/load', { method: 'POST', json: { path } }); S.mapDirty = false; renderStatus(); } catch (e) { alert(e.message); }
  });
  $('xmlFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      S.status = await api('/screens/upload?name=' + encodeURIComponent(f.name.replace(/\.xml$/i, '')), { method: 'POST', body: await f.text(), headers: {} });
      S.mapDirty = false; renderStatus();
    } catch (err) { alert(err.message); }
    e.target.value = '';
  });

  function renderScreens() {
    const st = S.status;
    const box = $('screens');
    box.innerHTML = '';
    const layers = (st.resolume.ok && st.resolume.comp.layers) || [];
    for (const sc of st.setup.screens) {
      const m = S.mapping[sc.id] || {};
      const canvas = el('canvas');
      const sel = el('select', { class: 'input' }, el('option', { value: '' }, 'Not for clients'));
      const known = new Set();
      for (const l of layers) {
        known.add(l.id);
        const hint = sc.suggestedLayer === l.index ? '  (feeds this screen)' : '';
        sel.append(el('option', { value: String(l.id), selected: m.layerId === l.id || (!m.layerId && m.layerIndex === l.index) }, `${l.index}. ${l.name}${hint}`));
      }
      if (m.layerId && !known.has(m.layerId)) sel.append(el('option', { value: 'keep', selected: true }, `${m.layerIndex}. ${m.layerName || 'Layer'} (saved)`));
      if (!layers.length && !m.layerId) sel.append(el('option', { value: '', disabled: true }, 'Open Resolume to pick a layer'));
      sel.addEventListener('change', () => {
        S.mapDirty = true;
        $('mapSaved').textContent = 'Not saved';
        if (!sel.value) { delete S.mapping[sc.id]; return; }
        if (sel.value === 'keep') return;
        const l = layers.find((x) => String(x.id) === sel.value);
        S.mapping[sc.id] = { layerId: l.id, layerIndex: l.index, layerName: l.name, clients: true };
      });
      const info = el('div', { class: 'kv' },
        el('div', {}, el('b', {}, sc.name), sc.enabled === false ? ' (turned off in Resolume)' : ''),
        el('div', {}, `Area ${sc.region.w}×${sc.region.h} at ${sc.region.x},${sc.region.y} of the composition · ${sc.slices.filter((x) => !x.mask).length} slices · input: ${sc.inputs.join(', ') || 'composition'}`),
        sc.exact === false ? el('div', {}, 'Has warped or masked slices: the client preview is close, not exact.') : null,
        sc.suggestedLayer && !layers.some((l) => l.index === sc.suggestedLayer) ? el('div', {}, `Resolume says this screen shows layer ${sc.suggestedLayer}.`) : null);
      box.append(el('div', { class: 'screen-row' }, canvas, el('div', { class: 'stack' }, info, sel)));
      requestAnimationFrame(() => DropPreview.drawMap(canvas, st.setup, sc, 180));
    }
  }
  $('saveMap').addEventListener('click', async () => {
    try {
      S.status = await api('/mapping', { method: 'PUT', json: { mapping: S.mapping } });
      S.mapDirty = false;
      $('mapSaved').textContent = 'Saved';
      renderStatus();
    } catch (e) { alert(e.message); }
  });

  // ------------------------------------------------------------ settings
  $('settings').addEventListener('input', () => { $('settings').dataset.touched = '1'; $('setSaved').textContent = 'Not saved'; });
  $('settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const json = {
      event: { name: f.eventName.value, hours: f.hours.value ? Number(f.hours.value) : undefined },
      maxUploadGB: Number(f.maxUploadGB.value), resolume: f.resolume.value.trim(), ffmpeg: f.ffmpeg.value, ffprobe: f.ffprobe.value,
      mediaDir: f.mediaDir.value, yUp: f.yUp.checked,
    };
    try {
      S.status = await api('/settings', { method: 'PUT', json });
      delete f.dataset.touched; f.hours.value = '';
      $('setSaved').textContent = 'Saved';
      renderStatus();
    } catch (err) { alert(err.message); }
  });

  // ------------------------------------------------------------ uploads
  const LABEL = {
    uploading: 'Uploading', uploaded: 'Checking', checking: 'Checking', ready: 'Waiting for client to send', queued: 'Waiting to convert',
    converting: 'Converting', loading: 'Loading into Resolume', done: 'In Resolume', failed: 'Failed', rejected: 'Rejected',
  };
  const CLS = { done: 'good', failed: 'bad', rejected: 'bad', ready: '', uploading: 'busy', uploaded: 'busy', checking: 'busy', queued: 'busy', converting: 'busy', loading: 'busy' };
  const screenName = (id) => { const s = S.status && S.status.setup.screens.find((x) => x.id === id); return s ? s.name : '—'; };

  function renderItems() {
    const tb = $('items');
    tb.innerHTML = '';
    const list = [...S.items.values()].sort((a, b) => b.createdAt - a.createdAt);
    if (!list.length) { tb.append(el('tr', {}, el('td', { colspan: 6, class: 'muted' }, 'Nothing yet.'))); return; }
    for (const it of list) {
      let pct = '';
      if (it.status === 'uploading') pct = ` ${Math.floor((it.received / it.size) * 100) || 0}%`;
      if (it.status === 'converting') pct = ` ${Math.floor(it.progress * 100)}%`;
      const thumb = it.thumb || (it.previewType === 'image' ? it.preview : null);
      const where = it.slot
        ? el('div', {}, el('b', {}, `${it.slot.layerName} · ${it.slot.columnName}`), el('div', { class: 'tiny' }, `${screenName(it.screen)} · ${it.fit} · ${it.output ? it.output.label : ''}`))
        : it.screen ? el('div', {}, screenName(it.screen), el('div', { class: 'tiny' }, it.fit)) : '—';
      const actions = el('div', { class: 'row' });
      if (it.status === 'failed') actions.append(el('button', { class: 'btn small', type: 'button', onclick: () => act(it, '/retry') }, 'Retry'));
      if (it.status === 'done' || (it.status === 'failed' && it.output)) actions.append(el('button', { class: 'btn small', type: 'button', onclick: () => act(it, '/reload') }, 'Load again'));
      if (['ready', 'done', 'failed'].includes(it.status) && it.kind) {
        const sel = el('select', { class: 'btn small' }, el('option', { value: '' }, 'Send to…'));
        for (const sc of S.status.setup.screens) if (S.status.mapping[sc.id]) sel.append(el('option', { value: sc.id }, sc.name));
        sel.addEventListener('change', () => { if (sel.value) act(it, '/send', { screen: sel.value, fit: it.fit || 'fit' }); });
        actions.append(sel);
      }
      actions.append(el('button', { class: 'btn small ghost', type: 'button', title: 'Remove from this list (converted clips stay on disk and in Resolume)', onclick: () => { if (confirm('Remove from the list? Clips already in Resolume stay there.')) act(it, '', null, 'DELETE'); } }, '✕'));
      const warn = (it.warnings || []).length ? el('div', { class: 'tiny', style: 'color:var(--warn)' }, it.warnings.join(' ')) : null;
      tb.append(el('tr', {},
        el('td', {}, thumb ? el('img', { class: 'thumb', src: thumb + '&pin=' + encodeURIComponent(S.pin), alt: '' }) : el('div', { class: 'thumb' })),
        el('td', {}, el('div', { style: 'font-weight:600;overflow-wrap:anywhere' }, it.name), el('div', { class: 'tiny' }, mb(it.size) + (it.media && it.media.width ? ` · ${it.media.width}×${it.media.height}` : '') + (it.media && it.media.alpha ? ' · transparent' : '')), it.error ? el('div', { class: 'tiny', style: 'color:var(--danger)' }, it.error) : null, warn),
        el('td', { class: 'hide-sm' }, it.client),
        el('td', {}, el('span', { class: 'status ' + (CLS[it.status] || '') }, (LABEL[it.status] || it.status) + pct)),
        el('td', { class: 'hide-sm' }, where),
        el('td', {}, actions)));
    }
  }
  const mb = (n) => n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : (n / 1048576).toFixed(1) + ' MB';
  async function act(it, path, json, method = 'POST') {
    try { await api(`/items/${it.id}${path}`, { method, json: json || (method === 'POST' ? {} : undefined) }); }
    catch (e) { alert(e.message); }
  }

  if (S.pin) refresh().then(start).catch(() => {}); else $('login').hidden = false;
})();
