/* Imminence · app shell: tabs, header, tempo, boot. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { h, params, haptic, toast, sheet, Scope, model, conn, settings } = IMM;

  const views = {
    launch: { el: document.getElementById('view-launch') },
    mix: { el: document.getElementById('view-mix'), show: () => IMM.mix.show() },
    inspect: { el: document.getElementById('view-inspect'), show: () => IMM.inspect.show() },
    library: { el: document.getElementById('view-library'), show: () => IMM.library.show() },
    uploads: { el: document.getElementById('view-uploads'), show: () => IMM.uploads.show(), hide: () => IMM.uploads.hide() },
    more: { el: document.getElementById('view-more'), show: () => IMM.more.show(), hide: () => IMM.more.hide() },
  };
  const tabbar = document.getElementById('tabbar');

  const app = {
    current: 'launch',
    show(name) {
      if (!views[name]) return;
      const prev = views[app.current];
      if (prev && prev.hide && app.current !== name) prev.hide();
      app.current = name;
      for (const [k, v] of Object.entries(views)) {
        const was = v.el.hidden;
        v.el.hidden = k !== name;
        // A quick fade (opacity only) when a tab opens; never on the tab you're already on.
        if (k === name && was) { v.el.classList.remove('view-in'); void v.el.offsetWidth; v.el.classList.add('view-in'); }
      }
      for (const b of tabbar.querySelectorAll('[data-tab]')) b.classList.toggle('active', b.dataset.tab === name);
      placeMarker();
      if (views[name].show) views[name].show();
      if (IMM.game) IMM.game.flush();
      IMM.store.set('tab', name);
      if (location.hash.slice(1) !== name) history.replaceState(null, '', '#' + name);
    },
    inspect(t, go) {
      IMM.inspect.open(t);
      if (go !== false) app.show('inspect');
    },
    library(tab, target) {
      IMM.library.open(tab, target);
      app.show('library');
    },
  };
  IMM.app = app;

  // The gold marker slides under the active tab.
  const marker = tabbar.querySelector('.tab-marker');
  function placeMarker() {
    const b = tabbar.querySelector('[data-tab].active');
    if (!marker || !b) return;
    const w = Math.round(b.offsetWidth * 0.42);
    marker.style.width = w + 'px';
    marker.style.transform = `translateX(${Math.round(b.offsetLeft + (b.offsetWidth - w) / 2)}px)`;
  }
  window.addEventListener('resize', placeMarker);

  // Look settings: Booth dim, the breathing live glow.
  function applyLook() {
    document.documentElement.classList.toggle('booth-dim', !!settings.get('boothDim'));
    document.body.classList.toggle('live-glow', settings.get('liveGlow') !== false);
  }
  settings.on('boothDim', applyLook);
  settings.on('liveGlow', applyLook);
  applyLook();

  tabbar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    haptic(5);
    if (b.dataset.tab === 'library') IMM.library.resetTarget();
    app.show(b.dataset.tab);
  });

  // ------------------------------------------------------------------ connection pill
  const connBtn = document.getElementById('conn');
  const connText = connBtn.querySelector('.conn-text');
  let wasOpen = false;
  function renderConn() {
    const s = conn.state;
    connBtn.dataset.state = s;
    const p = model.product;
    if (s === 'open') connText.textContent = p ? `${p.name} ${p.major}.${p.minor}` : 'Live';
    else if (s === 'connecting') connText.textContent = wasOpen ? 'Reconnecting…' : 'Connecting…';
    else connText.textContent = 'Offline';
    document.body.classList.toggle('offline', s !== 'open');
  }
  conn.on('state', (s) => {
    if (s === 'open') { if (wasOpen) toast('Reconnected to Resolume', 'ok', 1400); wasOpen = true; }
    else if (s === 'closed' && wasOpen && !document.hidden) toast('Lost Resolume — reconnecting…', 'error', 2000);
    renderConn();
  });
  model.on('product', renderConn);
  connBtn.addEventListener('click', () => {
    if (conn.state !== 'open') { conn.reconnectNow(); toast('Reconnecting…', 'info', 1000); return; }
    const p = model.product;
    toast(p ? `${p.name} ${p.major}.${p.minor}.${p.micro} · ${IMM.HOST}` : IMM.HOST, 'info', 2200);
  });

  // ------------------------------------------------------------------ tempo in the header
  const bpmBtn = document.getElementById('bpm');
  const bpmVal = bpmBtn.querySelector('.bpm-val');
  const led = bpmBtn.querySelector('.beat-led');
  const tapBtn = document.getElementById('tap');
  let tempoScope = new Scope();
  let bpm = 0;
  let beatT0 = performance.now();

  model.on('structure', (c) => {
    tempoScope.dispose();
    tempoScope = new Scope();
    const tc = c && c.tempocontroller;
    if (tc && tc.tempo) tempoScope.add(params.watch(tc.tempo, (p) => {
      bpm = p ? Number(p.value) : 0;
      bpmVal.textContent = bpm ? bpm.toFixed(1) : '---';
      // Live clips breathe once per beat.
      if (bpm > 20) document.documentElement.style.setProperty('--beat', Math.round(60000 / bpm) + 'ms');
    }));
  });
  function tempo() { return model.comp && model.comp.tempocontroller; }
  // TAP: press/release the real tempo_tap event so Resolume measures the timing itself.
  tapBtn.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const tc = tempo();
    if (!tc || !tc.tempo_tap) return;
    params.eventDown(tc.tempo_tap.id);
    tapBtn.classList.add('down');
    beatT0 = performance.now();
    haptic(10);
  });
  const tapUp = () => { const tc = tempo(); if (tapBtn.classList.contains('down') && tc && tc.tempo_tap) params.eventUp(tc.tempo_tap.id); tapBtn.classList.remove('down'); };
  tapBtn.addEventListener('pointerup', tapUp);
  tapBtn.addEventListener('pointercancel', tapUp);
  tapBtn.addEventListener('pointerleave', tapUp);

  bpmBtn.addEventListener('click', () => {
    const tc = tempo();
    if (!tc || !tc.tempo) return;
    const s = sheet('Tempo', { subtitle: 'Beat light is a visual guide; it re-aligns when you TAP or RESYNC here.' });
    s.body.appendChild(IMM.tempoPanel(s.scope, tc));
    s.body.addEventListener('pointerdown', (e) => { if (e.target.closest('.tap-big') || /RESYNC/.test(e.target.textContent || '')) beatT0 = performance.now(); });
  });

  // How far (in ms) right now is from the nearest beat of the local metronome,
  // or null when there's no tempo. The game layer uses it for the beat combo.
  IMM.beat = {
    error() {
      if (!(bpm > 20) || conn.state !== 'open') return null;
      const period = 60000 / bpm;
      const ph = ((performance.now() - beatT0) % period) / period;
      return Math.min(ph, 1 - ph) * period;
    },
  };

  // Beat light: a local metronome at the current BPM.
  function beatLoop(t) {
    if (settings.get('beatLed') && bpm > 0 && conn.state === 'open') {
      const period = 60000 / bpm;
      const ph = ((t - beatT0) % period) / period;
      const beat = Math.floor((t - beatT0) / period) % 4;
      led.style.opacity = ph < 0.18 ? '1' : '0.15';
      led.classList.toggle('downbeat', beat === 0);
    } else led.style.opacity = '0';
    requestAnimationFrame(beatLoop);
  }
  requestAnimationFrame(beatLoop);

  // ------------------------------------------------------------------ lifecycle
  document.addEventListener('visibilitychange', () => {
    // Phones suspend sockets in the background; reconnect as soon as we're visible.
    if (!document.hidden && conn.state !== 'open') conn.reconnectNow();
  });
  window.addEventListener('online', () => { if (conn.state !== 'open') conn.reconnectNow(); });
  // Stop iOS pinch zoom (double-tap zoom is off via CSS touch-action: manipulation).
  document.addEventListener('gesturestart', (e) => e.preventDefault());

  // Keyboard shortcuts for laptops/tablets with keyboards.
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input,textarea,select')) return;
    const keys = { 1: 'launch', 2: 'mix', 3: 'inspect', 4: 'library', 5: 'uploads', 6: 'more' };
    if (keys[e.key]) { app.show(keys[e.key]); return; }
    if (e.key === 't' || e.key === 'T') { tapBtn.dispatchEvent(new PointerEvent('pointerdown', { button: 0 })); setTimeout(tapUp, 50); }
  });

  document.body.classList.toggle('perf-lock', !!settings.get('perfLock'));
  settings.on('perfLock', (v) => document.body.classList.toggle('perf-lock', !!v));
  renderConn();
  conn.open();
  // A link to #uploads (or any tab) opens that tab.
  const fromHash = () => location.hash.slice(1);
  window.addEventListener('hashchange', () => { if (views[fromHash()] && fromHash() !== app.current) app.show(fromHash()); });
  app.show(views[fromHash()] ? fromHash() : IMM.store.get('tab', 'launch'));
})();
