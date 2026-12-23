/* Imminence · cue commands: turns a typed or spoken line into one show action.
 *
 *   "logo loop on layer 2, fade in"      -> fire the clip "Logo Loop" on layer 2 with a 2 s fade
 *   "bring up the tunnel slowly"         -> fire "Neon Tunnel" with a 4 s fade
 *   "fade out layer 3 over 5 seconds"    -> ramp layer 3 down, then clear it
 *   "column 4" / "go intro"              -> fire a column (by number or name)
 *   "layer 2 50%" / "master 80"          -> set a level
 *   "bpm 128", "stop layer 1", "solo 2", "bypass layer 3", "stop all"
 *
 * Plain rules only, so it works with no internet. Clip names are matched by
 * their words (with small typos allowed); a line that names no known clip
 * comes back with `searchText`, which the app can hand to the meaning search.
 *
 * No DOM here: it also runs under Node for tests (module.exports). */
(function (root) {
  'use strict';

  const NUM_WORDS = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
    nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
    // Things speech recognition hears for numbers after "layer".
    to: 2, too: 2, for: 4, won: 1, tree: 3, ate: 8,
  };
  // Words that only carry meaning as numbers right after a layer/column word.
  const LOOSE_NUMS = new Set(['to', 'too', 'for', 'won', 'tree', 'ate', 'second']);

  // Words that are never part of a clip's name in a command.
  const FILLER = new Set([
    'the', 'a', 'an', 'please', 'now', 'pls', 'yo', 'ok', 'okay', 'hey', 'can', 'you', 'could', 'would', 'let', 'lets', "let's", 'us', 'me',
    'just', 'then', 'and', 'it', 'its', 'clip', 'video', 'visual', 'visuals', 'content', 'some', 'that', 'this', 'up', 'in', 'into',
    'out', 'on', 'onto', 'to', 'at', 'with', 'of', 'for', 'go', 'right', 'away', 'again', 'there', 'here', 'screen', 'screens',
  ]);

  const FIRE_VERBS = ['play', 'fire', 'launch', 'trigger', 'start', 'run', 'roll', 'cue', 'show', 'put', 'throw', 'drop', 'hit', 'go', 'load', 'take', 'switch', 'change', 'give'];
  const FADE_VERBS = ['bring', 'fade', 'ease', 'dissolve', 'crossfade', 'blend', 'mix'];
  const STOP_VERBS = ['stop', 'clear', 'kill', 'cut', 'eject', 'remove', 'empty', 'end', 'hide'];
  const DEFAULT_FADE = 2;

  // ------------------------------------------------------------------ text helpers
  function normalize(text) {
    let s = String(text || '').toLowerCase()
      .replace(/[’‘`]/g, "'")
      .replace(/(\d+)\s*(%|percent|per cent)/g, '$1 percent')
      .replace(/(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?)\b/g, '$1 seconds')
      .replace(/\bbpm\b/g, ' bpm ')
      .replace(/[^a-z0-9.'\s-]/g, ' ')
      .replace(/-/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    // "twenty five" -> 25, "one hundred" -> 100
    const toks = s.split(' ').filter(Boolean);
    const out = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (NUM_WORDS[t] !== undefined && !LOOSE_NUMS.has(t)) {
        let v = NUM_WORDS[t];
        if (v >= 20 && v < 100 && NUM_WORDS[toks[i + 1]] !== undefined && NUM_WORDS[toks[i + 1]] < 10 && !LOOSE_NUMS.has(toks[i + 1])) { v += NUM_WORDS[toks[i + 1]]; i++; }
        if (toks[i + 1] === 'hundred') {
          v = v * 100; i++;
          if (toks[i + 1] === 'and') i++;
          const t2 = toks[i + 1];
          if (NUM_WORDS[t2] !== undefined && NUM_WORDS[t2] < 100 && !LOOSE_NUMS.has(t2)) {
            v += NUM_WORDS[t2]; i++;
            const t3 = toks[i + 1];
            if (NUM_WORDS[t2] >= 20 && NUM_WORDS[t3] !== undefined && NUM_WORDS[t3] < 10 && !LOOSE_NUMS.has(t3)) { v += NUM_WORDS[t3]; i++; }
          }
        }
        out.push(String(v));
      } else out.push(t.replace(/\.$/, ''));
    }
    return out.join(' ');
  }

  /** Words of a name, for matching. Splits camelCase, numbers and file-style names. */
  function words(name) {
    return String(name || '')
      .replace(/\.[a-z0-9]{2,4}$/i, '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([a-zA-Z])(\d)/g, '$1 $2').replace(/(\d)([a-zA-Z])/g, '$1 $2')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
      .map((w) => (NUM_WORDS[w] !== undefined && !LOOSE_NUMS.has(w) ? String(NUM_WORDS[w]) : w));
  }

  function stem(w) {
    if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
    if (w.length > 4 && w.endsWith('es') && /(s|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
    if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
    return w;
  }

  function editDistance(a, b, max = 2) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      let prev = dp[0];
      dp[0] = i;
      let best = dp[0];
      for (let j = 1; j <= b.length; j++) {
        const tmp = dp[j];
        dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = tmp;
        if (dp[j] < best) best = dp[j];
      }
      if (best > max) return max + 1;
    }
    return dp[b.length];
  }

  /** How well one query word matches one name word: 0..1. */
  function wordScore(q, n) {
    if (q === n) return 1;
    const qs = stem(q), ns = stem(n);
    if (qs === ns) return 0.95;
    if (n.length >= 3 && q.length >= 3 && (n.startsWith(q) || q.startsWith(n))) return 0.8;
    if (q.length >= 4 && n.length >= 4 && editDistance(qs, ns, 1) <= 1) return 0.7;
    if (q.length >= 7 && n.length >= 7 && editDistance(qs, ns, 2) <= 2) return 0.6;
    // Speech often glues words: "neontunnel"
    return 0;
  }

  /**
   * Score a list of query words against a name. Returns 0..1:
   * how much of the query is explained, and how much of the name is used.
   */
  function nameScore(qWords, nameWords) {
    if (!qWords.length || !nameWords.length) return 0;
    let hit = 0;
    const used = new Set();
    for (const q of qWords) {
      let best = 0, bestJ = -1;
      for (let j = 0; j < nameWords.length; j++) {
        const s = wordScore(q, nameWords[j]);
        if (s > best || (s === best && used.has(bestJ) && !used.has(j))) { best = s; bestJ = j; }
      }
      if (best > 0) { hit += best; used.add(bestJ); }
    }
    // Whole-string glue match ("neontunnel" vs "neon tunnel").
    const glued = qWords.join(''), nglued = nameWords.join('');
    if (glued.length >= 5 && glued === nglued) return 1;
    const recall = hit / qWords.length;          // query explained
    const precision = used.size / nameWords.length; // name covered
    return recall * (0.7 + 0.3 * precision);
  }

  // ------------------------------------------------------------------ parsing
  /**
   * ctx: {
   *   clips:   [{ id, name, layer, layerName, column, file, labels }],   (non-empty clips)
   *   layers:  [{ index, name }],
   *   columns: [{ index, name }],
   * }
   * Returns { ok, action, ... , explain, confidence (0..1), choices?, searchText? }
   */
  function parse(text, ctx = {}) {
    const clips = ctx.clips || [];
    const layers = ctx.layers || [];
    const columns = ctx.columns || [];
    const raw = String(text || '').trim();
    const s = normalize(raw);
    if (!s) return { ok: false, action: 'none', explain: '' };
    let toks = s.split(' ');
    const has = (w) => toks.includes(w);

    // ---- whole-show commands
    if (/^(stop|kill|clear|cut|end) (all|everything|it all|the show)$|^(black ?out|blackout|kill all|stop all|all off|lights out)$/.test(s)) {
      return { ok: true, action: 'stopAll', explain: 'Stop every clip (STOP ALL)', confidence: 1, needsConfirm: true };
    }
    let m;
    if ((m = s.match(/^(?:set )?(?:the )?(?:bpm|tempo)(?: to| at)? (\d{2,3}(?:\.\d+)?)(?: bpm)?$/)) || (m = s.match(/^(\d{2,3}(?:\.\d+)?) bpm$/))) {
      const v = Number(m[1]);
      if (v >= 20 && v <= 500) return { ok: true, action: 'bpm', value: v, explain: `Set tempo to ${v} BPM`, confidence: 1 };
    }

    // ---- pull out the options that can sit anywhere in the line
    const opt = { layer: null, column: null, seconds: null, fade: null, percent: null, opacity: false };
    // "over 3 seconds", "in 3 seconds", "3 seconds"
    m = s.match(/(?:over |in |for |across )?(\d+(?:\.\d+)?) seconds?/);
    if (m) { opt.seconds = Math.min(60, Number(m[1])); opt.fade = true; }
    if ((m = s.match(/(\d{1,3}) percent/))) opt.percent = Math.min(100, Number(m[1]));
    if (/\bopacity\b/.test(s)) opt.opacity = true;

    // Layer and column references: "layer 2", "on 2" (after a clip), "layer two", "on the logo layer".
    const ref = (kind) => {
      const re = new RegExp(`\\b${kind}s? (\\d+|${Object.keys(NUM_WORDS).join('|')})\\b`);
      const mm = s.match(re);
      if (mm) {
        const v = /^\d+$/.test(mm[1]) ? Number(mm[1]) : NUM_WORDS[mm[1]];
        return { index: v, text: mm[0] };
      }
      return null;
    };
    const lr = ref('layer');
    if (lr) opt.layer = lr.index;
    const cr = ref('column') || ref('col');
    if (cr) opt.column = cr.index;
    // Named layer: "on the logo layer", "on layer logos"
    if (opt.layer === null && layers.length) {
      const mm = s.match(/\bon (?:the )?([a-z0-9 ]+?) layer\b/) || s.match(/\blayer ([a-z][a-z0-9 ]*)$/);
      if (mm) {
        const want = words(mm[1]).filter((w) => !FILLER.has(w));
        let best = null, bs = 0;
        for (const l of layers) { const sc = nameScore(want, words(l.name)); if (sc > bs) { bs = sc; best = l; } }
        if (best && bs >= 0.7) { opt.layer = best.index; opt.layerText = mm[0]; }
      }
    }
    // Trailing "on 2" right after a clip name.
    if (opt.layer === null && (m = s.match(/\bon (\d{1,2})$/))) { opt.layer = Number(m[1]); opt.layerText = m[0]; }

    // Fade words.
    const slow = /\b(slow(ly)?|gently|gradual(ly)?|smooth(ly)?|soft(ly)?|long fade)\b/.test(s);
    const quick = /\b(quick(ly)?|fast|short fade|snappy)\b/.test(s);
    const cut = /\b(cut to|hard cut|snap|instantly|instant|no fade|straight)\b/.test(s) || /^(cut|drop|hit|slam|smash) /.test(s);
    const fadeWord = /\b(fade|fading|faded|crossfade|dissolve|ease|bring)\b/.test(s);
    if (fadeWord || slow || quick) opt.fade = true;
    if (opt.fade && opt.seconds === null) opt.seconds = slow ? 4 : quick ? 1 : DEFAULT_FADE;
    if (cut && !fadeWord) { opt.fade = false; opt.seconds = 0; }
    const fadingOut = /\b(fade|ease|bring|take) (it |them |this |that )?(out|down|off)\b|\bfade ?out\b/.test(s);

    // ---- strip what we've understood, leaving the clip words
    const strip = (str) => str
      .replace(lr ? new RegExp(`\\b${lr.text}\\b`) : /$^/, ' ')
      .replace(cr ? new RegExp(`\\b${cr.text}\\b`) : /$^/, ' ')
      .replace(opt.layerText ? new RegExp(opt.layerText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : /$^/, ' ')
      .replace(/(?:over |in |for |across )?\d+(?:\.\d+)? seconds?/g, ' ')
      .replace(/\d{1,3} percent/g, ' ')
      .replace(/\b(slow(ly)?|gently|gradual(ly)?|smooth(ly)?|soft(ly)?|quick(ly)?|fast|snappy|instantly|instant|straight|hard|long|short)\b/g, ' ')
      .replace(/\b(fade|fading|faded|crossfade|dissolve|ease|bring|with|a|an|no)\b/g, ' ')
      .replace(/\b(cut to|snap)\b/g, ' ')
      .replace(/\s+/g, ' ').trim();

    const first = toks[0];

    // ---- layer-only commands
    const layerName = (i) => { const l = layers.find((x) => x.index === i); return l ? l.name || `Layer ${i}` : `Layer ${i}`; };
    const checkLayer = (i) => (layers.length && !layers.some((x) => x.index === i) ? `There is no layer ${i}` : null);

    if (opt.layer !== null) {
      const rest = words(strip(s)).filter((w) => !FILLER.has(w) && !['layer', 'layers'].includes(w));
      const noun = rest.filter((w) => !STOP_VERBS.includes(w) && !FIRE_VERBS.includes(w) && !['solo', 'unsolo', 'bypass', 'unbypass', 'mute', 'unmute', 'opacity', 'master', 'level', 'volume', 'dim', 'show', 'hide', 'set'].includes(w));
      const err = checkLayer(opt.layer);
      if (fadingOut && !noun.length) {
        if (err) return { ok: false, action: 'none', explain: err };
        const sec = opt.seconds === null || opt.seconds === 0 ? DEFAULT_FADE : opt.seconds;
        return { ok: true, action: 'fadeOut', layer: opt.layer, seconds: sec, explain: `Fade out ${layerName(opt.layer)} over ${fmtS(sec)}, then clear it`, confidence: 1 };
      }
      if (STOP_VERBS.includes(first) && !noun.length) {
        if (err) return { ok: false, action: 'none', explain: err };
        if (first === 'hide') return { ok: true, action: 'bypass', layer: opt.layer, value: true, explain: `Bypass ${layerName(opt.layer)}`, confidence: 0.9 };
        return { ok: true, action: 'layerClear', layer: opt.layer, explain: `Stop ${layerName(opt.layer)}`, confidence: 1 };
      }
      if (/\b(unsolo|un solo)\b/.test(s)) return err ? bad(err) : { ok: true, action: 'solo', layer: opt.layer, value: false, explain: `Unsolo ${layerName(opt.layer)}`, confidence: 1 };
      if (has('solo')) return err ? bad(err) : { ok: true, action: 'solo', layer: opt.layer, value: true, explain: `Solo ${layerName(opt.layer)}`, confidence: 1 };
      if (/\b(unbypass|un bypass|unmute|un mute)\b/.test(s) || (first === 'show' && !noun.length)) return err ? bad(err) : { ok: true, action: 'bypass', layer: opt.layer, value: false, explain: `Turn ${layerName(opt.layer)} back on`, confidence: 1 };
      if (has('bypass') || has('mute')) return err ? bad(err) : { ok: true, action: 'bypass', layer: opt.layer, value: true, explain: `Bypass ${layerName(opt.layer)}`, confidence: 1 };
      if (opt.percent !== null && !noun.length) {
        if (err) return bad(err);
        const what = opt.opacity ? 'opacity' : 'master';
        return { ok: true, action: 'level', layer: opt.layer, target: what, value: opt.percent / 100, seconds: opt.fade ? opt.seconds : 0, explain: `Set ${layerName(opt.layer)} ${what} to ${opt.percent}%${opt.fade && opt.seconds ? ' over ' + fmtS(opt.seconds) : ''}`, confidence: 1 };
      }
      if (/\bdim\b/.test(s) && !noun.length) return err ? bad(err) : { ok: true, action: 'level', layer: opt.layer, target: 'master', value: 0.5, seconds: 1, explain: `Dim ${layerName(opt.layer)} to 50%`, confidence: 0.9 };
      // "next on layer 2" / "next clip layer 2"
      if (/\b(next|previous|prev)\b/.test(s) && noun.every((w) => ['next', 'previous', 'prev', 'one'].includes(w))) {
        if (err) return bad(err);
        const dir = /next/.test(s) ? 1 : -1;
        return { ok: true, action: 'step', layer: opt.layer, dir, seconds: opt.fade ? opt.seconds : 0, explain: `${dir > 0 ? 'Next' : 'Previous'} clip on ${layerName(opt.layer)}${opt.fade && opt.seconds ? ' with a ' + fmtS(opt.seconds) + ' fade' : ''}`, confidence: 0.95 };
      }
    }

    // ---- composition master
    if ((m = s.match(/^(?:set )?(?:the )?(?:composition |comp )?master(?: to| at)? (\d{1,3})(?: percent)?$/))) {
      const v = Math.min(100, Number(m[1]));
      return { ok: true, action: 'compMaster', value: v / 100, explain: `Set the composition master to ${v}%`, confidence: 1 };
    }

    // ---- columns
    if (opt.column !== null && opt.layer === null) {
      const rest = words(strip(s)).filter((w) => !FILLER.has(w) && !['column', 'columns', 'col'].includes(w) && !FIRE_VERBS.includes(w));
      if (!rest.length) {
        if (columns.length && !columns.some((c) => c.index === opt.column)) return bad(`There is no column ${opt.column}`);
        const c = columns.find((x) => x.index === opt.column);
        return { ok: true, action: 'column', column: opt.column, explain: `Fire ${c && c.name ? c.name : 'column ' + opt.column}`, confidence: 1 };
      }
    }

    // ---- clips (and column names)
    const qRaw = strip(s);
    let qWords = words(qRaw).filter((w) => !FILLER.has(w) && !FIRE_VERBS.includes(w) && !STOP_VERBS.includes(w) && !['layer', 'column', 'col', 'clip', 'percent', 'seconds', 'out', 'next', 'previous'].includes(w));
    // Speech sometimes adds "the" twice etc.; a lone verb with nothing else means nothing.
    if (!qWords.length) {
      if (STOP_VERBS.includes(first) && opt.layer === null) return { ok: false, action: 'none', explain: 'Say which layer to stop, like "stop layer 2", or "stop all".' };
      return { ok: false, action: 'none', explain: '' };
    }

    const wantFade = !!(opt.fade && opt.seconds);
    const verbFirst = FIRE_VERBS.includes(first) || FADE_VERBS.includes(first);
    const scored = [];
    for (const c of clips) {
      let sc = nameScore(qWords, words(c.name));
      const fileSc = c.file ? nameScore(qWords, words(c.file)) * 0.9 : 0;
      if (fileSc > sc) sc = fileSc;
      if (sc <= 0) continue;
      if (opt.layer !== null && c.layer === opt.layer) sc += 0.05;
      if (opt.column !== null && c.column === opt.column) sc += 0.05;
      scored.push({ clip: c, score: Math.min(1, sc) });
    }
    scored.sort((a, b) => b.score - a.score || a.clip.layer - b.clip.layer);

    // Column by name ("go intro", "fire the chorus column")
    let colHit = null;
    if (columns.length) {
      for (const col of columns) {
        if (!col.name || /^column \d+$/i.test(col.name)) continue;
        const sc = nameScore(qWords, words(col.name));
        if (sc >= 0.8 && (!colHit || sc > colHit.score)) colHit = { col, score: sc };
      }
    }
    const top = scored[0];
    if (colHit && (has('column') || !top || colHit.score > top.score + 0.05)) {
      return { ok: true, action: 'column', column: colHit.col.index, explain: `Fire column "${colHit.col.name}"`, confidence: colHit.score };
    }

    const searchText = qWords.join(' ');
    if (!top || top.score < 0.5) {
      return { ok: false, action: 'fire', searchText, fade: wantFade, seconds: wantFade ? opt.seconds : 0, layer: opt.layer, explain: `No clip called "${searchText}"`, confidence: 0 };
    }

    // Same clip name on several layers: prefer the asked layer, else ask.
    const best = top.score;
    let ties = scored.filter((x) => x.score >= best - 0.02);
    if (opt.layer !== null) {
      const onLayer = ties.filter((x) => x.clip.layer === opt.layer);
      if (onLayer.length) ties = onLayer;
      else {
        const any = scored.filter((x) => x.clip.layer === opt.layer && x.score >= 0.5);
        if (any.length) ties = [any[0]];
      }
    }
    if (opt.column !== null) {
      const onCol = ties.filter((x) => x.clip.column === opt.column);
      if (onCol.length) ties = onCol;
    }
    const pick = ties[0].clip;
    // "stop the logo loop" / "fade out the tunnel": act on the layer that clip is on.
    if (STOP_VERBS.includes(first) || fadingOut) {
      const sec = fadingOut ? (opt.seconds || DEFAULT_FADE) : 0;
      return {
        ok: true, action: sec ? 'fadeOut' : 'layerClear', layer: pick.layer, seconds: sec, clip: pick,
        explain: sec ? `Fade out ${layerName(pick.layer)} (where "${pick.name}" is) over ${fmtS(sec)}` : `Stop ${layerName(pick.layer)} (where "${pick.name}" is)`,
        confidence: ties[0].score, searchText,
      };
    }
    const fadeTxt = wantFade ? ` with a ${fmtS(opt.seconds)} fade` : '';
    const res = {
      ok: true, action: 'fire', clip: pick, fade: wantFade, seconds: wantFade ? opt.seconds : 0,
      explain: `Fire "${pick.name}" on ${layerName(pick.layer)}${fadeTxt}`,
      confidence: ties[0].score * (verbFirst || qWords.length > 1 ? 1 : 0.95),
      searchText, hasVerb: verbFirst,
    };
    if (opt.layer !== null && pick.layer !== opt.layer) {
      res.warning = `"${pick.name}" is on ${layerName(pick.layer)}, not ${layerName(opt.layer)}`;
      res.confidence = Math.min(res.confidence, 0.6);
    }
    if (ties.length > 1) {
      // A choice only matters when the tied clips are different clips.
      const distinct = ties.filter((x, i) => ties.findIndex((y) => y.clip.id === x.clip.id) === i);
      if (distinct.length > 1) {
        res.choices = distinct.slice(0, 6).map((x) => x.clip);
        res.confidence = Math.min(res.confidence, 0.7);
        res.explain = `${distinct.length} clips match "${searchText}"`;
      }
    }
    return res;
  }

  function bad(msg) { return { ok: false, action: 'none', explain: msg }; }
  function fmtS(n) { return (Math.round(n * 10) / 10) + ' s'; }

  // ------------------------------------------------------------------ keyword search (no internet needed)
  /**
   * Rank clips for a description like "slow gold particles".
   * docs: [{ key, name, file, labels: [..], layerName }]
   */
  function search(text, docs, limit = 12) {
    const q = words(normalize(text)).filter((w) => !FILLER.has(w));
    if (!q.length) return [];
    const out = [];
    for (const d of docs) {
      const nameW = words(d.name);
      const fileW = d.file ? words(d.file) : [];
      const labelW = [].concat(...(d.labels || []).map(words));
      const layerW = d.layerName ? words(d.layerName) : [];
      const all = [...new Set([...nameW, ...fileW, ...labelW, ...layerW])];
      if (!all.length) continue;
      let hit = 0;
      for (const w of q) {
        let b = 0;
        for (const n of all) { const s = wordScore(w, n); if (s > b) b = s; }
        hit += b;
      }
      let score = hit / q.length;
      // Name hits count a little more than label hits.
      score = score * 0.85 + nameScore(q, nameW) * 0.15;
      if (score >= 0.34) out.push({ doc: d, score });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, limit);
  }

  const api = { parse, search, normalize, words, nameScore, editDistance, DEFAULT_FADE };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.IMM) root.IMM.cueParse = api;
  else if (root) { root.IMM = root.IMM || {}; root.IMM.cueParse = api; }
})(typeof window !== 'undefined' ? window : null);
