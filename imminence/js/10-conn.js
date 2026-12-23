/* Imminence · connection to Resolume (WebSocket + REST) and the live parameter store. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { Emitter } = IMM;

  // ------------------------------------------------------------------ host
  // Served from Resolume's own webserver, so the page's host *is* Resolume.
  // ?host=192.168.1.20:8080 overrides it (handy for testing from elsewhere).
  const qs = new URLSearchParams(location.search);
  const hostOverride = qs.get('host') || IMM.store.get('hostOverride', '');
  const HOST = hostOverride || location.host || '127.0.0.1:8080';
  const API = (hostOverride ? `${location.protocol === 'https:' ? 'https' : 'http'}://${HOST}` : '') + '/api/v1';
  const WS_URL = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${HOST}/api/v1`;

  // ------------------------------------------------------------------ REST
  async function rest(method, path, body, opts = {}) {
    const init = { method, headers: {} };
    if (body !== undefined) {
      if (typeof body === 'string') { init.headers['Content-Type'] = 'text/plain'; init.body = body; }
      else { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    }
    let res;
    try {
      res = await fetch(API + path, init);
    } catch (e) {
      const err = new Error('Resolume not reachable');
      err.status = 0;
      throw err;
    }
    if (!res.ok) {
      let text = '';
      try { text = await res.text(); } catch { /* ignore */ }
      const err = new Error(`${method} ${path} → ${res.status}${text ? ': ' + text.slice(0, 120) : ''}`);
      err.status = res.status;
      err.body = text;
      if (!opts.quiet) console.warn('[IMM]', err.message);
      throw err;
    }
    const type = res.headers.get('content-type') || '';
    if (res.status === 204) return null;
    if (type.includes('json')) return res.json();
    return res.text();
  }
  const api = {
    base: API,
    host: HOST,
    get: (p, o) => rest('GET', p, undefined, o),
    put: (p, b, o) => rest('PUT', p, b, o),
    post: (p, b, o) => rest('POST', p, b, o),
    del: (p, o) => rest('DELETE', p, undefined, o),
    url: (p) => API + p,
  };

  // ------------------------------------------------------------------ WebSocket
  class Connection extends Emitter {
    constructor() {
      super();
      this.ws = null;
      this.state = 'connecting'; // connecting | open | closed
      this.retry = 0;
      this.timer = null;
      this.lastMessage = 0;
      this.msgSeq = 0;
      this.pending = new Map(); // msg id -> resolve, for post/remove replies
    }
    open() {
      clearTimeout(this.timer);
      if (this.ws) { try { this.ws.onclose = null; this.ws.close(); } catch { /* ignore */ } }
      this.setState('connecting');
      let ws;
      try { ws = new WebSocket(WS_URL); } catch (e) { this.scheduleReconnect(); return; }
      this.ws = ws;
      ws.onopen = () => { this.retry = 0; this.setState('open'); };
      ws.onmessage = (ev) => {
        this.lastMessage = Date.now();
        let msg;
        try { msg = JSON.parse(ev.data); } catch { console.warn('[IMM] bad message', ev.data); return; }
        this.route(msg);
      };
      ws.onerror = () => { /* onclose follows */ };
      ws.onclose = () => { this.ws = null; this.setState('closed'); this.scheduleReconnect(); };
    }
    scheduleReconnect() {
      clearTimeout(this.timer);
      // Fast reconnects: a show can't wait. 0.5s, 1s, 2s, then every 3s.
      const delay = Math.min(3000, 500 * Math.pow(2, this.retry++));
      this.timer = setTimeout(() => this.open(), delay);
    }
    reconnectNow() { this.retry = 0; this.open(); }
    setState(s) { if (this.state !== s) { this.state = s; this.emit('state', s); } }
    send(msg) {
      if (!this.ws || this.ws.readyState !== 1) return false;
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    route(msg) {
      if (msg && typeof msg.type === 'string') {
        if (msg.type.startsWith('parameter_')) { this.emit('param', msg); return; }
        this.emit(msg.type, msg.value, msg);
        return;
      }
      if (msg && Array.isArray(msg.layers) && Array.isArray(msg.columns)) { this.emit('composition', msg); return; }
      if (msg && 'id' in msg && 'error' in msg && this.pending.has(msg.id)) {
        const r = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        r(msg.error);
        return;
      }
      if (msg && msg.error) console.warn('[IMM] server error', msg);
    }
    /** WebSocket "post"/"remove" actions. Resolves with error (null on success). */
    action(action, path, body) {
      const id = 'imm' + (++this.msgSeq);
      const msg = { action, id, path };
      if (body !== undefined) msg.body = body;
      return new Promise((resolve) => {
        if (!this.send(msg)) { resolve('not connected'); return; }
        this.pending.set(id, resolve);
        setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); resolve(null); } }, 4000);
      });
    }
  }
  const conn = new Connection();

  // ------------------------------------------------------------------ parameter store
  /**
   * Holds the latest known state of every parameter, keyed by Resolume's unique id.
   * Views "watch" a parameter: the store subscribes over the WebSocket on first
   * watcher and unsubscribes (lazily) after the last watcher leaves.
   */
  class ParamStore {
    constructor() {
      this.params = new Map();
      this.watchers = new Map(); // id -> Set<fn>
      this.subscribed = new Set();
      this.unsubTimers = new Map();
      this.localUntil = new Map(); // id -> timestamp; ignore echoes while the user is dragging
      this.deferred = new Map();   // id -> latest remote update held back during a drag
      this.sendTimers = new Map();
      this.lastSent = new Map();
      this.pendingValue = new Map();
    }
    get(id) { return this.params.get(id); }

    /** Merge a parameter (from a composition or an update) and notify watchers. */
    ingest(p, fromServerUpdate) {
      if (!p || typeof p.id !== 'number') return;
      const until = this.localUntil.get(p.id);
      if (until && Date.now() < until && fromServerUpdate) {
        this.deferred.set(p.id, p);
        return;
      }
      let cur = this.params.get(p.id);
      if (!cur) { cur = {}; this.params.set(p.id, cur); }
      let changed = false;
      for (const k in p) {
        if (k === 'type' || k === 'path') continue;
        const v = p[k];
        if (typeof v === 'object' && v !== null) {
          if (JSON.stringify(cur[k]) !== JSON.stringify(v)) { cur[k] = v; changed = true; }
        } else if (cur[k] !== v) { cur[k] = v; changed = true; }
      }
      if (changed) this.notify(p.id);
    }
    notify(id) {
      const set = this.watchers.get(id);
      if (!set) return;
      const p = this.params.get(id);
      for (const fn of [...set]) { try { fn(p); } catch (e) { console.error('[IMM] watcher', e); } }
    }

    /** Watch a parameter object (needs .id). Calls fn now and on every change. */
    watch(param, fn, opts = {}) {
      if (!param || typeof param.id !== 'number') return () => {};
      const id = param.id;
      if (!this.params.has(id)) this.ingest(param);
      let set = this.watchers.get(id);
      if (!set) { set = new Set(); this.watchers.set(id, set); }
      set.add(fn);
      const pend = this.unsubTimers.get(id);
      if (pend) { clearTimeout(pend); this.unsubTimers.delete(id); }
      if (!this.subscribed.has(id) && opts.subscribe !== false) {
        this.subscribed.add(id);
        conn.send({ action: 'subscribe', parameter: '/parameter/by-id/' + id });
      }
      if (opts.immediate !== false) fn(this.params.get(id));
      return () => {
        set.delete(fn);
        if (set.size === 0) {
          this.watchers.delete(id);
          // Delay so a re-render that re-watches the same id doesn't churn subscriptions.
          this.unsubTimers.set(id, setTimeout(() => {
            this.unsubTimers.delete(id);
            if (this.watchers.has(id)) return;
            if (this.subscribed.delete(id)) conn.send({ action: 'unsubscribe', parameter: '/parameter/by-id/' + id });
          }, 1500));
        }
      };
    }

    /** After a reconnect, Resolume has forgotten our subscriptions. */
    resubscribeAll() {
      this.subscribed.clear();
      for (const id of this.watchers.keys()) {
        this.subscribed.add(id);
        conn.send({ action: 'subscribe', parameter: '/parameter/by-id/' + id });
      }
    }

    /** Set a parameter value. Optimistic, throttled for continuous controls. */
    set(id, value, opts = {}) {
      const cur = this.params.get(id);
      if (cur) {
        if (cur.valuetype === 'ParamChoice' || cur.valuetype === 'ParamState') {
          if (typeof value === 'number' && cur.options) { cur.index = value; cur.value = cur.options[value]; }
        } else if (cur.valuetype !== 'ParamEvent') cur.value = value;
        this.notify(id);
      }
      const hold = opts.hold || 0;
      if (hold) this.holdLocal(id, hold);
      const throttle = opts.throttle || 0;
      if (!throttle) { this.sendSet(id, value); return; }
      this.pendingValue.set(id, value);
      const last = this.lastSent.get(id) || 0;
      const wait = throttle - (performance.now() - last);
      if (wait <= 0 && !this.sendTimers.has(id)) { this.flush(id); return; }
      if (!this.sendTimers.has(id)) this.sendTimers.set(id, setTimeout(() => this.flush(id), Math.max(0, wait)));
    }
    flush(id) {
      clearTimeout(this.sendTimers.get(id));
      this.sendTimers.delete(id);
      if (!this.pendingValue.has(id)) return;
      const v = this.pendingValue.get(id);
      this.pendingValue.delete(id);
      this.lastSent.set(id, performance.now());
      this.sendSet(id, v);
    }
    sendSet(id, value) {
      if (!conn.send({ action: 'set', parameter: '/parameter/by-id/' + id, value })) IMM.toast('Not connected to Resolume', 'error', 1500);
    }
    /** Ignore server echoes for this id until `ms` from now, then apply the latest. */
    holdLocal(id, ms) {
      this.localUntil.set(id, Date.now() + ms);
      clearTimeout(this['_hold' + id]);
      this['_hold' + id] = setTimeout(() => {
        this.localUntil.delete(id);
        const d = this.deferred.get(id);
        if (d) { this.deferred.delete(id); this.ingest(d, true); }
      }, ms + 20);
    }
    /** Event parameters (tap, resync, crossfader sides…) are pressed then released. */
    fireEvent(id) {
      conn.send({ action: 'set', parameter: '/parameter/by-id/' + id, value: true });
      setTimeout(() => conn.send({ action: 'set', parameter: '/parameter/by-id/' + id, value: false }), 60);
    }
    eventDown(id) { conn.send({ action: 'set', parameter: '/parameter/by-id/' + id, value: true }); }
    eventUp(id) { conn.send({ action: 'set', parameter: '/parameter/by-id/' + id, value: false }); }
    reset(id) { conn.send({ action: 'reset', parameter: '/parameter/by-id/' + id }); }
  }
  const params = new ParamStore();

  conn.on('param', (msg) => params.ingest(msg, true));
  conn.on('state', (s) => { if (s === 'open') { params.resubscribeAll(); if (IMM.tonight) IMM.tonight.live(); } });

  /** Path triggers, e.g. trigger('/composition/clips/by-id/123/connect', true). */
  function trigger(path, value) {
    const msg = { action: 'trigger', parameter: path };
    if (value !== undefined) msg.value = value;
    if (!conn.send(msg)) { IMM.toast('Not connected to Resolume', 'error', 1500); return false; }
    if (value !== false && IMM.tonight) {
      // Counted after the command has gone out: the reward never delays the fire.
      const m = path.match(/\/(clips|columns)\/by-id\/(\d+)\/connect$/);
      if (m) {
        let name = '';
        try {
          const md = IMM.model;
          if (m[1] === 'clips' && md && md.clips) { const c = md.clips.get(Number(m[2])) || md.clips.get(m[2]); if (c) name = md.clipName(c); }
        } catch { /* name is only for the recap */ }
        IMM.tonight.bump('fired', 1, { name, column: m[1] === 'columns' });
      }
    }
    return true;
  }

  Object.assign(IMM, { api, conn, params, trigger, WS_URL, HOST });
})();
