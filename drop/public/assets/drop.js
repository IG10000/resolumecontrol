// Imminence Drop: the page your clients use.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'drop.token';
  const CHUNK = 8 * 1024 * 1024;
  const state = { token: localStorage.getItem(TOKEN_KEY) || '', me: null, setup: null, items: new Map(), cards: new Map(), uploads: [], uploading: false, wake: null };

  // ------------------------------------------------------------ API
  async function api(path, opts = {}) {
    const headers = Object.assign({ 'X-Drop-Token': state.token }, opts.json ? { 'Content-Type': 'application/json' } : {}, opts.headers || {});
    const res = await fetch(path, { method: opts.method || 'GET', headers, body: opts.json ? JSON.stringify(opts.json) : opts.body });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { signOut(data.error); throw new Error(data.error || 'Session ended'); }
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
  }

  // ------------------------------------------------------------ join
  function signOut(message) {
    localStorage.removeItem(TOKEN_KEY);
    state.token = '';
    if (state.es) state.es.close();
    $('app').hidden = true;
    $('join').hidden = false;
    $('who').textContent = '';
    if (message) $('joinErr').textContent = message;
  }
  $('joinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('joinErr').textContent = '';
    try {
      const res = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: $('joinName').value, code: $('joinCode').value }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not join');
      state.token = data.token;
      localStorage.setItem(TOKEN_KEY, data.token);
      localStorage.setItem('drop.name', $('joinName').value);
      start();
    } catch (err) { $('joinErr').textContent = err.message; }
  });

  async function start() {
    try { state.me = await api('/api/me'); } catch { return; }
    $('join').hidden = true;
    $('app').hidden = false;
    $('who').innerHTML = '';
    const a = document.createElement('div'); a.textContent = state.me.name;
    const b = document.createElement('div'); b.className = 'tiny'; b.textContent = state.me.event;
    $('who').append(a, b);
    await loadScreens();
    connectStream();
  }

  async function loadScreens() {
    try {
      state.setup = await api('/api/screens');
      $('noScreens').hidden = state.setup.screens.length > 0;
      for (const it of state.items.values()) render(it);
    } catch { /* shown elsewhere */ }
  }

  function connectStream() {
    if (state.es) state.es.close();
    const es = new EventSource('/api/stream?token=' + encodeURIComponent(state.token));
    state.es = es;
    es.addEventListener('snapshot', (e) => { for (const it of JSON.parse(e.data)) upsert(it); });
    es.addEventListener('item', (e) => upsert(JSON.parse(e.data)));
    es.addEventListener('removed', (e) => { const { id } = JSON.parse(e.data); drop(id); });
    es.onerror = () => { if (es.readyState === 2) setTimeout(() => api('/api/me').then(connectStream).catch(() => {}), 3000); };
  }
  setInterval(() => { if (state.token && !$('app').hidden) loadScreens(); }, 30000);

  // ------------------------------------------------------------ uploads (resumable, tus 1.0)
  const fingerprint = (f) => `drop.up.${state.token.slice(0, 8)}.${f.name}.${f.size}.${f.lastModified}`;
  const b64 = (s) => btoa(unescape(encodeURIComponent(s)));

  $('files').addEventListener('change', (e) => {
    for (const f of e.target.files) queueUpload(f);
    e.target.value = '';
  });
  const zone = $('pick');
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); for (const f of e.dataTransfer.files) queueUpload(f); });

  function queueUpload(file) {
    if (file.size > (state.me.maxUploadGB || 50) * 1024 ** 3) { alert(`${file.name} is larger than ${state.me.maxUploadGB} GB.`); return; }
    state.uploads.push(file);
    pump();
  }

  async function pump() {
    if (state.uploading) return;
    const file = state.uploads.shift();
    if (!file) { releaseWake(); return; }
    state.uploading = true;
    holdWake();
    try { await upload(file); } catch (err) { alert(`${file.name}: ${err.message}`); }
    state.uploading = false;
    pump();
  }

  function tusHeaders(extra) { return Object.assign({ 'Tus-Resumable': '1.0.0', 'X-Drop-Token': state.token }, extra); }

  async function upload(file) {
    const key = fingerprint(file);
    let url = localStorage.getItem(key);
    let offset = 0;
    if (url) {
      const head = await fetch(url, { method: 'HEAD', headers: tusHeaders() }).catch(() => null);
      if (head && head.ok) offset = Number(head.headers.get('Upload-Offset')) || 0;
      else url = null;
    }
    if (!url) {
      const res = await fetch('/files', { method: 'POST', headers: tusHeaders({ 'Upload-Length': String(file.size), 'Upload-Metadata': `filename ${b64(file.name)},filetype ${b64(file.type || '')}` }) });
      if (!res.ok) throw new Error((await res.text()) || 'Upload could not start');
      url = res.headers.get('Location');
      localStorage.setItem(key, url);
    }
    let failures = 0;
    while (offset < file.size) {
      const end = Math.min(file.size, offset + CHUNK);
      try {
        offset = await patch(url, file.slice(offset, end), offset);
        failures = 0;
      } catch (err) {
        if (err.fatal) { localStorage.removeItem(key); throw err; }
        failures++;
        if (failures > 30) throw new Error('The connection keeps dropping. Pick the file again to carry on.');
        await new Promise((r) => setTimeout(r, Math.min(15000, 800 * failures)));
        const head = await fetch(url, { method: 'HEAD', headers: tusHeaders() }).catch(() => null);
        if (head && head.ok) offset = Number(head.headers.get('Upload-Offset')) || offset;
        else if (head && (head.status === 404 || head.status === 401)) { localStorage.removeItem(key); throw new Error('The upload was cancelled.'); }
      }
    }
    localStorage.removeItem(key);
  }

  function patch(url, blob, offset) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PATCH', url);
      const h = tusHeaders({ 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' });
      for (const k in h) xhr.setRequestHeader(k, h[k]);
      xhr.timeout = 120000;
      xhr.onload = () => {
        if (xhr.status === 204) return resolve(Number(xhr.getResponseHeader('Upload-Offset')));
        if (xhr.status === 409) return resolve(Number(xhr.getResponseHeader('Upload-Offset')) || offset);
        const err = new Error(xhr.responseText || 'Upload failed');
        err.fatal = [400, 401, 404, 410, 413, 507].includes(xhr.status);
        reject(err);
      };
      xhr.onerror = () => reject(new Error('Network error'));
      xhr.ontimeout = () => reject(new Error('Timed out'));
      xhr.send(blob);
    });
  }

  async function holdWake() { try { if (!state.wake && navigator.wakeLock) state.wake = await navigator.wakeLock.request('screen'); } catch { /* not allowed */ } }
  function releaseWake() { if (state.wake) { state.wake.release().catch(() => {}); state.wake = null; } }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.uploading) { state.wake = null; holdWake(); } });

  // ------------------------------------------------------------ items
  const MB = (n) => n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : (n / 1048576).toFixed(1) + ' MB';
  const LABELS = {
    uploading: ['Uploading', 'busy'], uploaded: ['Checking the file', 'busy'], checking: ['Checking the file', 'busy'],
    ready: ['Ready to send', ''], queued: ['Waiting to convert', 'busy'], converting: ['Converting', 'busy'],
    waiting: ['Waiting for the VJ to start it', 'busy'], loading: ['Putting it in Resolume', 'busy'], done: ['With the VJ', 'good'], failed: ['Did not finish', 'bad'], rejected: ['Can\'t use this file', 'bad'],
  };
  const FIT_HELP = { fit: 'Whole picture, black around it if the shape differs.', fill: 'Covers the whole screen, edges may be cut.', stretch: 'Covers the screen, picture is squeezed to fit.' };

  function upsert(it) {
    const prev = state.items.get(it.id);
    state.items.set(it.id, it);
    $('listTitle').hidden = false;
    render(it, prev);
  }
  function drop(id) {
    state.items.delete(id);
    const c = state.cards.get(id);
    if (c) { c.stop(); c.el.remove(); state.cards.delete(id); }
  }

  function card(it) {
    let c = state.cards.get(it.id);
    if (c) return c;
    const el = $('itemTpl').content.firstElementChild.cloneNode(true);
    $('list').prepend(el);
    c = { el, q: (s) => el.querySelector(s), screen: null, fit: 'fit', view: 'screen', src: null, srcUrl: '', raf: 0 };
    c.stop = () => { cancelAnimationFrame(c.raf); if (c.src && c.src.pause) c.src.pause(); };
    c.q('.view').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; c.view = b.dataset.view; seg(c.q('.view'), 'view', c.view); draw(c); });
    c.q('.fit').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; c.fit = b.dataset.fit; seg(c.q('.fit'), 'fit', c.fit); c.q('.fit-help').textContent = FIT_HELP[c.fit]; draw(c); });
    c.q('.fit-help').textContent = FIT_HELP.fit;
    c.q('.play').addEventListener('click', () => { const v = c.src; if (!v || !v.play) return; if (v.paused) { v.play(); loop(c); } else v.pause(); c.q('.play').textContent = v.paused ? 'Play' : 'Pause'; });
    c.q('.send').addEventListener('click', async () => {
      if (!c.screen) { alert('Pick a screen first.'); return; }
      c.q('.send').disabled = true;
      try { upsert(await api(`/api/items/${it.id}/send`, { method: 'POST', json: { screen: c.screen, fit: c.fit } })); }
      catch (err) { alert(err.message); }
      c.q('.send').disabled = false;
    });
    c.q('.remove').addEventListener('click', async () => {
      if (!confirm('Remove this file?')) return;
      const cur = state.items.get(it.id);
      try {
        if (cur && cur.status === 'uploading') await fetch(`/files/${it.id}`, { method: 'DELETE', headers: tusHeaders() });
        else await api(`/api/items/${it.id}`, { method: 'DELETE' });
        drop(it.id);
      } catch (err) { alert(err.message); }
    });
    window.addEventListener('resize', () => draw(c));
    state.cards.set(it.id, c);
    return c;
  }
  function seg(root, key, value) { for (const b of root.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset[key] === value)); }

  // Where the file is, as four steps (a progress you can see is a reason to wait).
  const STEP = { uploading: 0, uploaded: 0, checking: 0, ready: 1, failed: 1, rejected: 0, queued: 2, waiting: 2, converting: 2, loading: 2, done: 4 };
  function renderSteps(c, it) {
    const n = STEP[it.status] ?? 0;
    [...c.q('.steps').children].forEach((li, i) => {
      li.className = i < n ? 'done' : i === n ? (it.status === 'failed' || it.status === 'rejected' ? 'bad' : 'now') : '';
    });
    // A small celebration the moment the file reaches the VJ.
    if (it.status === 'done' && c.lastStatus && c.lastStatus !== 'done') {
      c.el.classList.remove('landed'); void c.el.offsetWidth; c.el.classList.add('landed');
      const burst = document.createElement('div');
      burst.className = 'burst';
      for (let i = 0; i < 14; i++) {
        const p = document.createElement('i'); const a = (i / 14) * Math.PI * 2; const d = 50 + Math.random() * 50;
        p.style.setProperty('--dx', Math.round(Math.cos(a) * d) + 'px'); p.style.setProperty('--dy', Math.round(Math.sin(a) * d) + 'px');
        p.style.setProperty('--c', ['#C6FF3D', '#FFC93C', '#A68BFF', '#4DD8FF'][i % 4]); p.style.setProperty('--r', Math.round(Math.random() * 360) + 'deg');
        burst.appendChild(p);
      }
      c.el.appendChild(burst);
      setTimeout(() => burst.remove(), 1200);
      try { if (navigator.vibrate) navigator.vibrate([12, 70, 18]); } catch { /* no vibration */ }
    }
    c.lastStatus = it.status;
  }

  function render(it) {
    const c = card(it);
    const [label, cls] = LABELS[it.status] || [it.status, ''];
    renderSteps(c, it);
    c.q('.name').textContent = it.name;
    const bits = [MB(it.size)];
    if (it.media && it.media.width) bits.push(`${it.media.width}×${it.media.height}`);
    if (it.media && it.media.duration) bits.push(`${Math.round(it.media.duration)}s`);
    if (it.media && it.media.alpha) bits.push('transparent background');
    c.q('.meta').textContent = bits.join(' · ');
    const st = c.q('.status');
    st.className = 'status ' + cls;
    let pct = '';
    if (it.status === 'uploading') pct = ` ${Math.floor((it.received / it.size) * 100) || 0}%`;
    if (it.status === 'converting') pct = ` ${Math.floor(it.progress * 100)}%`;
    st.textContent = label + pct;
    const bar = c.q('.bar');
    bar.hidden = !['uploading', 'converting'].includes(it.status);
    bar.firstElementChild.style.width = (it.status === 'uploading' ? (it.received / it.size) * 100 : it.progress * 100) + '%';
    const err = c.q('.err');
    err.hidden = !it.error;
    err.textContent = it.error === 'Waiting for Resolume…' ? 'The VJ\'s Resolume is busy or closed. It will go in as soon as it\'s back.' : it.error;
    if (it.status === 'loading' && it.error) err.style.color = 'var(--warn)'; else err.style.color = '';

    const canChoose = it.status === 'ready' || it.status === 'failed';
    const isAudio = it.kind === 'audio';
    const hasPreview = !!it.preview && !isAudio;
    c.q('.stage').hidden = !(hasPreview && state.setup && state.setup.screens.length);
    c.q('.audio-note').hidden = !isAudio;
    c.q('.pick-screen').hidden = !canChoose;
    c.q('.fit').parentElement.hidden = !canChoose || isAudio;
    // Audio goes to a screen's layer too; the picker still shows when there's no picture.
    if (isAudio && canChoose && state.setup && state.setup.screens.length) { c.q('.stage').hidden = false; c.q('.pv').hidden = true; c.q('.view').hidden = true; }
    c.q('.send').hidden = !canChoose || !(state.setup && state.setup.screens.length);
    c.q('.send').textContent = it.status === 'failed' ? 'Try again' : 'Send to the VJ';
    c.q('.remove').hidden = !['uploading', 'uploaded', 'ready', 'waiting', 'failed', 'rejected', 'checking'].includes(it.status);

    if (!canChoose && it.screen) c.screen = it.screen;
    if (!canChoose && it.fit) { c.fit = it.fit; seg(c.q('.fit'), 'fit', c.fit); }
    renderScreens(c, canChoose);

    const slot = c.q('.slot');
    slot.hidden = it.status !== 'done' && !(it.screen && !canChoose);
    if (it.status === 'done' && it.slot) {
      slot.innerHTML = '';
      const t = document.createElement('span');
      t.append('Ready on the VJ\'s desk, waiting for them to play it ');
      const b = document.createElement('b'); b.textContent = `(${screenName(it.screen)})`; t.append(b);
      slot.append(t);
    } else if (it.screen && !canChoose) {
      slot.textContent = `Going to ${screenName(it.screen)} · ${it.fit[0].toUpperCase() + it.fit.slice(1)}`;
    }

    if (hasPreview && it.preview !== c.srcUrl) setSource(c, it);
    draw(c);
  }

  function screenName(id) { const s = state.setup && state.setup.screens.find((x) => x.id === id); return s ? s.name : 'a screen'; }

  function renderScreens(c, enabled) {
    const box = c.q('.screens');
    const screens = (state.setup && state.setup.screens) || [];
    if (!c.screen && screens.length === 1) c.screen = screens[0].id;
    const sig = screens.map((s) => s.id).join('|') + c.screen + enabled;
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.innerHTML = '';
    for (const s of screens) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.textContent = s.name; b.disabled = !enabled;
      b.setAttribute('aria-pressed', String(s.id === c.screen));
      b.addEventListener('click', () => { c.screen = s.id; box.dataset.sig = ''; renderScreens(c, true); draw(c); });
      box.append(b);
    }
  }

  function setSource(c, it) {
    c.stop();
    c.srcUrl = it.preview;
    const url = it.preview + '&token=' + encodeURIComponent(state.token);
    if (it.previewType === 'image') {
      const img = new Image();
      img.onload = () => draw(c);
      img.src = url;
      c.src = img;
      c.q('.play').hidden = true;
    } else {
      const v = document.createElement('video');
      v.muted = true; v.loop = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'auto';
      v.src = url;
      v.addEventListener('loadeddata', () => { draw(c); v.play().then(() => loop(c)).catch(() => { c.q('.play').textContent = 'Play'; }); });
      c.src = v;
      c.q('.play').hidden = false;
      c.q('.play').textContent = 'Pause';
    }
  }

  function loop(c) {
    cancelAnimationFrame(c.raf);
    const tick = () => { draw(c); if (c.src && c.src.paused === false) c.raf = requestAnimationFrame(tick); };
    c.raf = requestAnimationFrame(tick);
  }

  function draw(c) {
    if (!state.setup || !state.setup.screens.length || c.q('.stage').hidden || c.q('.pv').hidden) return;
    const screen = state.setup.screens.find((s) => s.id === c.screen) || null;
    const canvas = c.q('.pv canvas');
    const w = c.q('.pv').clientWidth || 600;
    if (c.view === 'stage' || !screen) DropPreview.drawStage(canvas, state.setup, screen, c.src, c.fit, w);
    else DropPreview.drawScreen(canvas, state.setup, screen, c.src, c.fit, w);
    canvas.style.height = (canvas.height / canvas.width) * w + 'px';
    c.q('.badge').textContent = screen ? (c.view === 'stage' ? 'Whole stage' : screen.name) : 'Pick a screen';
    c.q('.approx').hidden = !screen || screen.exact !== false;
  }

  // ------------------------------------------------------------ go
  if (state.token) start(); else { $('join').hidden = false; $('joinName').value = localStorage.getItem('drop.name') || ''; }
  const fromLink = new URLSearchParams(location.search).get('code');
  if (fromLink) $('joinCode').value = fromLink.toUpperCase();
})();
