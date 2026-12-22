// Meaning search for clips and uploads.
//
// Two modes, same answers:
//   engine  his own "meaning" Worker on Cloudflare (free plan; contract in
//           meaning-engine/CONTRACT.md): /upsert, /query, /delete, /usage,
//           namespace "resolume". Real meaning: "stage drawings" finds
//           "EKO riser plan".
//   local   no internet or no engine set up: a small word-and-spelling index
//           kept on this computer. Finds close spellings and shared words,
//           not meaning, and costs nothing.
//
// If the engine is capped for the day (429), slow or offline, every call
// falls back to local for that moment, so the show never waits on it.

import fs from 'node:fs';
import path from 'node:path';

const NS = 'resolume';
const TIMEOUT = 2500;
// From the engine's live test: right answers scored 0.75-0.88, unrelated 0.60-0.73.
const MIN_SCORE = 0.72;

// ------------------------------------------------------------------ local index
function grams(text) {
  const words = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const out = new Map();
  const add = (g, w) => out.set(g, (out.get(g) || 0) + w);
  for (const w of words) {
    add('w:' + w, 2);
    const p = `^${w}$`;
    for (let i = 0; i + 3 <= p.length; i++) add('g:' + p.slice(i, i + 3), 1);
  }
  return out;
}
function norm(v) { let s = 0; for (const x of v.values()) s += x * x; return Math.sqrt(s) || 1; }
function cosine(a, b) {
  let dot = 0;
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  for (const [k, x] of small) { const y = big.get(k); if (y) dot += x * y; }
  return dot / (norm(a) * norm(b));
}

