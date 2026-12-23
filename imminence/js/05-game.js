/* Imminence · the game layer (Afterglow)
   ---------------------------------------------------------------------------
   Show XP, ranks, badges, a weekly show streak, the beat combo and the
   end-of-show recap. Built from the research doc "Imminence app glow-up
   research" (Duolingo's streak and milestone results, the peak-end rule,
   game-feel research, Apple's haptics rules).

   Rules this file keeps, whatever else changes:
   1. Firing stays instant. XP is counted after the command has gone to
      Resolume (IMM.trigger calls in here last), never before.
   2. Nothing covers the clip grid. On Launch, Mix and Inspect a reward shows
      as a small chip under the header. Big celebrations wait until he opens
      More, Uploads or the show ring.
   3. Speed is never rewarded: fires earn XP at most once every 2 seconds,
      and the beat combo counts timing, not speed.
   4. The whole layer switches off with one setting (Game layer: Off).
   It replaces IMM.tonight, keeping the same calls (data, bump, live, on). */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { h, store, settings, Emitter } = IMM;

  const bus = new Emitter();
  const on = () => settings.get('gameLayer') !== false;
  const LIVE_TABS = new Set(['launch', 'mix', 'inspect']);

  // ------------------------------------------------------------------ ranks and badges
  const RANKS = [
    { xp: 0, name: 'Opener' },
    { xp: 150, name: 'Warm-up' },
    { xp: 500, name: 'Resident' },
    { xp: 1200, name: 'Headliner' },
    { xp: 2500, name: 'Main stage' },
    { xp: 5000, name: 'Festival' },
    { xp: 10000, name: 'Legend' },
  ];
  const BADGES = [
    { id: 'first_light', name: 'First light', how: 'Fire your first clip from the app.', icon: 'spark' },
    { id: 'fifty', name: 'Fifty fires', how: 'Fire 50 clips in one show.', icon: 'grid' },
    { id: 'century', name: 'Century', how: 'Fire 100 clips in one show.', icon: 'grid' },
    { id: 'on_the_one', name: 'On the one', how: 'Fire 4 clips in a row on the beat.', icon: 'beat' },
    { id: 'locked_in', name: 'Locked in', how: 'Fire 8 clips in a row on the beat.', icon: 'beat' },
    { id: 'cue_caller', name: 'Cue caller', how: 'Run 10 cues in one show.', icon: 'cue' },
    { id: 'client_hero', name: 'Client hero', how: 'Get your first client upload into Resolume.', icon: 'up' },
    { id: 'full_house', name: 'Full house', how: 'Get 5 client uploads into Resolume in one show.', icon: 'up' },
    { id: 'your_call', name: 'Your call', how: 'Start a big waiting file yourself.', icon: 'play' },
    { id: 'marathon', name: 'Marathon', how: 'Stay live for 3 hours in one show.', icon: 'clock' },
    { id: 'safe_hands', name: 'Safe hands', how: 'Save the show from the app.', icon: 'save' },
    { id: 'four_weeks', name: 'Four-week run', how: 'Play a show 4 weeks in a row.', icon: 'streak' },
  ];
  const BADGE = Object.fromEntries(BADGES.map((b) => [b.id, b]));

  const XP = { fire: 2, onBeat: 1, column: 4, cue: 5, delivered: 25, started: 5, saved: 10, halfHour: 30, badge: 20 };
  const FIRE_GAP = 2000; // ms between fires that earn XP

  function rankFor(xp) {
    let i = 0;
    while (i + 1 < RANKS.length && xp >= RANKS[i + 1].xp) i++;
    const cur = RANKS[i], next = RANKS[i + 1] || null;
    const pct = next ? (xp - cur.xp) / (next.xp - cur.xp) : 1;
    return { index: i, level: i + 1, name: cur.name, xp, next, pct: Math.max(0, Math.min(1, pct)) };
  }

  // ------------------------------------------------------------------ weeks (the streak is weekly: VJs don't gig daily)
  function weekKey(t) {
    const d = new Date(t);
    const day = (d.getDay() + 6) % 7; // Monday = 0
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - day);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function weekBefore(key) {
    const [y, m, dd] = key.split('-').map(Number);
    const d = new Date(y, m - 1, dd - 7);
    return weekKey(d.getTime());
  }
  /** Weeks in a row with a show. A quiet week is bridged by a free rest week when
      the 4 weeks before it all had a show, at most once per 4 shows (Duolingo's
      research: a little slack keeps people going). Rest weeks don't add to the count. */
  function streakOf(weeks, now = Date.now()) {
    const set = new Set(weeks);
    let k = weekKey(now);
    const thisWeek = set.has(k);
    if (!thisWeek) k = weekBefore(k); // this week isn't over yet
    let n = 0, rests = 0, sinceRest = Infinity;
    for (let guard = 0; guard < 520; guard++) {
      if (set.has(k)) { n++; sinceRest++; k = weekBefore(k); continue; }
      let older = true, kk = k;
      for (let i = 0; i < 4; i++) { kk = weekBefore(kk); if (!set.has(kk)) { older = false; break; } }
      if (older && sinceRest >= 4) { rests++; sinceRest = 0; k = weekBefore(k); continue; }
      break;
    }
    return { weeks: n, rests, thisWeek };
  }

  // ------------------------------------------------------------------ the career (kept forever) and the show (8 hours)
  function career() {
    const c = store.get('career', null) || {};
    return Object.assign({ xp: 0, shows: 0, badges: {}, weeks: [], best: {}, last: null }, c);
  }
  function saveCareer(c) { store.set('career', c); }

  function freshShow() {
    return { fired: 0, delivered: 0, cues: 0, started: 0, since: 0, last: Date.now(), xp: 0, combo: 0, bestCombo: 0, clips: {}, badges: [], halfHours: 0, lastFireXp: 0, counted: false };
  }
  function qualifies(t) { return (t.fired || 0) >= 10 || (t.since && (t.last - t.since) >= 15 * 60e3) || (t.delivered || 0) >= 1; }

  /** Close a show: keep its recap, count it, start a new one. */
  function archive(t) {
    if (!t || !(t.fired || t.delivered || t.cues)) return null;
    const c = career();
    const recap = recapOf(t, c);
    c.last = recap;
    if (qualifies(t)) {
      if (!t.counted) c.shows = (c.shows || 0) + 1;
      const wk = weekKey(t.since || t.last);
      if (!c.weeks.includes(wk)) c.weeks = [...c.weeks, wk].slice(-60);
    }
    c.best = {
      fired: Math.max(c.best.fired || 0, t.fired || 0),
      combo: Math.max(c.best.combo || 0, t.bestCombo || 0),
      mins: Math.max(c.best.mins || 0, recap.mins),
    };
    saveCareer(c);
    return recap;
  }
  function recapOf(t, c = career()) {
    const mins = t.since ? Math.max(0, Math.round(((t.last || Date.now()) - t.since) / 60000)) : 0;
    const top = Object.entries(t.clips || {}).sort((a, b) => b[1] - a[1])[0] || null;
    return {
      at: t.last || Date.now(), mins, fired: t.fired || 0, delivered: t.delivered || 0, cues: t.cues || 0,
      started: t.started || 0, bestCombo: t.bestCombo || 0, xp: t.xp || 0, top: top ? { name: top[0], n: top[1] } : null,
      badges: (t.badges || []).slice(), rank: rankFor(c.xp).name, totalXp: c.xp,
    };
  }

  let show = null;
  function data() {
    if (!show) show = Object.assign(freshShow(), store.get('tonight', null) || {});
    if (Date.now() - (show.last || 0) > 8 * 3600e3) {
      archive(show);
      show = freshShow();
      store.set('tonight', show);
    }
    return show;
  }
  function persist() { store.set('tonight', show); bus.emit('change', show); }

  function addXp(n, why) {
    if (!on() || !n) return;
    const c = career();
    const before = rankFor(c.xp);
    c.xp += n;
    saveCareer(c);
    data().xp += n;
    const after = rankFor(c.xp);
    bus.emit('xp', { n, why, rank: after });
    if (after.index > before.index) celebrate({ kind: 'rank', title: 'New rank: ' + after.name, sub: `Level ${after.level}. ${after.next ? (after.next.xp - c.xp) + ' XP to ' + after.next.name + '.' : 'The top rank.'}`, mood: 'proud' });
  }
  function award(id) {
    if (!on()) return;
    const c = career();
    if (c.badges[id]) return;
    c.badges[id] = Date.now();
    saveCareer(c);
    const t = data();
    if (!t.badges.includes(id)) t.badges.push(id);
    persist();
    const b = BADGE[id];
    celebrate({ kind: 'badge', badge: id, title: 'Badge: ' + b.name, sub: b.how, mood: 'happy' });
    addXp(XP.badge, 'badge');
  }

  // ------------------------------------------------------------------ what earns what
  function live() {
    const t = data();
    if (!t.since) t.since = Date.now();
    t.last = Date.now();
    persist();
  }
  function bump(key, n = 1, info = {}) {
    const t = data();
    t[key] = (t[key] || 0) + n;
    t.last = Date.now();
    if (!t.since && key === 'fired') t.since = Date.now();
    if (key === 'fired') onFire(t, info);
    else if (key === 'delivered') { addXp(XP.delivered, 'delivered'); if (career().badges.client_hero === undefined) award('client_hero'); if (t.delivered >= 5) award('full_house'); }
    else if (key === 'cues') { addXp(XP.cue, 'cue'); if (t.cues >= 10) award('cue_caller'); }
    else if (key === 'started') { addXp(XP.started, 'started'); award('your_call'); }
    else if (key === 'saved') { addXp(XP.saved, 'saved'); award('safe_hands'); }
    // half hours live
    if (t.since) {
      const hh = Math.floor((t.last - t.since) / (30 * 60e3));
      if (hh > (t.halfHours || 0)) { addXp(XP.halfHour * (hh - (t.halfHours || 0)), 'time'); t.halfHours = hh; }
      if (t.last - t.since >= 3 * 3600e3) award('marathon');
    }
    if (!t.counted && qualifies(t)) {
      t.counted = true;
      const c = career();
      c.shows = (c.shows || 0) + 1;
      const wk = weekKey(t.since || t.last);
      if (!c.weeks.includes(wk)) c.weeks = [...c.weeks, wk].slice(-60);
      saveCareer(c);
      if (streakOf(c.weeks).weeks >= 4) award('four_weeks');
      bus.emit('streak', streakOf(c.weeks));
    }
    persist();
  }

  function onFire(t, info) {
    if (info.name) t.clips[info.name] = (t.clips[info.name] || 0) + 1;
    // timing against the local beat light (same metronome as the BPM LED)
    let beat = false;
    const b = IMM.beat && IMM.beat.error ? IMM.beat.error() : null;
    if (b !== null && b !== undefined) {
      beat = b <= 90;
      t.combo = beat ? (t.combo || 0) + 1 : 0;
      t.bestCombo = Math.max(t.bestCombo || 0, t.combo);
      if (t.combo >= 2 && on() && !settings.get('perfLock')) chip('On beat ×' + t.combo, 'beat');
      if (t.combo >= 4) award('on_the_one');
      if (t.combo >= 8) award('locked_in');
    }
    const now = Date.now();
    if (now - (t.lastFireXp || 0) >= FIRE_GAP) {
      t.lastFireXp = now;
      addXp((info.column ? XP.column : XP.fire) + (beat ? XP.onBeat : 0), 'fire');
    }
    if (t.fired === 1 || !career().badges.first_light) award('first_light');
    if (t.fired >= 50) award('fifty');
    if (t.fired >= 100) award('century');
  }

  // ------------------------------------------------------------------ feedback: chip (live tabs) and celebration (calm tabs)
  let chipEl = null, chipTimer = 0;
  function chip(text, kind = 'xp') {
    if (!on()) return;
    if (!chipEl) { chipEl = h('div.game-chip', { role: 'status', 'aria-live': 'polite' }); document.body.appendChild(chipEl); }
    chipEl.className = 'game-chip ' + kind;
    chipEl.textContent = text;
    void chipEl.offsetWidth;
    chipEl.classList.add('in');
    clearTimeout(chipTimer);
    chipTimer = setTimeout(() => chipEl && chipEl.classList.remove('in'), 1600);
  }

  const pending = [];
  function celebrate(c) {
    if (!on()) return;
    const tab = IMM.app && IMM.app.current;
    if (!tab || LIVE_TABS.has(tab) || document.querySelector('#overlay-root .overlay')) {
      pending.push(c);
      chip(c.kind === 'rank' ? c.title : c.title + '. Tap the ring to see it', c.kind);
      bus.emit('pending', pending.length);
      return;
    }
    showCelebration(c);
  }
  function flush() {
    if (!pending.length || !on()) return;
    const tab = IMM.app && IMM.app.current;
    if (LIVE_TABS.has(tab)) return;
    showCelebration(pending.shift());
    bus.emit('pending', pending.length);
  }

  function particles(n = 18) {
    const box = h('div.burst', { 'aria-hidden': 'true' });
    const colors = ['var(--xp)', 'var(--live)', 'var(--sel)', 'var(--up)', 'var(--hold)'];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.4;
      const d = 70 + Math.random() * 70;
      const p = h('i');
      p.style.setProperty('--dx', Math.round(Math.cos(a) * d) + 'px');
      p.style.setProperty('--dy', Math.round(Math.sin(a) * d) + 'px');
      p.style.setProperty('--c', colors[i % colors.length]);
      p.style.setProperty('--r', Math.round(Math.random() * 360) + 'deg');
      box.appendChild(p);
    }
    return box;
  }

  function badgeIcon(id, earned = true) {
    const b = BADGE[id] || { icon: 'spark' };
    const paths = {
      spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
      grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
      beat: 'M3 12h4l2-6 4 12 2-6h6',
      cue: 'M5 6h14M5 12h10M5 18h6',
      up: 'M12 16V5M7 10l5-5 5 5M5 19h14',
      play: 'M8 5l11 7-11 7z',
      clock: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
      save: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6',
      streak: 'M4 18h3V12H4zM10.5 18h3V8h-3zM17 18h3V4h-3z',
    };
    const el = h('span.badge-ico' + (earned ? '.on' : ''));
    el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[b.icon] || paths.spark}"/></svg>`;
    return el;
  }

  function showCelebration(c) {
    const ov = h('div.celebrate', { role: 'dialog', 'aria-label': c.title });
    const card = h('div.celebrate-card',
      particles(),
      c.kind === 'badge' ? h('div.celebrate-badge', badgeIcon(c.badge)) : null,
      IMM.imp(c.mood || 'proud', 96, { always: false }),
      h('div.celebrate-kicker', c.kind === 'rank' ? 'Rank up' : 'New badge'),
      h('div.celebrate-title', c.title.replace(/^(New rank|Badge): /, '')),
      h('p.celebrate-sub', c.sub || ''),
      h('button.btn.primary.wide', { type: 'button' }, 'Nice'));
    ov.appendChild(card);
    const close = () => { ov.classList.remove('in'); setTimeout(() => { ov.remove(); flush(); }, 220); };
    ov.addEventListener('click', (e) => { if (e.target === ov || e.target.closest('button')) close(); });
    document.body.appendChild(ov);
    requestAnimationFrame(() => ov.classList.add('in'));
    IMM.haptic('success');
    sound(c.kind === 'rank' ? 'rank' : 'badge');
  }

  // ------------------------------------------------------------------ sound: short synth chimes, off by default
  let actx = null;
  function sound(kind) {
    if (!settings.get('sounds')) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const notes = { rank: [660, 880, 1320], badge: [880, 1175], done: [990, 1320], tick: [1200] }[kind] || [880];
      const t0 = actx.currentTime + 0.01;
      notes.forEach((f, i) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = 'triangle'; o.frequency.value = f;
        const t = t0 + i * 0.09;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.12, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0008, t + 0.32);
        o.connect(g); g.connect(actx.destination);
        o.start(t); o.stop(t + 0.34);
      });
    } catch { /* no sound on this phone */ }
  }

  // ------------------------------------------------------------------ the show ring in the header
  function ring(pct, size = 34, stroke = 3.5) {
    const r = (size - stroke) / 2, c = 2 * Math.PI * r;
    const el = document.createElement('span');
    el.className = 'ring';
    el.innerHTML = `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">` +
      `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-track" stroke-width="${stroke}"/>` +
      `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-fill" stroke-width="${stroke}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - pct)).toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
    return el;
  }

  function mountMeter() {
    const bar = document.querySelector('.topbar');
    if (!bar || document.getElementById('meter')) return;
    const btn = h('button.meter#meter', { type: 'button', 'aria-label': 'Your show and rank' });
    const conn = document.getElementById('conn');
    bar.insertBefore(btn, conn);
    const paint = () => {
      btn.hidden = !on();
      if (!on()) return;
      const r = rankFor(career().xp);
      btn.replaceChildren(ring(r.pct), h('span.meter-lvl', String(r.level)), pending.length ? h('span.meter-dot') : null);
      btn.title = `${r.name} · ${r.xp} XP`;
    };
    paint();
    bus.on('xp', (e) => {
      paint();
      if (e.why !== 'badge' && on() && !settings.get('perfLock')) chip('+' + e.n + ' XP', 'xp');
      btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop');
    });
    bus.on('pending', paint);
    settings.on('gameLayer', paint);
    btn.addEventListener('click', () => { openCareer(); });
  }

  // ------------------------------------------------------------------ the career sheet
  function weekDots(weeks) {
    const set = new Set(weeks);
    let k = weekKey(Date.now());
    const keys = [];
    for (let i = 0; i < 8; i++) { keys.unshift(k); k = weekBefore(k); }
    return h('div.week-dots', keys.map((wk, i) => h('span.wd' + (set.has(wk) ? '.on' : '') + (i === 7 ? '.now' : ''), { title: 'Week of ' + wk })));
  }

  function fmtMins(m) { return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`; }

  function openCareer() {
    const c = career();
    const r = rankFor(c.xp);
    const t = data();
    const st = streakOf(c.weeks);
    const s = IMM.sheet('Your show', { tall: true, subtitle: `${r.name} · level ${r.level} · ${c.xp} XP` });
    const bar = h('div.xp-bar', h('div.xp-fill', { style: `width:${Math.round(r.pct * 100)}%` }));
    const mins = t.since ? Math.round((Date.now() - t.since) / 60000) : 0;
    s.body.append(
      h('div.career-head', ring(r.pct, 76, 7), h('div.career-rank',
        h('div.career-name', r.name),
        bar,
        h('div.dim.small', r.next ? `${r.next.xp - c.xp} XP to ${r.next.name}` : 'The top rank. Legend.'))),
      h('div.tonight',
        h('div.tn', h('div.tn-val', fmtMins(mins)), h('div.tn-label', 'Live tonight')),
        h('div.tn', h('div.tn-val.live', String(t.fired || 0)), h('div.tn-label', 'Clips fired')),
        h('div.tn', h('div.tn-val.xp', '+' + (t.xp || 0)), h('div.tn-label', 'XP tonight'))),
      h('div.streak-card',
        h('div.streak-num', String(st.weeks)),
        h('div.streak-text', h('b', st.weeks === 1 ? 'week in a row with a show' : 'weeks in a row with a show'),
          h('span.dim.small', st.thisWeek ? 'This week counts already.' : 'Play a show this week to keep it going. One quiet week is covered for you.')),
        weekDots(c.weeks)),
      h('div.cue-sub', `Badges · ${Object.keys(c.badges).length} of ${BADGES.length}`),
      h('div.badge-grid', BADGES.map((b) => h('div.badge' + (c.badges[b.id] ? '.on' : ''), badgeIcon(b.id, !!c.badges[b.id]),
        h('div.badge-name', b.name), h('div.badge-how', b.how)))),
      h('div.btn-row.mt',
        c.last ? h('button.btn', { type: 'button', onclick: () => { s.close(); openRecap(c.last); } }, 'Last show recap') : null,
        (t.fired || t.delivered || t.cues) ? h('button.btn.primary', { type: 'button', onclick: () => { s.close(); endShow(); } }, 'End show and see recap') : null),
      h('p.hint', 'XP comes from what you already do: firing on the beat, cues, client files landing, time live. Speed never earns more. Turn the whole game layer off in More, App settings.'));
    // deliver any celebrations that waited for a calm screen
    if (pending.length) setTimeout(() => { const p = pending.splice(0); bus.emit('pending', 0); p.forEach((x, i) => setTimeout(() => showCelebration(x), i * 400)); }, 250);
  }

  function endShow() {
    const t = data();
    const recap = archive(t) || recapOf(t);
    show = freshShow();
    persist();
    openRecap(recap);
  }

  // ------------------------------------------------------------------ the recap: a short story, one stat per card (peak-end rule)
  function openRecap(rc) {
    if (!rc) return;
    const cards = [];
    cards.push({ k: 'wrap', kick: 'That\'s a wrap', big: fmtMins(rc.mins), sub: 'live tonight', mood: 'proud' });
    cards.push({ k: 'fired', kick: 'You fired', big: String(rc.fired), sub: rc.fired === 1 ? 'clip' : 'clips', extra: rc.top ? `Most played: ${rc.top.name} (${rc.top.n}×)` : '' });
    if (rc.bestCombo >= 2 || rc.cues) cards.push({ k: 'beat', kick: 'Timing', big: rc.bestCombo >= 2 ? '×' + rc.bestCombo : String(rc.cues), sub: rc.bestCombo >= 2 ? 'best run on the beat' : 'cues run', extra: rc.bestCombo >= 2 && rc.cues ? `${rc.cues} cues run` : '' });
    if (rc.delivered) cards.push({ k: 'up', kick: 'Clients', big: String(rc.delivered), sub: rc.delivered === 1 ? 'client file made it to the screen' : 'client files made it to the screen', mood: 'happy' });
    cards.push({ k: 'xp', kick: 'You earned', big: '+' + rc.xp + ' XP', sub: `Rank: ${rc.rank}`, extra: `${rc.totalXp} XP in all` });
    if (rc.badges && rc.badges.length) cards.push({ k: 'badges', kick: 'New badges', badges: rc.badges });
    const st = streakOf(career().weeks);
    cards.push({ k: 'streak', kick: 'Your run', big: String(st.weeks), sub: st.weeks === 1 ? 'week with a show' : 'weeks in a row with a show', mood: 'happy', last: true });

    let i = 0;
    const ov = h('div.recap', { role: 'dialog', 'aria-label': 'Show recap' });
    const bars = h('div.recap-bars', cards.map(() => h('span')));
    const stage = h('div.recap-stage');
    const close = h('button.recap-close', { type: 'button', 'aria-label': 'Close the recap' }, '×');
    ov.append(bars, close, stage);
    const paint = () => {
      const c = cards[i];
      [...bars.children].forEach((b, j) => b.classList.toggle('on', j <= i));
      const body = h('div.recap-card.k-' + c.k,
        c.k === 'wrap' || c.last ? particles(14) : null,
        c.mood ? IMM.imp(c.mood, 92) : null,
        h('div.recap-kick', c.kick),
        c.big ? h('div.recap-big', c.big) : null,
        c.sub ? h('div.recap-sub', c.sub) : null,
        c.extra ? h('div.recap-extra', c.extra) : null,
        c.badges ? h('div.recap-badges', c.badges.map((id) => h('div.badge.on', badgeIcon(id), h('div.badge-name', (BADGE[id] || {}).name || id)))) : null,
        h('div.recap-hint', c.last ? 'Tap to close' : 'Tap for next'));
      stage.replaceChildren(body);
      IMM.haptic('tick');
      if (c.last) sound('done');
    };
    const done = () => { ov.classList.remove('in'); setTimeout(() => ov.remove(), 220); };
    stage.addEventListener('click', (e) => {
      const left = e.clientX < window.innerWidth * 0.3;
      if (left) { i = Math.max(0, i - 1); paint(); return; }
      if (i >= cards.length - 1) { done(); return; }
      i++; paint();
    });
    close.addEventListener('click', done);
    document.body.appendChild(ov);
    paint();
    requestAnimationFrame(() => ov.classList.add('in'));
  }

  // ------------------------------------------------------------------ wiring
  bus.on('change', () => {});
  const tonight = { data, bump, live, on: (fn) => bus.on('change', fn) };
  IMM.tonight = tonight;
  IMM.game = {
    RANKS, BADGES, rankFor, streakOf, weekKey, career, openCareer, openRecap, endShow, chip, flush, ring, badgeIcon, sound,
    on: (ev, fn) => bus.on(ev, fn), enabled: on, pending: () => pending.length,
    _reset() { store.set('career', null); store.set('tonight', null); show = null; },
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountMeter); else mountMeter();
})();
