/* Demo stand-ins: lets the real app pages run with no Resolume and no helper.
 *
 * Loaded first on every demo page (built by dev/build-demo.mjs). It replaces
 * WebSocket, fetch, EventSource and image addresses with a mock Resolume
 * (dev/mock-core.mjs, the same one the tests use) and a pretend Drop helper
 * with sample uploads. Nothing here ships in the real app.
 *
 * Page options in the address: ?tab=mix  ?login=1  ?client=join|app  ?empty=1 */
(function () {
  'use strict';
  const q = new URLSearchParams(location.search);
  const FIX = window.DEMO_FIXTURE;
  const mock = window.createMock({ log: () => {} });
  // Start mid-show: a couple of clips already playing.
  if (!q.get('cold')) {
    const filled = (l) => l.clips.filter((c) => c.connected && c.connected.index > 0);
    const [l1, , l3] = mock.comp.layers;
    for (const c of [l1 && filled(l1)[1], l3 && filled(l3)[0]]) {
      if (c) { mock.rest('POST', `/composition/clips/by-id/${c.id}/connect`, 'true'); mock.rest('POST', `/composition/clips/by-id/${c.id}/connect`, 'false'); }
    }
    // The last column holds clients' uploads, as the helper would set it up.
    const last = mock.comp.columns[mock.comp.columns.length - 1];
    if (last && last.name) mock.rest('PUT', `/parameter/by-id/${last.name.id}`, JSON.stringify({ value: 'UPLOADS' }), 'application/json');
  }

  // ------------------------------------------------------------ storage that works inside a sandboxed frame
  const mem = new Map();
  const memStore = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), clear: () => mem.clear(), key: (i) => [...mem.keys()][i] || null, get length() { return mem.size; } };
  for (const name of ['localStorage', 'sessionStorage']) {
    let ok = false;
    try { ok = !!window[name]; } catch { ok = false; }
    // Every frame of the demo gets its own fresh state, so frames don't fight.
    try { Object.defineProperty(window, name, { value: name === 'localStorage' ? memStore : { ...memStore }, configurable: true }); } catch { /* keep the real one */ }
    void ok;
  }
  if (q.get('tab')) localStorage.setItem('imm.tab', JSON.stringify(q.get('tab')));
  // The game layer's sample history: a Headliner on a 7-week run, mid-show.
  // ?game=career opens the rank sheet, ?game=recap the show recap, ?game=rankup a rank-up moment.
  {
    const DAY = 864e5, t = Date.now();
    const wk = (n) => { const d = new Date(t - n * 7 * DAY); const day = (d.getDay() + 6) % 7; d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - day); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
    const badges = { first_light: t - 40 * DAY, fifty: t - 30 * DAY, client_hero: t - 20 * DAY, on_the_one: t - 9 * DAY, safe_hands: t - 6 * DAY, your_call: t - 2 * 3600e3 };
    localStorage.setItem('imm.career', JSON.stringify({ xp: 1980, shows: 23, badges, weeks: [wk(6), wk(5), wk(4), wk(3), wk(2), wk(1), wk(0)], best: { fired: 141, combo: 7, mins: 290 },
      last: { at: t - 3 * DAY, mins: 262, fired: 118, delivered: 4, cues: 9, started: 1, bestCombo: 6, xp: 312, top: { name: 'Gold dust tunnel', n: 14 }, badges: ['on_the_one'], rank: 'Headliner', totalXp: 1668 } }));
    localStorage.setItem('imm.tonight', JSON.stringify({ fired: 64, delivered: 2, cues: 5, started: 1, since: t - 128 * 60e3, last: t - 20e3, xp: 196, combo: 3, bestCombo: 5, clips: { 'Gold dust tunnel': 9, 'Lagos skyline': 7, 'Confetti burst': 5 }, badges: ['your_call'], halfHours: 4, lastFireXp: 0, counted: true }));
    const g = q.get('game');
    if (g) addEventListener('load', () => setTimeout(() => {
      const G = window.IMM && window.IMM.game; if (!G) return;
      if (g === 'career') G.openCareer();
      if (g === 'recap') { const c = G.career(); G.openRecap(Object.assign({}, c.last, { badges: ['on_the_one', 'your_call'] })); }
      if (g === 'rankup') { localStorage.setItem('imm.career', JSON.stringify(Object.assign(G.career(), { xp: 2492 }))); window.IMM.app.show('more'); setTimeout(() => window.IMM.tonight.bump('saved'), 50); }
    }, 700));
  }
  sessionStorage.setItem('drop.pin', '424242');
  if (q.get('client') === 'app') { localStorage.setItem('drop.token', 'demo'); localStorage.setItem('drop.name', 'Acme Events'); }
  window.IMM_VIA_HELPER = true;

  // ------------------------------------------------------------ pictures (thumbnails, previews)
  const picCache = new Map();
  function picture(hue, seed, w = 160, hgt = 90) {
    const key = `${hue}:${seed}:${w}`;
    if (picCache.has(key)) return picCache.get(key);
    const c = document.createElement('canvas');
    c.width = w; c.height = hgt;
    const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, w, hgt);
    bg.addColorStop(0, `hsl(${hue},55%,${seed === 99 ? 6 : 14}%)`);
    bg.addColorStop(1, `hsl(${(hue + 60) % 360},60%,${seed === 99 ? 4 : 8}%)`);
    g.fillStyle = bg; g.fillRect(0, 0, w, hgt);
    if (seed !== 99) {
      for (let i = 0; i < 7; i++) {
        g.strokeStyle = `hsla(${(hue + i * 14) % 360},80%,${45 + i * 4}%,${0.75 - i * 0.08})`;
        g.lineWidth = 2;
        g.beginPath();
        g.ellipse(w / 2, hgt / 2, 6 + i * 11 + (seed % 7), 4 + i * 6, 0, 0, Math.PI * 2);
        g.stroke();
      }
    }
    const url = c.toDataURL('image/png');
    picCache.set(key, url);
    return url;
  }
  const hueOf = (s) => { let x = 0; for (const ch of String(s)) x = (x * 31 + ch.charCodeAt(0)) % 360; return x; };
  function rewrite(src) {
    if (typeof src !== 'string') return src;
    const m = src.match(/\/api\/v1(\/[^?#]*)/);
    if (m) {
      const r = mock.rest('GET', m[1]);
      if (r.image) return picture(r.image.hue, Math.round(r.image.seed));
      return src;
    }
    const f = src.match(/\/files-(thumb|preview)\/([\w-]+)/);
    if (f) { const it = FIX.items.find((x) => x.id === f[2]); return picture(it ? it.hue : hueOf(f[2]), 1, 320, 180); }
    return src;
  }
  const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', { configurable: true, get() { return desc.get.call(this); }, set(v) { desc.set.call(this, rewrite(v)); } });
  const setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (k, v) { if (k === 'src' && this instanceof HTMLImageElement) v = rewrite(v); return setAttr.call(this, k, v); };

  // ------------------------------------------------------------ Resolume WebSocket
  class DemoSocket {
    constructor(url) {
      this.url = url; this.readyState = 0;
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      setTimeout(() => {
        this.readyState = 1;
        if (this.onopen) this.onopen({});
        this.client = mock.connect((text) => setTimeout(() => { if (this.readyState === 1 && this.onmessage) this.onmessage({ data: text }); }, 0), () => this.close());
      }, 30);
    }
    send(text) { if (this.client) this.client.message(text); }
    close() { if (this.readyState === 3) return; this.readyState = 3; if (this.client) this.client.close(); if (this.onclose) this.onclose({}); }
  }
  DemoSocket.OPEN = 1;
  window.WebSocket = DemoSocket;

  // ------------------------------------------------------------ the pretend helper
  const H = { status: JSON.parse(JSON.stringify(FIX.status)), items: q.get('empty') ? [] : JSON.parse(JSON.stringify(FIX.items)) };
  const reply = (status, body, type = 'application/json') => new Response(type === 'application/json' ? JSON.stringify(body) : body, { status, headers: { 'Content-Type': type } });
  const realFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = async function (input, init = {}) {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init.method || 'GET').toUpperCase();
    const raw = typeof init.body === 'string' ? init.body : '';
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    await new Promise((r) => setTimeout(r, 12));

    let m;
    if ((m = path.match(/\/api\/v1(\/.*)?$/))) {
      const r = mock.rest(method, m[1] || '/', raw, (init.headers && init.headers['Content-Type']) || '');
      if (r.json !== undefined) return reply(r.status, r.json);
      if (r.text !== undefined) return reply(r.status, r.text, 'text/plain');
      return new Response(null, { status: r.status === 200 ? 204 : r.status });
    }
    if (/\/vj\/session$/.test(path)) return reply(200, { helper: true, operator: !q.get('login'), event: H.status.event.name });
    if (/\/vj\/login$/.test(path)) return (body && body.pin) === '424242' ? reply(200, { ok: true }) : reply(403, { error: 'Wrong PIN. It\'s shown in the window on the Resolume computer. (Demo PIN: 424242)' });
    if (/\/vj\/logout$/.test(path)) return reply(200, { ok: true });
    if ((m = path.match(/\/admin\/api(\/.*)$/))) {
      const r = m[1];
      if (r === '/status') return reply(200, H.status);
      if (r === '/items') return reply(200, H.items);
      if (r === '/settings' && method === 'PUT') {
        if (body && body.event && body.event.newCode) H.status.event.code = Math.random().toString(36).slice(2, 8).toUpperCase();
        if (body && body.event && body.event.name) H.status.event.name = body.event.name;
        return reply(200, H.status);
      }
      if (r === '/mapping' && method === 'PUT') { H.status.mapping = body.mapping; return reply(200, H.status); }
      if (r.startsWith('/screens')) return reply(200, H.status);
      if (r === '/items/start-all') {
        const w = H.items.filter((x) => x.status === 'waiting');
        for (const it of w) { it.status = 'queued'; for (const src of sources) src.fire('item', it); }
        return reply(200, { started: w.length });
      }
      const im = r.match(/^\/items\/([\w-]+)(\/\w+)?$/);
      if (im && im[2] === '/start') {
        const it = H.items.find((x) => x.id === im[1]);
        if (it) { it.status = 'converting'; it.progress = 0.05; for (const src of sources) src.fire('item', it); }
        return reply(200, it || {});
      }
      if (im) {
        if (method === 'DELETE') { H.items = H.items.filter((x) => x.id !== im[1]); emitAdmin('removed', { id: im[1] }); }
        return reply(200, { ok: true });
      }
      return reply(404, { error: 'Not in the demo' });
    }
    if (/\/api\/join$/.test(path)) return reply(200, { token: 'demo', name: (body && body.name) || 'Client', event: H.status.event.name });
    if (/\/api\/me$/.test(path)) return reply(200, { name: 'Acme Events', event: H.status.event.name, maxUploadGB: 20 });
    if (/\/api\/screens$/.test(path)) return reply(200, FIX.clientScreens);
    if (/\/api\/items$/.test(path)) return reply(200, H.items.filter((x) => x.client === 'Acme Events'));
    if (realFetch) return realFetch(input, init);
    return reply(404, {});
  };

  // ------------------------------------------------------------ live updates (Server-Sent Events)
  const sources = new Set();
  function emitAdmin(type, data) { for (const s of sources) if (s.admin) s.fire(type, data); }
  class DemoEventSource {
    constructor(url) {
      this.url = url; this.admin = /admin/.test(url); this.l = new Map();
      this.onopen = this.onerror = null;
      sources.add(this);
      setTimeout(() => {
        if (this.onopen) this.onopen({});
        const list = this.admin ? H.items : H.items.filter((x) => x.client === 'Acme Events');
        this.fire('snapshot', list);
      }, 40);
    }
    addEventListener(t, fn) { if (!this.l.has(t)) this.l.set(t, []); this.l.get(t).push(fn); }
    fire(t, data) { for (const fn of this.l.get(t) || []) fn({ data: JSON.stringify(data) }); }
    close() { sources.delete(this); }
  }
  window.EventSource = DemoEventSource;

  // Pretend a client's upload moves along, so the live states show.
  if (!q.get('empty') && !q.get('still')) {
    setInterval(() => {
      const it = H.items.find((x) => x.status === 'uploading');
      if (!it) return;
      it.received = Math.min(it.size, it.received + it.size * 0.04);
      if (it.received >= it.size) it.received = it.size * 0.2;
      for (const s of sources) s.fire('item', it);
    }, 900);
  }
  window.alert = () => {}; window.confirm = () => true;
})();