export function createMeaning({ dataDir, getConfig, log = () => {}, fetchImpl = globalThis.fetch }) {
  const file = path.join(dataDir, 'meaning-index.json');
  let saved = { docs: {}, sent: {} }; // docs: id -> { text, meta }, sent: id -> true when the engine has it
  try { saved = Object.assign(saved, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* new */ }
  const vecs = new Map();
  for (const [id, d] of Object.entries(saved.docs)) vecs.set(id, grams(d.text));
  let saveTimer = null;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(saved)); fs.renameSync(tmp, file); } catch (e) { log('meaning index not saved:', e.message); }
    }, 500);
  };
  const state = { lastError: '', cappedUntil: 0, captions: null /* null unknown, false not offered */, usage: null };

  const cfg = () => (getConfig() || {});
  const engineOn = () => { const c = cfg(); return !!(c.url && c.key); };
  const available = () => engineOn() && Date.now() > state.cappedUntil;

  async function call(route, body, { timeout = TIMEOUT } = {}) {
    const c = cfg();
    const url = String(c.url).replace(/\/+$/, '') + route;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    let res;
    try {
      res = await fetchImpl(url, { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.key }, body: JSON.stringify(body || {}) });
    } catch (e) {
      state.lastError = e.name === 'AbortError' ? 'The meaning engine was too slow, so I used the local search.' : 'Can\'t reach the meaning engine (no internet?), so I used the local search.';
      throw Object.assign(new Error(state.lastError), { soft: true });
    } finally { clearTimeout(t); }
    const j = await res.json().catch(() => ({}));
    if (res.status === 429) {
      // Free allowance used up: stop asking until the engine says it resets (else the next UTC day).
      const now = new Date();
      const resets = Date.parse(j.resetsAt || '');
      state.cappedUntil = Number.isFinite(resets) && resets > Date.now() ? resets : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
      state.lastError = j.error === 'monthly_query_cap' ? 'This month\'s free search allowance is used up, so search is using the local index.' : 'Today\'s free AI allowance is used up, so search is using the local index until it resets.';
      throw Object.assign(new Error(state.lastError), { soft: true, status: 429 });
    }
    if (res.status === 401) {
      // Not paired yet (or the key was changed): try again in a minute, not on every search.
      state.cappedUntil = Date.now() + 60e3;
      state.unpaired = true;
      state.lastError = 'Not paired yet: send the pairing code in Upload settings to Claude. Search uses the local index until then.';
      throw Object.assign(new Error(state.lastError), { soft: true, status: 401 });
    }
    if (res.status === 403) { state.lastError = 'The meaning engine refused this namespace for this key.'; throw Object.assign(new Error(state.lastError), { soft: true, status: 403 }); }
    if (res.status === 507) { state.lastError = 'The meaning engine is full, so new clips are kept in the local index only.'; throw Object.assign(new Error(state.lastError), { soft: true, status: 507 }); }
    if (!res.ok) { state.lastError = j.error || `Meaning engine error ${res.status}`; throw Object.assign(new Error(state.lastError), { soft: true, status: res.status }); }
    state.lastError = '';
    state.unpaired = false;
    return j;
  }

  function localQuery(text, topK) {
    const q = grams(text);
    const out = [];
    for (const [id, v] of vecs) {
      const score = cosine(q, v);
      if (score >= 0.28) out.push({ id, score: Math.round(score * 1000) / 1000, meta: saved.docs[id].meta || {} });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, topK);
  }

  return {
    get mode() { return engineOn() ? (available() ? 'engine' : 'local') : 'local'; },
    status() {
      return {
        mode: this.mode,
        engine: engineOn(),
        url: cfg().url || '',
        docs: vecs.size,
        sent: Object.keys(saved.sent).length,
        capped: Date.now() < state.cappedUntil && !state.unpaired,
        paired: engineOn() ? (state.unpaired ? false : state.pairedSeen ? true : null) : null,
        note: state.lastError,
        captions: state.captions,
        usage: state.usage,
      };
    },

    /** Add or change texts. items: [{ id, text, meta }]. Only new or changed ones go to the engine. */
    async upsert(items, { localOnly = false } = {}) {
      const fresh = [];
      for (const it of items) {
        if (!it || !it.id || !it.text) continue;
        const text = String(it.text).slice(0, 600);
        const prev = saved.docs[it.id];
        if (!prev || prev.text !== text || !!prev.localOnly !== localOnly) {
          if (prev && prev.text === text && saved.sent[it.id] && localOnly) this.remove([it.id]).catch(() => {}); // taken back from the engine
          saved.docs[it.id] = { text, meta: it.meta || {}, ...(localOnly ? { localOnly: true } : {}) };
          vecs.set(it.id, grams(text));
          delete saved.sent[it.id];
        }
        if (!saved.sent[it.id] && !localOnly) fresh.push({ id: it.id, text, meta: Object.assign({ title: text.split('. ')[0].slice(0, 120) }, it.meta || {}) });
      }
      save();
      if (!fresh.length || !available()) return { sent: 0, waiting: fresh.length };
      let sent = 0;
      for (let i = 0; i < fresh.length; i += 50) {
        const batch = fresh.slice(i, i + 50);
        try { await call('/upsert', { ns: NS, items: batch }, { timeout: 15000 }); state.pairedSeen = true; for (const b of batch) saved.sent[b.id] = true; sent += batch.length; }
        catch (e) { log('meaning upsert:', e.message); break; }
      }
      save();
      return { sent, waiting: fresh.length - sent };
    },

    async remove(ids) {
      const list = ids.filter((id) => saved.docs[id]);
      for (const id of list) { delete saved.docs[id]; vecs.delete(id); }
      const engineIds = ids.filter((id) => saved.sent[id]);
      for (const id of engineIds) delete saved.sent[id];
      save();
      if (engineIds.length && available()) { try { await call('/delete', { ns: NS, ids: engineIds }); } catch { /* the engine keeps a stale entry; harmless */ } }
    },

    /** Best matches for a description. Never throws: falls back to the local index. */
    async query(text, topK = 8, { prefix } = {}) {
      const keep = (list) => (prefix ? list.filter((m) => String(m.id).startsWith(prefix)) : list);
      if (available()) {
        try {
          const j = await call('/query', { ns: NS, text: String(text).slice(0, 300), topK: Math.min(20, topK * (prefix ? 2 : 1)), minScore: MIN_SCORE });
          state.pairedSeen = true;
          const matches = keep((j.matches || []).filter((m) => m && m.id && saved.docs[m.id]).map((m) => ({ id: m.id, score: m.score, meta: m.meta || saved.docs[m.id].meta || {} })));
          return { mode: 'engine', matches: matches.slice(0, topK) };
        } catch (e) { /* fall through */ }
      }
      return { mode: 'local', matches: keep(localQuery(text, topK * (prefix ? 3 : 1))).slice(0, topK), note: state.lastError };
    },

    /** Sends anything the engine doesn't have yet (after it comes back online). */
    async catchUp() {
      if (!available()) return;
      const items = Object.entries(saved.docs).filter(([id, d]) => !saved.sent[id] && !d.localOnly).map(([id, d]) => ({ id, text: d.text, meta: d.meta }));
      if (items.length) await this.upsert(items);
    },

    async usage() {
      if (!engineOn()) return null;
      try { state.usage = await call('/usage', {}); state.pairedSeen = true; } catch { /* keep the last one */ }
      return state.usage;
    },

    /**
     * Optional: words for what a picture shows, from the engine's picture
     * reader. Not every engine has one; if it answers 404 we stop asking.
     * jpeg: Buffer of a small JPEG.
     */
    async describe(jpeg) {
      if (!available() || state.captions === false) return null;
      try {
        const j = await call('/caption', { ns: NS, image: jpeg.toString('base64'), mime: 'image/jpeg' }, { timeout: 20000 });
        state.captions = true;
        return { caption: String(j.caption || '').slice(0, 200), tags: Array.isArray(j.tags) ? j.tags.map(String).slice(0, 8) : [] };
      } catch (e) {
        if (e.status === 404 || e.status === 405) { state.captions = false; state.lastError = ''; }
        return null;
      }
    },
  };
}
