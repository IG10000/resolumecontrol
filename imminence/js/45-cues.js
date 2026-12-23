/* Imminence · CUE bar: type or say a cue ("logo loop on layer 2, fade in"),
 * or describe a clip ("slow gold particles") to find it.
 *
 * The rules in 35-cue-parse.js do the work and need no internet. When the app
 * runs through the Imminence helper and the meaning engine is set up there,
 * a description that no clip name matches is also searched by meaning, so
 * "stage drawings" can find "EKO riser plan". If the engine is off, capped or
 * unreachable, the cue bar carries on with the plain rules. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { h, clear, params, haptic, toast, sheet, model, settings, store } = IMM;
  const ops = model.ops;
  const CP = IMM.cueParse;

  // ------------------------------------------------------------------ what the parser sees
  function fileOf(clip) {
    const fi = clip.video && clip.video.fileinfo;
    const p = fi && (fi.path || fi.name || fi.filename);
    return typeof p === 'string' ? p.replace(/^file:\/\/\/?/, '') : '';
  }
  function uploadLabels(name) {
    const u = IMM.uploads;
    return u && u.labelsForClip ? u.labelsForClip(name) : null;
  }
  function context() {
    const clips = [];
    const layers = [];
    const columns = [];
    if (!model.comp) return { clips, layers, columns };
    for (const l of model.layers.values()) layers.push({ index: l._index, name: model.layerName(l), id: l.id });
    for (const c of model.columns.values()) columns.push({ index: c._index, name: model.columnName(c), id: c.id });
    for (const clip of model.clips.values()) {
      if (model.isEmptyClip(clip)) continue;
      const l = model.clipLayer.get(clip.id);
      const name = model.clipName(clip);
      const file = fileOf(clip);
      const up = uploadLabels(name);
      clips.push({
        id: clip.id, name: name || (file ? file.split(/[\\/]/).pop() : ''), file,
        layer: l ? l._index : 0, layerName: l ? model.layerName(l) : '', column: clip._column,
        labels: up ? up.labels : [],
      });
    }
    return { clips, layers, columns };
  }
  const layerByIndex = (i) => [...model.layers.values()].find((l) => l._index === i) || null;
  const columnByIndex = (i) => [...model.columns.values()].find((c) => c._index === i) || null;
  const pval = (p) => { const x = p && params.get(p.id); return x ? Number(x.value) : NaN; };
  const isLive = (clip) => model.clipState(clip) >= 3;

  // ------------------------------------------------------------------ doing it
  const ramps = new Map(); // param id -> timer
  /** Move a parameter from its value now to `to` over `seconds`. */
  function ramp(param, to, seconds) {
    return new Promise((resolve) => {
      if (!param) return resolve();
      stopRamp(param.id);
      const from = Number.isFinite(pval(param)) ? pval(param) : 0;
      if (!(seconds > 0)) { params.set(param.id, to); return resolve(); }
      const t0 = performance.now();
      const ms = seconds * 1000;
      // A timer, not animation frames, so a phone that dims its screen keeps fading.
      const timer = setInterval(() => {
        const k = Math.min(1, (performance.now() - t0) / ms);
        const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; // ease in-out
        params.set(param.id, from + (to - from) * e, { throttle: 30, hold: 400 });
        if (k >= 1) { stopRamp(param.id); params.set(param.id, to); resolve(); }
      }, 33);
      ramps.set(param.id, { timer, resolve });
    });
  }
  function stopRamp(id) {
    const r = ramps.get(id);
    if (r) { clearInterval(r.timer); ramps.delete(id); r.resolve(); }
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Fire a clip, with a fade if asked. */
  async function fireClip(clip, seconds) {
    const layer = model.clipLayer.get(clip.id);
    if (!(seconds > 0) || !layer) { ops.clipFire(clip); return; }
    const liveHere = layer.clips && layer.clips.some((c) => c.id !== clip.id && isLive(c));
    const dur = layer.transition && layer.transition.duration;
    if (liveHere && dur) {
      // Something is already playing on this layer: let Resolume crossfade.
      const before = pval(dur);
      params.set(dur.id, Math.min(seconds, Number(params.get(dur.id).max) || seconds));
      await sleep(60);
      ops.clipFire(clip);
      setTimeout(() => { if (Number.isFinite(before)) params.set(dur.id, before); }, seconds * 1000 + 400);
      return;
    }
    // Empty layer: bring the layer up from nothing.
    const master = layer.master;
    if (!master) { ops.clipFire(clip); return; }
    let target = pval(master);
    if (!(target > 0.05)) target = 1;
    stopRamp(master.id);
    params.set(master.id, 0, { hold: 300 });
    await sleep(60);
    ops.clipFire(clip);
    await sleep(60);
    await ramp(master, target, seconds);
  }

  async function fadeOutLayer(layer, seconds) {
    const master = layer.master;
    if (!master) { ops.layerClear(layer); return; }
    let before = pval(master);
    if (!(before > 0.05)) before = 1;
    await ramp(master, 0, seconds);
    ops.layerClear(layer);
    await sleep(150);
    params.set(master.id, before); // ready for the next clip
  }

  function stepLayer(layer, dir, seconds) {
    const list = (layer.clips || []).filter((c) => !model.isEmptyClip(c));
    if (!list.length) return null;
    const live = list.findIndex(isLive);
    const next = live < 0 ? (dir > 0 ? list[0] : list[list.length - 1]) : list[(live + dir + list.length) % list.length];
    fireClip(next, seconds);
    return next;
  }

  /** Runs a parsed cue. Returns a short line for the toast. */
  async function run(cmd) {
    const comp = model.comp;
    if (!comp) throw new Error('Not connected to Resolume');
    switch (cmd.action) {
      case 'fire': {
        const clip = model.clips.get(cmd.clip.id);
        if (!clip) throw new Error('That clip is gone');
        await fireClip(clip, cmd.fade ? cmd.seconds : 0);
        return cmd.explain;
      }
      case 'column': {
        const col = columnByIndex(cmd.column);
        if (!col) throw new Error(`There is no column ${cmd.column}`);
        ops.columnFire(col);
        return cmd.explain;
      }
      case 'stopAll': ops.disconnectAll(); return 'Stopped every clip';
      case 'bpm': {
        const tc = comp.tempocontroller;
        if (!tc || !tc.tempo) throw new Error('No tempo control');
        params.set(tc.tempo.id, cmd.value);
        return cmd.explain;
      }
      case 'compMaster': if (comp.master) await ramp(comp.master, cmd.value, 0.4); return cmd.explain;
    }
    const layer = layerByIndex(cmd.layer);
    if (!layer) throw new Error(`There is no layer ${cmd.layer}`);
    switch (cmd.action) {
      case 'layerClear': stopRamp(layer.master && layer.master.id); ops.layerClear(layer); return cmd.explain;
      case 'fadeOut': await fadeOutLayer(layer, cmd.seconds); return cmd.explain;
      case 'solo': if (layer.solo) params.set(layer.solo.id, !!cmd.value); return cmd.explain;
      case 'bypass': if (layer.bypassed) params.set(layer.bypassed.id, !!cmd.value); return cmd.explain;
      case 'level': {
        const p = cmd.target === 'opacity' ? layer.video && layer.video.opacity : layer.master;
        await ramp(p, cmd.value, cmd.seconds || 0);
        return cmd.explain;
      }
      case 'step': {
        const c = stepLayer(layer, cmd.dir, cmd.seconds);
        if (!c) throw new Error(`${model.layerName(layer)} has no clips`);
        return `Fired "${model.clipName(c)}" on ${model.layerName(layer)}`;
      }
    }
    throw new Error('I didn\'t understand that cue');
  }

  // ------------------------------------------------------------------ meaning search (through the helper)
  const viaHelper = window.IMM_VIA_HELPER === true || /^\/vj(\/|$)/.test(location.pathname);
  const meaning = {
    mode: 'off', // off | local | engine
    note: '',
    async status() {
      if (!viaHelper) { this.mode = 'off'; return this; }
      try {
        const r = await fetch('/admin/api/meaning/status', { credentials: 'same-origin', cache: 'no-store' });
        if (!r.ok) throw new Error();
        const j = await r.json();
        this.mode = j.mode || 'off';
        this.note = j.note || '';
      } catch { this.mode = 'off'; }
      return this;
    },
    async query(text, topK = 8) {
      if (this.mode === 'off') return null;
      try {
        const r = await fetch('/admin/api/meaning/query', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, topK }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { this.note = j.error || ''; return null; }
        this.mode = j.mode || this.mode;
        return j.matches || [];
      } catch { return null; }
    },
    async index(docs) {
      if (this.mode === 'off' || !docs.length) return;
      try {
        await fetch('/admin/api/meaning/index', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ docs }) });
      } catch { /* the plain rules still work */ }
    },
  };

  // Each clip becomes a short text: its name, its file's words and any upload labels.
  // The key is a hash of that text, so the same clip is only sent once.
  function fnv(s) { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; } return x.toString(36); }
  let keyToClips = new Map();
  function clipDocs() {
    const docs = [];
    const map = new Map();
    for (const c of context().clips) {
      const fileWords = c.file ? CP.words(c.file.split(/[\\/]/).pop()).join(' ') : '';
      const text = [c.name, fileWords && fileWords !== CP.words(c.name).join(' ') ? fileWords : '', (c.labels || []).join(', ')].filter(Boolean).join('. ');
      if (!text) continue;
      const key = 'clip-' + fnv(text);
      if (!map.has(key)) { map.set(key, []); docs.push({ key, text }); }
      map.get(key).push(c.id);
    }
    keyToClips = map;
    return docs;
  }
  const syncIndex = IMM.debounce(async () => {
    if (!model.comp) return;
    await meaning.status();
    if (meaning.mode === 'off') return;
    meaning.index(clipDocs());
  }, 4000);
  model.on('structure', syncIndex);
  model.on('clip', syncIndex);
  IMM.cueMeaningSync = syncIndex;

  async function meaningClips(text) {
    if (meaning.mode === 'off') await meaning.status();
    if (meaning.mode === 'off') return [];
    if (!keyToClips.size) clipDocs();
    const matches = await meaning.query(text, 8);
    if (!matches) return [];
    const out = [];
    for (const m of matches) {
      for (const id of keyToClips.get(m.id) || []) {
        const clip = model.clips.get(id);
        if (clip) out.push({ clip, score: m.score });
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ the sheet
  const recent = () => store.get('cueRecent', []);
  function remember(text) {
    const list = recent().filter((t) => t.toLowerCase() !== text.toLowerCase());
    list.unshift(text);
    store.set('cueRecent', list.slice(0, 8));
  }
  const EXAMPLES = ['logo loop on layer 2, fade in', 'fade out layer 3', 'column 4', 'layer 1 50%', 'bpm 128', 'slow gold particles'];

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  // Phones only let a page use the microphone on https; at the venue the app runs on plain http.
  const canListen = !!SR && window.isSecureContext;

  let open = null;
  function openCue(prefill = '') {
    if (open) { open.input.focus(); return; }
    const s = sheet('Cue', { tall: true, subtitle: 'Type or say what to do, or describe a clip to find it.', onClose: () => { if (open && open.rec) try { open.rec.abort(); } catch { /* gone */ } open = null; } });
    const input = h('input.input.cue-input', { type: 'text', enterkeyhint: 'go', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', placeholder: 'logo loop on layer 2, fade in', 'aria-label': 'Cue' });
    const mic = h('button.btn.sq.icon.cue-mic', { type: 'button', 'aria-label': 'Say a cue', html: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>' });
    const go = h('button.btn.primary.cue-go', { type: 'button', disabled: true }, 'Go');
    const preview = h('div.cue-preview');
    const results = h('div.cue-results');
    const helpers = h('div.cue-helpers');
    s.body.append(h('div.cue-row', input, mic, go), preview, results, helpers);
    open = { s, input, preview, results, go, cmd: null, armed: false, rec: null };

    let seq = 0;
    const update = IMM.debounce(() => { const v = input.value.trim(); show(v, ++seq); }, 90);
    input.addEventListener('input', () => { open && (open.armed = false); update(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit('typed'); } });
    go.addEventListener('click', () => submit('typed'));
    mic.addEventListener('click', () => listen());
    renderHelpers(helpers, input);
    if (prefill) { input.value = prefill; show(prefill, ++seq); }
    setTimeout(() => input.focus(), 220);

    async function show(text, mySeq) {
      clear(preview); clear(results);
      open.cmd = null;
      go.disabled = true;
      go.textContent = 'Go';
      go.classList.remove('danger', 'solid');
      helpers.hidden = !!text;
      if (!text) return;
      if (!model.comp) { preview.append(h('div.cue-line.bad', 'Not connected to Resolume')); return; }
      const ctx = context();
      const cmd = CP.parse(text, ctx);
      if (cmd.ok && !cmd.choices) {
        open.cmd = cmd;
        go.disabled = false;
        if (cmd.needsConfirm) { go.textContent = 'Stop all'; go.classList.add('danger', 'solid'); }
        preview.append(h('div.cue-line.ok', cmd.explain), cmd.warning ? h('div.cue-line.warn', cmd.warning) : null);
        if (cmd.warning && cmd.clip) preview.append(choiceRow([cmd.clip], cmd, 'Fire it there'));
        // Just a name, no "play"/"fire": also list the clips it could mean.
        if (cmd.action === 'fire' && !cmd.hasVerb && cmd.searchText) {
          const docs = ctx.clips.map((c) => ({ key: c.id, name: c.name, file: c.file, labels: c.labels, layerName: c.layerName }));
          const hits = CP.search(cmd.searchText, docs, 8).map((x) => ({ clip: model.clips.get(x.doc.key), score: x.score, how: 'name' })).filter((x) => x.clip);
          if (hits.length > 1) renderResults(hits, cmd, null);
        }
        return;
      }
      if (cmd.ok && cmd.choices) {
        preview.append(h('div.cue-line', cmd.explain + '. Pick one:'));
        renderResults(cmd.choices.map((c) => ({ clip: model.clips.get(c.id), how: 'name' })).filter((x) => x.clip), cmd, null);
        return;
      }
      if (cmd.explain && !cmd.searchText) { preview.append(h('div.cue-line.bad', cmd.explain)); return; }
      // Not a cue: search the clips.
      const q = cmd.searchText || text;
      const docs = ctx.clips.map((c) => ({ key: c.id, name: c.name, file: c.file, labels: c.labels, layerName: c.layerName, c }));
      const hits = CP.search(q, docs, 12).map((x) => ({ clip: model.clips.get(x.doc.key), score: x.score, how: 'name' })).filter((x) => x.clip);
      renderResults(hits, cmd, null);
      if (q.split(' ').length >= 1 && (hits.length < 3 || hits[0].score < 0.8)) {
        const note = h('div.cue-line.dim.small', meaning.mode === 'off' && !viaHelper ? '' : 'Searching by meaning…');
        results.append(note);
        const extra = await meaningClips(q);
        if (!open || mySeq !== seq) return;
        note.remove();
        const seen = new Set(hits.map((x) => x.clip.id));
        const more = extra.filter((x) => !seen.has(x.clip.id)).map((x) => ({ ...x, how: 'meaning' }));
        if (more.length) renderResults(hits.concat(more), cmd, meaning.mode);
        else if (!hits.length) results.append(h('div.cue-line.dim', meaning.note || `No clip matches "${q}".`));
      }
    }

    function choiceRow(list, cmd, label) {
      const row = h('div.cue-choices');
      for (const c of list) {
        const clip = model.clips.get(c.id);
        if (!clip) continue;
        const l = model.clipLayer.get(clip.id);
        row.append(h('button.btn.sm', { type: 'button', onclick: () => fire(clip, cmd) }, label || `${c.name} · ${l ? model.layerName(l) : ''} · col ${clip._column}`));
      }
      return row;
    }

    function renderResults(hits, cmd, mode) {
      clear(results);
      if (!hits.length) return;
      results.append(h('div.cue-sub', hits.some((x) => x.how === 'meaning') ? (mode === 'engine' ? 'Clips, including close in meaning' : 'Clips, including close matches') : 'Clips'));
      for (const x of hits.slice(0, 14)) {
        const clip = x.clip;
        const l = model.clipLayer.get(clip.id);
        const up = uploadLabels(model.clipName(clip));
        const tags = (up && up.labels ? up.labels.slice(0, 4) : []);
        results.append(h('div.cue-hit' + (isLive(clip) ? '.live' : ''),
          h('img.cue-thumb', { src: model.thumbUrl(clip), alt: '', loading: 'lazy' }),
          h('div.cue-hit-main',
            h('div.cue-hit-name', model.clipName(clip) || fileOf(clip).split(/[\\/]/).pop() || 'Clip'),
            h('div.cue-hit-where', `${l ? model.layerName(l) : ''} · Column ${clip._column}${x.how === 'meaning' ? ' · close in meaning' : ''}`),
            tags.length ? h('div.cue-tags', tags.map((t) => h('span.cue-tag', t))) : null),
          h('button.btn.sm.ghost', { type: 'button', onclick: () => { locate(clip); } }, 'Find'),
          h('button.btn.sm.primary', { type: 'button', onclick: () => fire(clip, cmd) }, 'Fire')));
      }
    }

    async function fire(clip, cmd) {
      const sec = cmd && cmd.fade ? cmd.seconds : 0;
      try {
        await fireClip(clip, sec);
        haptic(12);
        toast(`Fired "${model.clipName(clip)}"${sec ? ` with a ${sec} s fade` : ''}`, 'ok', 1400);
        remember(input.value.trim());
        s.close();
      } catch (e) { toast(e.message, 'error'); }
    }

    async function submit(how) {
      const cmd = open && open.cmd;
      if (!cmd) {
        // Enter on a search fires the top hit only if it's clearly the one.
        const first = results.querySelector('.cue-hit .btn.primary');
        if (first && results.querySelectorAll('.cue-hit').length === 1) first.click();
        return;
      }
      if (cmd.needsConfirm && !open.armed) {
        open.armed = true;
        go.textContent = 'Tap again';
        haptic(10);
        setTimeout(() => { if (open && open.armed) { open.armed = false; go.textContent = 'Stop all'; } }, 2400);
        return;
      }
      try {
        const msg = await run(cmd);
        haptic('success');
        if (IMM.tonight) IMM.tonight.bump('cues');
        toast(msg, 'ok', 1500);
        remember(input.value.trim());
        if (how !== 'keep') s.close();
      } catch (e) { toast(e.message || String(e), 'error'); }
    }
    open.submit = submit;
    open.show = (t) => show(t, ++seq);

    function listen() {
      if (!canListen) {
        input.focus();
        toast(SR ? 'Your phone only allows the mic on secure pages. Tap the mic on your keyboard and speak instead.' : 'Tap the mic on your keyboard and speak your cue.', 'info', 4200);
        return;
      }
      if (open.rec) { try { open.rec.stop(); } catch { /* gone */ } return; }
      const rec = new SR();
      rec.lang = navigator.language || 'en-US';
      rec.interimResults = true;
      rec.maxAlternatives = 3;
      open.rec = rec;
      mic.classList.add('on');
      rec.onresult = (ev) => {
        let text = '';
        let final = false;
        for (let i = ev.resultIndex; i < ev.results.length; i++) { text += ev.results[i][0].transcript; if (ev.results[i].isFinal) final = true; }
        input.value = text.trim();
        if (!final) return;
        // Try the other things it might have heard until one makes sense.
        const res = ev.results[ev.results.length - 1];
        const ctx = context();
        for (let a = 0; a < res.length; a++) {
          const t = res[a].transcript.trim();
          const c = CP.parse(t, ctx);
          if (c.ok && !c.choices) { input.value = t; break; }
        }
        show(input.value.trim(), ++seq).then(() => {
          const c = open && open.cmd;
          // Fire straight away only when it's sure and safe; otherwise wait for Go.
          if (c && settings.get('voiceAutoFire') !== false && !c.needsConfirm && !c.warning && c.confidence >= 0.85) submit('voice');
        });
      };
      rec.onerror = (ev) => { if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') toast('The mic is blocked. Use the mic on your keyboard instead.', 'error', 3500); else if (ev.error === 'network') toast('Speech needs internet on this phone. Type the cue instead.', 'error', 3500); };
      rec.onend = () => { if (open) { open.rec = null; } mic.classList.remove('on'); };
      try { rec.start(); haptic(8); } catch { mic.classList.remove('on'); open.rec = null; }
    }
  }

  function renderHelpers(box, input) {
    clear(box);
    const r = recent();
    const pick = (t) => { input.value = t; input.dispatchEvent(new Event('input')); input.focus(); };
    if (r.length) box.append(h('div.cue-sub', 'Recent'), h('div.cue-chips', r.map((t) => h('button.chip', { type: 'button', onclick: () => pick(t) }, t))));
    box.append(h('div.cue-sub', 'Try'), h('div.cue-chips', EXAMPLES.map((t) => h('button.chip.ghost', { type: 'button', onclick: () => pick(t) }, t))));
    box.append(h('p.hint.small', canListen ? 'Tap the mic and speak. Clear cues fire straight away; anything unsure waits for Go.' : 'To speak a cue, tap the mic on your phone\'s keyboard.'));
  }

  /** Scroll the Launch grid to a clip and make it blink. */
  function locate(clip) {
    if (open) open.s.close();
    IMM.app.show('launch');
    ops.clipSelect(clip);
    setTimeout(() => {
      const el = document.querySelector(`#view-launch [data-clip="${clip.id}"]`);
      if (!el) return;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
      el.classList.remove('cue-flash'); void el.offsetWidth; el.classList.add('cue-flash');
      setTimeout(() => el.classList.remove('cue-flash'), 1800);
    }, 80);
  }

  // ------------------------------------------------------------------ the button in Launch
  const tools = document.querySelector('#view-launch .launch-tools');
  if (tools) {
    const btn = h('button.btn.sm.cue-btn', { type: 'button', title: 'Cue or find a clip (/)', 'aria-label': 'Cue or find a clip' },
      h('span', { html: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/></svg>' }), h('span', 'Cue'));
    btn.addEventListener('click', () => { haptic(6); openCue(); });
    const spacer = tools.querySelector('.spacer');
    tools.insertBefore(btn, spacer);
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.target.closest('input,textarea,select')) return;
    e.preventDefault();
    openCue();
  });

  IMM.cues = { open: openCue, run, parse: (t) => CP.parse(t, context()), context, meaning, fireClip, findByMeaning: meaningClips, get sheet() { return open; } };
})();
