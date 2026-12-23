/* Imminence · UPLOADS view: client uploads (Drop) inside the controller.
 *
 * When the app is opened from the Imminence helper (http://<pc>:8090/vj/),
 * the helper serves this page, passes every Resolume call through to Resolume,
 * and runs client uploads. One PIN logs this phone in for both.
 *
 * When the app is opened straight from Resolume's own webserver
 * (http://<pc>:8080/imminence/), show control works as before and this tab
 * explains how to get uploads too. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { h, clear, toast, confirmDialog, haptic, ui, conn, Emitter } = IMM;

  const root = document.getElementById('view-uploads');
  const tabBtn = document.querySelector('#tabbar [data-tab="uploads"]');
  // The demo pages (dev/demo) set IMM_VIA_HELPER, since they aren't served from /vj/.
  const viaHelper = window.IMM_VIA_HELPER === true || /^\/vj(\/|$)/.test(location.pathname);

  const S = {
    mode: viaHelper ? 'checking' : 'classic', // checking | login | ready | unreachable | classic
    status: null,
    items: new Map(),
    mapping: {},
    mapDirty: false,
    es: null,
    timer: null,
    visible: false,
  };
  const bus = new Emitter();

  // ------------------------------------------------------------ helper API (same origin, cookie login)
  async function api(path, opts = {}) {
    const headers = {};
    let body = opts.body;
    if (opts.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.json); }
    if (opts.text !== undefined) { headers['Content-Type'] = 'text/plain'; body = opts.text; }
    const res = await fetch('/admin/api' + path, { method: opts.method || 'GET', headers, body, credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { needLogin(); throw new Error('Log in first'); }
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
  }

  // ------------------------------------------------------------ login
  let loginEl = null;
  function needLogin() {
    if (S.mode === 'login') return;
    S.mode = 'login';
    stopLive();
    showLogin();
    render();
  }
  function showLogin(msg) {
    if (loginEl) { loginEl.querySelector('.login-err').textContent = msg || ''; return; }
    const input = h('input.input.pin-input#vj-pin', { type: 'password', inputmode: 'numeric', autocomplete: 'current-password', maxlength: '12', placeholder: 'PIN', 'aria-label': 'PIN' });
    const err = h('div.login-err', msg || '');
    const btn = h('button.btn.primary.wide', { type: 'submit' }, 'Open');
    // Big keypad: easy to hit one-handed in the dark. The PIN box stays for a keyboard or a password manager.
    const dots = h('div.pin-dots', { 'aria-hidden': 'true' });
    const paintDots = () => {
      const n = Math.max(4, input.value.length);
      dots.replaceChildren(...Array.from({ length: Math.min(12, n) }, (_, i) => h('span' + (i < input.value.length ? '.on' : ''))));
    };
    input.addEventListener('input', paintDots);
    const key = (label, fn, cls = '') => h('button.pin-key' + cls, { type: 'button', 'aria-label': label === '⌫' ? 'Delete' : label, onclick: () => { fn(); haptic('tick'); paintDots(); } }, label);
    const pad = h('div.pin-pad',
      ...'123456789'.split('').map((d) => key(d, () => { if (input.value.length < 12) input.value += d; })),
      key('⌫', () => { input.value = input.value.slice(0, -1); }, '.ghost'),
      key('0', () => { if (input.value.length < 12) input.value += '0'; }),
      h('button.pin-key.go', { type: 'submit', 'aria-label': 'Open' }, '→'));
    paintDots();
    const form = h('form.login-card', IMM.imp('wake', 84), IMM.lockup('login-lockup'),
      h('div.login-title', 'Your VJ app'),
      h('p.hint', 'Enter the PIN shown in the Imminence window on the Resolume computer. This phone stays logged in for 30 days.'),
      dots, input, err, pad, btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      btn.disabled = true;
      try {
        const r = await fetch('/vj/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: input.value.trim() }), credentials: 'same-origin' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
          err.textContent = j.error || 'That didn\'t work.';
          form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
          haptic('warn'); input.value = ''; paintDots(); return;
        }
        form.classList.add('unlocked');
        const face = form.querySelector('.imp'); if (face) face.classList.replace('wake', 'happy');
        haptic('success');
        await new Promise((res) => setTimeout(res, 380));
        hideLogin();
        loggedIn();
        conn.reconnectNow();
      } catch { err.textContent = 'The Imminence helper isn\'t answering. Is its window open on the Resolume computer?'; }
      finally { btn.disabled = false; }
    });
    loginEl = h('div.login-screen', form);
    document.body.appendChild(loginEl);
    document.body.classList.add('locked-out');
    setTimeout(() => input.focus(), 200);
  }
  function hideLogin() {
    if (loginEl) { loginEl.remove(); loginEl = null; }
    document.body.classList.remove('locked-out');
  }
  async function logout() {
    const ok = await confirmDialog('Log this phone out?', 'You\'ll need the PIN to get back in. The show keeps running.', 'Log out');
    if (!ok) return;
    try { await fetch('/vj/logout', { method: 'POST', credentials: 'same-origin' }); } catch { /* ignore */ }
    location.reload();
  }

  async function checkSession() {
    if (!viaHelper) return;
    try {
      const r = await fetch('/vj/session', { cache: 'no-store', credentials: 'same-origin' });
      const j = await r.json();
      if (j.operator) { if (S.mode !== 'ready') loggedIn(); }
      else needLogin();
    } catch {
      if (S.mode === 'checking') { S.mode = 'unreachable'; render(); }
    }
  }
  // If Resolume keeps refusing us, the login may have run out: check now and then.
  let lastCheck = 0;
  conn.on('state', (s) => {
    if (!viaHelper || s === 'open' || S.mode === 'login') return;
    if (Date.now() - lastCheck < 8000) return;
    lastCheck = Date.now();
    checkSession();
  });

  function loggedIn() {
    S.mode = 'ready';
    ensurePreview();
    refresh().then(() => { startLive(); render(); }).catch(() => render());
  }

  // The slice-map preview (also used by the client page) is served by the helper.
  let previewReady = null;
  function ensurePreview() {
    if (previewReady || window.DropPreview) return previewReady;
    previewReady = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = '/assets/preview.js';
      s.onload = resolve;
      s.onerror = resolve;
      document.head.appendChild(s);
    });
    return previewReady;
  }

  // ------------------------------------------------------------ live data
  async function refresh() {
    S.status = await api('/status');
    if (!S.mapDirty) S.mapping = JSON.parse(JSON.stringify(S.status.mapping || {}));
    bus.emit('status');
    return S.status;
  }
  function startLive() {
    stopLive();
    const es = new EventSource('/admin/api/stream');
    S.es = es;
    es.onopen = () => { S.live = true; renderLive(); };
    es.onerror = () => { S.live = false; renderLive(); };
    es.addEventListener('snapshot', (e) => { S.items = new Map(JSON.parse(e.data).map((i) => [i.id, i])); itemsChanged(); });
    es.addEventListener('item', (e) => {
      const it = JSON.parse(e.data);
      const prev = S.items.get(it.id);
      S.items.set(it.id, it);
      // The peak moment: a client's file has landed in Resolume.
      if (prev && prev.status !== 'done' && it.status === 'done' && it.slot) {
        IMM.celebrate(`${it.name} is in Resolume · ${it.slot.layerName}, ${it.slot.columnName}`, 'happy');
        IMM.tonight.bump('delivered');
        fresh.add(it.id);
      }
      if (!prev && it.status === 'uploading') toast(`${it.client} is sending ${it.name}`, 'info', 2200);
      if (it.status === 'waiting' && (!prev || prev.status !== 'waiting')) { haptic([20, 60, 20]); fresh.add(it.id); }
      itemsChanged();
    });
    es.addEventListener('removed', (e) => { S.items.delete(JSON.parse(e.data).id); itemsChanged(); });
    es.addEventListener('resolume', (e) => { if (S.status) { S.status.resolume = JSON.parse(e.data); bus.emit('status'); } });
    S.timer = setInterval(() => { if (S.visible) refresh().catch(() => {}); }, 15000);
  }
  function stopLive() {
    if (S.es) { S.es.close(); S.es = null; }
    clearInterval(S.timer);
  }

  // ------------------------------------------------------------ tab badge
  const BUSY = new Set(['uploading', 'uploaded', 'checking', 'queued', 'converting', 'loading']);
  function itemsChanged() {
    if (IMM.cueMeaningSync) IMM.cueMeaningSync();
    let busy = 0, failed = 0;
    for (const it of S.items.values()) { if (BUSY.has(it.status) || it.status === 'waiting') busy++; if (it.status === 'failed') failed++; }
    renderHoldBar();
    if (tabBtn) {
      let b = tabBtn.querySelector('.tab-badge');
      const n = busy + failed;
      if (!n) { if (b) b.remove(); }
      else {
        if (!b) { b = h('span.tab-badge'); tabBtn.appendChild(b); }
        b.textContent = n > 9 ? '9+' : String(n);
        b.classList.toggle('bad', failed > 0);
      }
    }
    if (S.visible) renderItems();
  }

  // ------------------------------------------------------------ big files waiting for your Start
  // A bar above the tabs, on every tab, while any file waits. Converting a big
  // file takes CPU from Arena, so it starts only when you press Start.
  const holdBar = h('div.hold-bar', { hidden: true, role: 'status', 'aria-live': 'polite' });
  const appEl = document.getElementById('app');
  const tabbarEl = document.getElementById('tabbar');
  if (appEl && tabbarEl) appEl.insertBefore(holdBar, tabbarEl);
  const waitingList = () => [...S.items.values()].filter((it) => it.status === 'waiting').sort((a, b) => (a.heldAt || a.createdAt) - (b.heldAt || b.createdAt));
  let holdSig = '';
  function renderHoldBar() {
    const list = S.mode === 'ready' ? waitingList() : [];
    const sig = list.map((x) => x.id).join();
    if (sig === holdSig) return;
    holdSig = sig;
    holdBar.hidden = !list.length;
    document.body.classList.toggle('has-hold', list.length > 0);
    clear(holdBar);
    if (!list.length) return;
    const first = list[0];
    const text = list.length === 1
      ? h('div.hold-text', h('b', 'Big file waiting'), h('span', `${first.name} · ${mb(first.size)} · ${first.client}`))
      : h('div.hold-text', h('b', `${list.length} files waiting`), h('span', `${mb(list.reduce((n, x) => n + x.size, 0))} in all · they convert one at a time`));
    holdBar.append(
      h('span.hold-icon', { html: '<svg viewBox="0 0 24 24"><path d="M12 4v10M7.5 9.5 12 14l4.5-4.5"/><path d="M5 19h14"/></svg>' }),
      text,
      list.length === 1
        ? h('button.btn.sm.primary', { type: 'button', onclick: () => start(first) }, 'Start')
        : h('button.btn.sm.primary', { type: 'button', onclick: startAll }, 'Start all'),
      h('button.btn.sm.ghost', { type: 'button', onclick: () => IMM.app.show('uploads') }, 'See'));
  }
  async function start(it) {
    try { await api(`/items/${it.id}/start`, { method: 'POST', json: {} }); haptic('success'); if (IMM.tonight) IMM.tonight.bump('started'); toast(`Converting ${it.name}`, 'ok', 1600); }
    catch (e) { toast(e.message, 'error', 3500); }
  }
  async function startAll() {
    try { const r = await api('/items/start-all', { method: 'POST', json: {} }); haptic('success'); if (IMM.tonight && r.started) IMM.tonight.bump('started', r.started); toast(`${r.started} file${r.started === 1 ? '' : 's'} will convert one at a time`, 'ok', 2000); }
    catch (e) { toast(e.message, 'error', 3500); }
  }

  // ------------------------------------------------------------ view
  const els = {};
  const fresh = new Set(); // items that just landed, for a short highlight
  function render() {
    if (!S.visible) return;
    clear(root);
    const wrap = h('div.stack');
    if (S.mode === 'classic') wrap.appendChild(classicCard());
    else if (S.mode === 'checking') wrap.appendChild(h('p.dim.center-note', 'Checking the Imminence helper…'));
    else if (S.mode === 'unreachable') wrap.appendChild(h('div.notice.bad', 'The Imminence helper isn\'t answering. Is its window still open on the Resolume computer?'));
    else if (S.mode === 'login') wrap.appendChild(h('p.dim.center-note', 'Enter your PIN to see uploads.'));
    else {
      els.alerts = h('div.up-alerts');
      wrap.append(
        h('div.up-head', h('div.up-event'), els.live = h('span.up-live')),
        els.alerts,
        clientsCard(),
        uploadsCard(),
        screensCard(),
        helperCard(),
        settingsCard());
    }
    root.appendChild(wrap);
    if (S.mode === 'ready') { renderStatus(); renderItems(); renderLive(); }
  }

  function classicCard() {
    const url = `http://${location.hostname}:8090/vj/`;
    const s = ui.section('Client uploads', null);
    s.card.classList.add('open');
    s.body.append(
      h('p', 'This copy of the app was opened from Resolume\'s own webserver, so it can control the show but can\'t take client uploads.'),
      h('p.hint', 'Start Imminence on the Resolume computer (start-imminence.cmd) and open this address instead. It has the show controls and the uploads in one app:'),
      h('div.url-box', url),
      h('div.btn-row', h('a.btn.primary', { href: url }, 'Open the full app')));
    return s.card;
  }

  function clientsCard() {
    const s = ui.section('Clients', 'up.clients');
    els.clientUrl = h('div.url-box');
    els.code = h('div.big-code');
    els.ends = h('div.dim.small');
    const copy = h('button.btn.sm', { type: 'button', onclick: () => copyText(els.clientUrl.textContent, 'Client link copied') }, 'Copy link');
    const newCode = h('button.btn.sm', { type: 'button', onclick: makeNewCode }, 'New code');
    s.body.append(
      h('div.small.dim', 'Clients open'), h('div.url-row', els.clientUrl, copy),
      h('div.small.dim.mt', 'Event code'), h('div.url-row', els.code, newCode),
      els.ends);
    return s.card;
  }

  function uploadsCard() {
    const s = ui.section('Uploads', 'up.list');
    els.startAll = h('div.btn-row.tight.start-all-row', { hidden: true }, h('button.btn.primary', { type: 'button', onclick: startAll }, 'Start all waiting files'));
    els.find = h('input.input.search.up-find', { type: 'search', placeholder: 'Find an upload: gold, logo, portrait…', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Find an upload' });
    els.find.value = S.query || '';
    els.find.addEventListener('input', IMM.debounce(() => { S.query = els.find.value.trim(); findUploads(); }, 160));
    s.body.append(
      els.startAll,
      h('div.notice.warn', h('b', 'Never fire the UPLOADS column header. '), 'Fire uploaded clips one at a time. Empty cells in that column can stop what\'s playing on those layers.'),
      els.find,
      els.items = h('div.up-list'));
    return s.card;
  }

  // ------------------------------------------------------------ finding uploads by their labels
  // Words first (on the phone, no internet needed), then the helper's meaning search.
  S.query = '';
  S.found = null; // null = show all, else Map id -> how it matched
  let findSeq = 0;
  async function findUploads() {
    const q = S.query;
    const mySeq = ++findSeq;
    if (!q) { S.found = null; renderItems(); return; }
    const docs = [...S.items.values()].map((it) => ({ key: it.id, name: it.name, file: '', labels: [...(it.labels || []), it.client || '', it.caption || ''], layerName: it.slot ? it.slot.layerName : '' }));
    const hits = IMM.cueParse ? IMM.cueParse.search(q, docs, 50) : [];
    S.found = new Map(hits.map((x) => [x.doc.key, 'words']));
    renderItems();
    try {
      const r = await fetch('/admin/api/meaning/query', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: q, topK: 12, scope: 'uploads' }) });
      const j = await r.json();
      if (mySeq !== findSeq || !r.ok) return;
      for (const m of j.matches || []) {
        const id = String(m.id).replace(/^upload-/, '');
        if (S.items.has(id) && !S.found.has(id)) S.found.set(id, j.mode === 'engine' ? 'meaning' : 'close');
      }
      renderItems();
    } catch { /* words only */ }
  }

  function screensCard() {
    const s = ui.section('Screens and layers', 'up.screens', { open: false });
    els.screenFile = h('select.select');
    const load = h('button.btn.sm', { type: 'button', onclick: loadScreenFile }, 'Load');
    const fileIn = h('input', { type: 'file', accept: '.xml', hidden: true });
    fileIn.addEventListener('change', uploadScreenFile);
    const upl = h('label.btn.sm', fileIn, 'Upload a file');
    els.setupInfo = h('div.dim.small');
    els.screens = h('div.screen-list');
    els.mapSaved = h('span.dim.small');
    s.body.append(
      h('p.hint', 'Load your Advanced Output setup so clients see your real screens, then pick the layer that feeds each screen. Only screens with a layer show up for clients.'),
      h('div.btn-row.tight', els.screenFile, load, upl),
      els.setupInfo,
      els.screens,
      h('div.btn-row', h('button.btn.primary', { type: 'button', onclick: saveMapping }, 'Save screens'), els.mapSaved));
    return s.card;
  }

  function helperCard() {
    const s = ui.section('Resolume, FFmpeg and disk', 'up.helper', { open: false });
    els.helper = h('div.kv');
    s.body.appendChild(els.helper);
    return s.card;
  }

  function settingsCard() {
    const s = ui.section('Upload settings', 'up.settings', { open: false });
    const f = (label, name, attrs = {}) => h('label.field', h('span', label), h('input.input', { name, ...attrs }));
    const form = h('form.up-settings',
      f('Event name', 'eventName', { maxlength: '60' }),
      f('Code works for (hours from now)', 'hours', { type: 'number', min: '1', max: '336', placeholder: '24' }),
      f('Biggest file allowed (GB)', 'maxUploadGB', { type: 'number', min: '1', max: '500' }),
      f('Resolume address', 'resolume', { placeholder: '127.0.0.1:8080' }),
      f('FFmpeg program', 'ffmpeg', { placeholder: 'ffmpeg' }),
      f('FFprobe program', 'ffprobe', { placeholder: 'ffprobe' }),
      f('Folder for converted clips', 'mediaDir'),
      h('label.field', h('span', 'Files that wait for your Start'),
        h('select.select', { name: 'holdMode' },
          h('option', { value: 'big' }, 'Big files only'),
          h('option', { value: 'all' }, 'Every file'),
          h('option', { value: 'off' }, 'None: convert straight away'))),
      f('Big means this size or more (MB)', 'holdOverMB', { type: 'number', min: '1', max: '500000', placeholder: '500' }),
      h('label.check', h('input', { type: 'checkbox', name: 'yUp' }), h('span', 'Flip up and down when placing clips (only if test 3 put a clip in the wrong place vertically)')),
      h('div.cue-sub', 'Meaning search (optional)'),
      els.meaningState = h('p.hint.small'),
      f('Meaning engine address', 'meaningUrl', { placeholder: 'https://meaning.<you>.workers.dev', inputmode: 'url', autocapitalize: 'off', spellcheck: 'false' }),
      h('div.small.dim', 'Pairing code (send it to Claude once; it isn\'t a password)'),
      h('div.url-row', els.pairCode = h('div.url-box.pair-code'), h('button.btn.sm', { type: 'button', onclick: () => copyText(els.pairCode.textContent, 'Pairing code copied') }, 'Copy')),
      h('label.check', h('input', { type: 'checkbox', name: 'meaningUploads' }), h('span', 'Search uploads by meaning too (sends each upload\'s file name and labels to your meaning engine)')),
      h('label.check', h('input', { type: 'checkbox', name: 'meaningCaptions' }), h('span', 'Describe what each upload shows (sends one small still of each client file to your meaning engine)')),
      h('div.btn-row', h('button.btn.primary', { type: 'submit' }, 'Save settings'), els.setSaved = h('span.dim.small')));
    form.addEventListener('input', () => { form.dataset.touched = '1'; els.setSaved.textContent = 'Not saved'; });
    form.addEventListener('submit', saveSettings);
    els.settings = form;
    s.body.append(form, h('div.btn-row', h('button.btn.ghost', { type: 'button', onclick: logout }, 'Log this phone out')));
    return s.card;
  }

  // ------------------------------------------------------------ render parts
  function renderLive() {
    if (!els.live || !els.live.isConnected) return;
    els.live.textContent = S.live ? 'Live' : 'Reconnecting';
    els.live.className = 'up-live ' + (S.live ? 'good' : 'bad');
  }

  function renderStatus() {
    const st = S.status;
    if (!st || !els.clientUrl || !els.clientUrl.isConnected) return;
    root.querySelector('.up-event').textContent = st.event.name || 'Event';
    const ip = (st.addresses && st.addresses[0]) || location.hostname;
    els.clientUrl.textContent = `http://${ip}:${st.port}/`;
    els.code.textContent = st.event.code;
    els.ends.textContent = 'Works until ' + new Date(st.event.endsAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });

    clear(els.alerts);
    const note = (cls, text) => els.alerts.appendChild(h('div.notice' + cls, text));
    if (!st.setup || !st.setup.source) note('', 'No screen map loaded yet, so clients see one screen: the whole composition. Load your Advanced Output setup under Screens and layers.');
    if (!Object.keys(st.mapping || {}).length) note('.bad', 'No screen has a layer yet, so clients can upload but can\'t send. Pick a layer for each screen under Screens and layers.');
    if (st.freeGB < 20) note('.bad', `Only ${st.freeGB} GB free on the clips drive.`);
    if (st.ffmpeg && !st.ffmpeg.ok) note('.bad', 'FFmpeg isn\'t installed, so uploads can\'t be converted. See the setup guide.');

    const r = st.resolume;
    const f = st.ffmpeg || {};
    const p = (r && r.product) || {};
    clear(els.helper);
    els.helper.append(
      h('span', 'Resolume'), h('b', r && r.ok ? `${p.name || 'Resolume'} ${[p.major, p.minor, p.micro].filter((x) => x != null).join('.')} · ${r.comp.width}×${r.comp.height}, ${r.comp.layers.length} layers` : `Not reachable at ${st.resolumeHost}`),
      h('span', 'FFmpeg'), h('b', f.ok ? `${f.version} · ${f.dxv ? 'videos become DXV' : 'no DXV, videos become HAP'}` : (f.error || 'Missing')),
      h('span', 'Free space'), h('b', `${st.freeGB} GB`),
      h('span', 'Queue'), h('b', `${(st.queue && st.queue.converting) || 0} converting · ${(st.queue && st.queue.preparing) || 0} checking · ${(st.queue && st.queue.waiting) || 0} waiting for you`));

    renderScreenFiles();
    renderScreens();
    const form = els.settings;
    if (form && !form.dataset.touched) {
      form.elements.eventName.value = st.event.name;
      form.elements.maxUploadGB.value = st.maxUploadGB;
      form.elements.resolume.value = st.resolumeHost;
      form.elements.ffmpeg.value = f.ffmpeg || '';
      form.elements.ffprobe.value = f.ffprobe || '';
      form.elements.mediaDir.value = st.mediaDir || '';
      form.elements.yUp.checked = !!st.yUp;
      form.elements.holdMode.value = st.holdMode || 'big';
      form.elements.holdOverMB.value = st.holdOverMB || 500;
      const m = st.meaning || {};
      form.elements.meaningUrl.value = m.url || '';
      if (els.pairCode) els.pairCode.textContent = m.pairingCode || '';
      form.elements.meaningUploads.checked = !!m.uploads;
      form.elements.meaningCaptions.checked = !!m.captions;
    }
    if (els.meaningState && st.meaning) {
      const m = st.meaning;
      els.meaningState.textContent = m.mode === 'engine'
        ? `On: your meaning engine. ${m.docs} clips and uploads indexed.${m.usage && m.usage.neurons !== undefined ? ` Used today: ${m.usage.neurons} of ${m.usage.cap || 8000}.` : ''}${m.captions === false ? ' Your engine has no picture reader yet, so uploads get colour, movement and name labels only.' : ''}`
        : m.engine ? (m.paired === false ? 'Not paired yet. Copy the pairing code below and send it to Claude. Search uses the local index until then.' : (m.note || 'Your meaning engine isn\'t answering, so search uses the local index for now.'))
          : 'Off: search uses words and close spellings, made on the Resolume computer. Add your meaning engine to search by meaning.';
    }
  }
  bus.on('status', () => { if (S.visible) renderStatus(); });

  const LABEL = {
    uploading: 'Uploading', uploaded: 'Checking', checking: 'Checking', ready: 'Client hasn\'t sent it yet', queued: 'Waiting to convert',
    converting: 'Converting', loading: 'Loading into Resolume', done: 'In Resolume', failed: 'Failed', rejected: 'Rejected',
    waiting: 'Waiting for your Start',
  };
  const CLS = { waiting: 'hold', done: 'good', failed: 'bad', rejected: 'bad', ready: '', uploading: 'busy', uploaded: 'busy', checking: 'busy', queued: 'busy', converting: 'busy', loading: 'busy' };
  const screenName = (id) => { const s = S.status && S.status.setup.screens.find((x) => x.id === id); return s ? s.name : '—'; };
  const mb = (n) => n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : (n / 1048576).toFixed(1) + ' MB';

  function renderItems() {
    const box = els.items;
    if (!box || !box.isConnected) return;
    clear(box);
    if (els.startAll) els.startAll.hidden = waitingList().length < 2;
    let list = [...S.items.values()].sort((a, b) => b.createdAt - a.createdAt);
    if (S.found) {
      const order = [...S.found.keys()];
      list = order.map((id) => S.items.get(id)).filter(Boolean);
      if (!list.length) { box.appendChild(h('p.dim.center-note', `No upload matches "${S.query}".`)); return; }
    }
    if (!list.length) {
      box.appendChild(h('div.empty-state', IMM.imp('sleep', 76), h('p', 'No uploads yet'), h('p.dim', 'Clients\' files show up here as they send them. Share the link and code above.')));
      return;
    }
    for (const it of list) {
      let pct = '';
      if (it.status === 'uploading') pct = ` ${Math.floor((it.received / it.size) * 100) || 0}%`;
      if (it.status === 'converting') pct = ` ${Math.floor(it.progress * 100)}%`;
      const thumb = it.thumb || (it.previewType === 'image' ? it.preview : null);
      const meta = mb(it.size) + (it.media && it.media.width ? ` · ${it.media.width}×${it.media.height}` : '') + (it.media && it.media.alpha ? ' · transparent' : '');
      const where = it.slot
        ? `${it.slot.layerName} · ${it.slot.columnName} · ${it.fit}${it.output ? ' · ' + it.output.label : ''}`
        : it.screen ? `${screenName(it.screen)} · ${it.fit}` : '';
      const actions = h('div.up-actions');
      if (it.status === 'waiting') actions.append(h('button.btn.sm.primary', { type: 'button', onclick: () => start(it) }, 'Start'));
      if (it.status === 'failed') actions.append(h('button.btn.sm', { type: 'button', onclick: () => act(it, '/retry') }, 'Retry'));
      if (it.status === 'done' || (it.status === 'failed' && it.output)) actions.append(h('button.btn.sm', { type: 'button', onclick: () => act(it, '/reload') }, 'Load again'));
      if (['ready', 'done', 'failed'].includes(it.status) && it.kind) {
        const sel = h('select.select.sm', h('option', { value: '' }, 'Send to…'));
        for (const sc of S.status.setup.screens) if (S.status.mapping[sc.id]) sel.append(h('option', { value: sc.id }, sc.name));
        sel.addEventListener('change', () => { if (sel.value) act(it, '/send', { screen: sel.value, fit: it.fit || 'fit' }); });
        actions.append(sel);
      }
      actions.append(h('button.btn.sm.ghost', { type: 'button', 'aria-label': 'Remove from the list', onclick: () => removeItem(it) }, '✕'));
      const pill = h('span.pill.' + (CLS[it.status] || 'plain'), (LABEL[it.status] || it.status) + pct);
      // A ring fills while the file uploads or converts; a check once it's in Resolume.
      const p = it.status === 'uploading' ? (it.received / it.size) * 100 : it.status === 'converting' ? it.progress * 100 : null;
      const badge = p !== null ? h('span.up-ring', { style: { '--p': Math.max(2, Math.min(100, p)).toFixed(1) } })
        : it.status === 'done' ? h('span.up-check', { html: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' }) : null;
      const cls = 'div.up-item' + (it.status === 'waiting' ? '.waiting' : '') + (it.status === 'done' ? '.done' : '') + (it.status === 'failed' ? '.failed' : '') + (fresh.has(it.id) ? '.fresh' : '');
      fresh.delete(it.id);
      box.appendChild(h(cls,
        h('div.up-thumb-wrap', thumb ? h('img.up-thumb', { src: thumb, alt: '', loading: 'lazy' }) : h('div.up-thumb'), badge),
        h('div.up-main',
          h('div.up-name', it.name),
          h('div.up-meta', `${it.client} · ${meta}`),
          h('div.up-status', pill, where ? h('span.up-where', where) : null),
          it.caption ? h('div.up-caption', it.caption) : null,
          (it.labels || []).length ? h('div.cue-tags.up-tags', it.labels.slice(0, 10).map((t) => h('button.cue-tag', { type: 'button', title: 'Find uploads like this', onclick: () => { S.query = t; els.find.value = t; findUploads(); } }, t)), S.found && S.found.get(it.id) === 'meaning' ? h('span.cue-tag.how', 'close in meaning') : null) : null,
          it.error ? h('div.up-err', it.error) : null,
          (it.warnings || []).length ? h('div.up-warn', it.warnings.join(' ')) : null,
          actions)));
    }
  }

  function renderScreenFiles() {
    const sel = els.screenFile;
    const st = S.status;
    if (!sel || !st) return;
    const sig = (st.candidates || []).map((c) => c.path).join('|') + st.screenFile;
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      clear(sel);
      if (!(st.candidates || []).length) sel.append(h('option', { value: '' }, 'No setups found in Documents > Resolume Arena'));
      for (const c of st.candidates || []) sel.append(h('option', { value: c.path, selected: c.path === st.screenFile }, c.label));
    }
    const s = st.setup;
    els.setupInfo.textContent = s && s.source ? `Loaded "${s.name}"${s.arena ? ' from ' + s.arena : ''}: composition ${s.comp.w}×${s.comp.h}, ${s.screens.length} screens.` : '';
  }

  function renderScreens() {
    const st = S.status;
    const box = els.screens;
    if (!box || !st) return;
    clear(box);
    const layers = (st.resolume && st.resolume.ok && st.resolume.comp.layers) || [];
    for (const sc of st.setup.screens) {
      const m = S.mapping[sc.id] || {};
      const canvas = h('canvas.screen-map');
      const sel = h('select.select', h('option', { value: '' }, 'Not for clients'));
      const known = new Set();
      for (const l of layers) {
        known.add(l.id);
        const hint = sc.suggestedLayer === l.index ? '  (feeds this screen)' : '';
        sel.append(h('option', { value: String(l.id), selected: m.layerId === l.id || (!m.layerId && m.layerIndex === l.index) }, `${l.index}. ${l.name}${hint}`));
      }
      if (m.layerId && !known.has(m.layerId)) sel.append(h('option', { value: 'keep', selected: true }, `${m.layerIndex}. ${m.layerName || 'Layer'} (saved)`));
      if (!layers.length && !m.layerId) sel.append(h('option', { value: '', disabled: true }, 'Open Resolume to pick a layer'));
      sel.addEventListener('change', () => {
        S.mapDirty = true;
        els.mapSaved.textContent = 'Not saved';
        if (!sel.value) { delete S.mapping[sc.id]; return; }
        if (sel.value === 'keep') return;
        const l = layers.find((x) => String(x.id) === sel.value);
        S.mapping[sc.id] = { layerId: l.id, layerIndex: l.index, layerName: l.name, clients: true };
      });
      box.appendChild(h('div.screen-row', canvas,
        h('div.screen-info',
          h('div.screen-name', sc.name, sc.enabled === false ? h('span.dim', ' (off in Resolume)') : null),
          h('div.dim.small', `${sc.region.w}×${sc.region.h} at ${sc.region.x},${sc.region.y} · ${sc.slices.filter((x) => !x.mask).length} slices`),
          sc.exact === false ? h('div.dim.small', 'Warped or masked slices: the client preview is close, not exact.') : null,
          sel)));
      Promise.resolve(previewReady).then(() => requestAnimationFrame(() => { if (window.DropPreview) window.DropPreview.drawMap(canvas, st.setup, sc, 180); }));
    }
  }

  // ------------------------------------------------------------ actions
  async function copyText(text, msg) {
    try { await navigator.clipboard.writeText(text); toast(msg, 'ok', 1400); }
    catch { toast(text, 'info', 4000); }
  }
  async function makeNewCode() {
    const ok = await confirmDialog('Make a new event code?', 'Clients who already joined have to enter the new one.', 'New code');
    if (!ok) return;
    try { S.status = await api('/settings', { method: 'PUT', json: { event: { newCode: true } } }); bus.emit('status'); toast('New code: ' + S.status.event.code, 'ok'); }
    catch (e) { toast(e.message, 'error'); }
  }
  async function loadScreenFile() {
    const p = els.screenFile.value;
    if (!p) return;
    try { S.status = await api('/screens/load', { method: 'POST', json: { path: p } }); S.mapDirty = false; S.mapping = JSON.parse(JSON.stringify(S.status.mapping)); bus.emit('status'); toast('Screen map loaded', 'ok'); }
    catch (e) { toast(e.message, 'error', 3500); }
  }
  async function uploadScreenFile(e) {
    const f = e.target.files[0];
    if (!f) return;
    try {
      S.status = await api('/screens/upload?name=' + encodeURIComponent(f.name.replace(/\.xml$/i, '')), { method: 'POST', text: await f.text() });
      S.mapDirty = false; S.mapping = JSON.parse(JSON.stringify(S.status.mapping)); bus.emit('status'); toast('Screen map loaded', 'ok');
    } catch (err) { toast(err.message, 'error', 3500); }
    e.target.value = '';
  }
  async function saveMapping() {
    try {
      S.status = await api('/mapping', { method: 'PUT', json: { mapping: S.mapping } });
      S.mapDirty = false;
      els.mapSaved.textContent = 'Saved';
      bus.emit('status');
      toast('Screens saved', 'ok', 1400);
    } catch (e) { toast(e.message, 'error', 3500); }
  }
  async function saveSettings(e) {
    e.preventDefault();
    const f = e.target;
    const json = {
      event: { name: f.elements.eventName.value, hours: f.elements.hours.value ? Number(f.elements.hours.value) : undefined },
      maxUploadGB: Number(f.elements.maxUploadGB.value), resolume: f.elements.resolume.value.trim(), ffmpeg: f.elements.ffmpeg.value, ffprobe: f.elements.ffprobe.value,
      mediaDir: f.elements.mediaDir.value, yUp: f.elements.yUp.checked,
      holdMode: f.elements.holdMode.value, holdOverMB: Number(f.elements.holdOverMB.value) || undefined,
      meaning: { url: f.elements.meaningUrl.value.trim(), uploads: f.elements.meaningUploads.checked, captions: f.elements.meaningCaptions.checked },
    };
    try {
      S.status = await api('/settings', { method: 'PUT', json });
      delete f.dataset.touched; f.elements.hours.value = '';
      els.setSaved.textContent = 'Saved';
      bus.emit('status');
    } catch (err) { toast(err.message, 'error', 3500); }
  }
  async function act(it, path, json, method = 'POST') {
    try { await api(`/items/${it.id}${path}`, { method, json: json || (method === 'POST' ? {} : undefined) }); haptic(8); }
    catch (e) { toast(e.message, 'error', 3500); }
  }
  async function removeItem(it) {
    const ok = await confirmDialog('Remove from the list?', 'Clips already in Resolume stay there, and the converted file stays on disk.', 'Remove');
    if (ok) act(it, '', null, 'DELETE');
  }

  IMM.uploads = {
    viaHelper,
    show() { S.visible = true; render(); if (S.mode === 'ready') refresh().catch(() => {}); },
    hide() { S.visible = false; },
    get mode() { return S.mode; },
    /** Labels of the upload that became this clip (clips are named "client · file"). */
    labelsForClip(name) {
      if (!name || !S.items.size) return null;
      for (const it of S.items.values()) if (it.clipName === name && it.labels) return { labels: it.labels, caption: it.caption, item: it };
      return null;
    },
    items: () => [...S.items.values()],
  };

  checkSession();
})();
