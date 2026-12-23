/* Imminence · MORE view: output preview, composition actions, structure, decks, settings. */
(function () {
  'use strict';
  const IMM = window.IMM;
  const { h, clear, params, haptic, toast, menu, confirmDialog, promptDialog, Scope, model, ui, settings, api, conn } = IMM;
  const ops = model.ops;

  const root = document.getElementById('view-more');
  let scope = new Scope();
  let preview = null; // { timer, img }

  function build() {
    stopPreview();
    scope.dispose();
    scope = new Scope();
    clear(root);
    const wrap = h('div.stack');
    const c = model.comp;
    const locked = settings.get('perfLock');

    // ---- tonight: a small tally of the show
    {
      const s = ui.section('Tonight', 'more.tonight');
      const t = IMM.tonight.data();
      const mins = t.since ? Math.max(0, Math.round((Date.now() - t.since) / 60000)) : 0;
      const live = mins >= 60 ? `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m` : `${mins}m`;
      const G = IMM.game;
      if (G && G.enabled()) {
        const c = G.career();
        const r = G.rankFor(c.xp);
        const st = G.streakOf(c.weeks);
        const head = h('button.rank-card', { type: 'button', onclick: () => G.openCareer() },
          G.ring(r.pct, 58, 6),
          h('div.rank-card-text', h('div.rank-card-name', r.name), h('div.dim.small', `Level ${r.level} · ${c.xp} XP${r.next ? ` · ${r.next.xp - c.xp} to ${r.next.name}` : ''}`)),
          h('div.rank-card-streak', h('b', String(st.weeks)), h('span', st.weeks === 1 ? 'week' : 'weeks')));
        s.body.appendChild(head);
      }
      s.body.appendChild(h('div.tonight',
        h('div.tn', h('div.tn-val', live), h('div.tn-label', 'Live')),
        h('div.tn', h('div.tn-val.live', String(t.fired || 0)), h('div.tn-label', 'Clips fired')),
        h('div.tn', h('div.tn-val.up', String(t.delivered || 0)), h('div.tn-label', 'Uploads in'))));
      if (G && G.enabled()) s.body.appendChild(h('div.btn-row',
        h('button.btn', { type: 'button', onclick: () => G.openCareer() }, 'Badges and streak'),
        (t.fired || t.delivered || t.cues) ? h('button.btn.primary', { type: 'button', onclick: () => G.endShow() }, 'End show and see recap') : null));
      s.body.appendChild(h('p.hint', 'A show ends by itself after 8 hours without use. End it yourself to see the recap straight away.'));
      wrap.appendChild(s.card);
    }

    // ---- output preview
    {
      const s = ui.section('Output preview', 'more.preview');
      if (model.caps.monitors === false) {
        s.body.appendChild(h('p.dim', 'Live output snapshots need a newer Resolume webserver (the /composition/monitors API). Everything else works.'));
      } else {
        const img = h('img.preview-img', { alt: 'Resolume output' });
        const sel = h('select.select');
        const btn = h('button.btn.primary', { type: 'button' }, 'Start preview');
        const fps = h('select.select.sm', [1, 2, 4, 8, 12].map((n) => h('option', { value: n, selected: n === settings.get('previewFps') }, `${n} fps`)));
        fps.addEventListener('change', () => { settings.set('previewFps', Number(fps.value)); if (preview) startPreview(img, sel.value); });
        btn.addEventListener('click', () => {
          if (preview) { stopPreview(); btn.textContent = 'Start preview'; return; }
          startPreview(img, sel.value);
          btn.textContent = 'Stop preview';
        });
        api.get('/composition/monitors', { quiet: true }).then((list) => {
          clear(sel);
          for (const m of list || []) sel.appendChild(h('option', { value: m.id }, m.name));
          model.caps.monitors = true;
        }).catch(() => { s.body.replaceChildren(h('p.dim', 'Output snapshots aren\'t available in this Resolume version.')); model.caps.monitors = false; });
        sel.addEventListener('change', () => { if (preview) startPreview(img, sel.value); });
        s.body.append(h('div.preview-box', img), h('div.btn-row', sel, fps, btn), h('p.hint', 'Snapshots cost the Resolume computer some GPU time — keep the rate low during a show.'));
      }
      wrap.appendChild(s.card);
    }

    // ---- composition
    if (c) {
      const s = ui.section('Composition', 'more.comp');
      const name = h('div.big-title', model.comp && c.name ? (params.get(c.name.id) || c.name).value : '');
      scope.add(params.watch(c.name, (p) => { name.textContent = p ? p.value : ''; }));
      s.body.appendChild(name);
      s.body.appendChild(h('div.btn-grid',
        h('button.btn', { type: 'button', onclick: () => run(ops.undo(), (r) => `Undone ${r || ''}`) }, '↶ Undo'),
        h('button.btn', { type: 'button', onclick: () => run(ops.redo(), (r) => `Redone ${r || ''}`) }, '↷ Redo'),
        h('button.btn.primary', { type: 'button', onclick: () => ops.save().then(() => { IMM.celebrate('Show saved', 'proud'); IMM.tonight.bump('saved'); }).catch((e) => toast(e.message || String(e), 'error', 3500)) }, 'Save'),
        !locked && h('button.btn', { type: 'button', onclick: saveAs }, 'Save as…'),
        !locked && h('button.btn', { type: 'button', onclick: openComp }, 'Open…')));
      wrap.appendChild(s.card);
    }

    // ---- danger: everything that stops the show or throws work away lives here, apart
    {
      const s = ui.section('Danger', 'more.danger', { open: false });
      s.card.classList.add('danger-zone');
      s.body.append(
        h('p.hint', 'These stop what\'s on screen or throw work away. Press and hold until the ring fills, then confirm.'),
        h('div.btn-grid',
          IMM.holdToArm(h('button.btn.danger', { type: 'button' }, 'Hold: Disconnect all'), disconnectAll),
          !locked && IMM.holdToArm(h('button.btn.danger', { type: 'button' }, 'Hold: New (blank)'), newComp)),
        locked ? h('p.dim.small', 'Performance lock is on, so New is hidden.') : null);
      wrap.appendChild(s.card);
    }

    // ---- structure
    if (c && !locked) {
      const s = ui.section('Layout', 'more.layout');
      s.body.appendChild(h('p.dim', `${(c.layers || []).length} layers · ${(c.columns || []).length} columns · ${(c.layergroups || []).length} groups · ${(c.decks || []).length} decks`));
      s.body.appendChild(h('div.btn-grid',
        h('button.btn', { type: 'button', onclick: () => run(ops.addLayer(), () => 'Layer added') }, '+ Layer'),
        h('button.btn', { type: 'button', onclick: () => run(ops.addColumn(), () => 'Column added') }, '+ Column'),
        h('button.btn', { type: 'button', onclick: () => run(ops.addDeck(), () => 'Deck added') }, '+ Deck'),
        h('button.btn', { type: 'button', onclick: () => run(ops.addGroup(model.selection.layer), () => 'Group added') }, '+ Group'),
        h('button.btn', { type: 'button', onclick: growTo }, 'Grow to…')));
      wrap.appendChild(s.card);

      const d = ui.section('Decks', 'more.decks', { open: false });
      for (const deck of c.decks || []) {
        const nm = h('span.lib-name', model.deckName(deck));
        const item = h('div.lib-item', h('div.lib-item-main', nm, h('div.lib-desc', deck.closed ? 'Closed' : '')));
        scope.add(params.watch(deck.selected, (p) => item.classList.toggle('on', !!(p && p.value))));
        item.addEventListener('click', () => menu(model.deckName(deck), [
          !deck.closed && { label: 'Switch to deck', action: () => ops.deckSelect(deck) },
          deck.closed && { label: 'Open deck', action: () => ops.openDeck(deck) },
          !deck.closed && { label: 'Close deck', action: () => ops.closeDeck(deck) },
          { label: 'Rename…', action: async () => { const n = await promptDialog('Deck name', model.deckName(deck)); if (n !== null) params.set(deck.name.id, n); } },
          { label: 'Duplicate', action: () => ops.duplicateDeck(deck) },
          { label: 'Remove deck', danger: true, action: () => ops.removeDeck(deck) },
        ]));
        d.body.appendChild(item);
      }
      wrap.appendChild(d.card);
    }

    // ---- client uploads
    {
      const s = ui.section('Client uploads', 'more.drop', { open: false });
      if (IMM.uploads && IMM.uploads.viaHelper) {
        s.body.append(
          h('p.hint', 'Clients\' files land, not playing, in the UPLOADS columns. Everything about them is in the Uploads tab.'),
          h('div.btn-row', h('button.btn.primary', { type: 'button', onclick: () => IMM.app.show('uploads') }, 'Open Uploads')));
      } else {
        const url = `http://${location.hostname}:8090/vj/`;
        s.body.append(
          h('p.hint', 'This copy was opened from Resolume\'s own webserver. For client uploads, start Imminence on the Resolume computer and open the full app:'),
          h('div.btn-row', h('a.btn.primary', { href: url }, 'Open the full app')),
          h('p.dim', url));
      }
      wrap.appendChild(s.card);
    }

    // ---- app settings
    {
      const s = ui.section('App settings', 'more.settings');
      const opt = (label, key, choices, sub) => {
        const seg = h('div.seg');
        for (const [v, l] of choices) {
          const b = h('button.seg-btn' + (settings.get(key) === v ? '.on' : ''), { type: 'button' }, l);
          b.addEventListener('click', () => { settings.set(key, v); for (const x of seg.children) x.classList.toggle('on', x === b); haptic(); });
          seg.appendChild(b);
        }
        return h('div.setting', h('div.setting-text', h('div', label), sub ? h('div.dim.small', sub) : null), seg);
      };
      const onoff = (label, key, sub) => opt(label, key, [[true, 'On'], [false, 'Off']], sub);
      s.body.append(
        opt('Clip trigger', 'triggerMode', [['tap', 'On release'], ['instant', 'On touch']], 'On release is scroll-safe. On touch fires instantly and supports Piano (hold) clips — but don\'t scroll the grid by dragging clips.'),
        opt('Fader feel', 'faderMode', [['relative', 'Relative'], ['absolute', 'Jump']], 'Relative never jumps when you touch a fader. Drag away vertically for fine control. Double-tap resets.'),
        onoff('Clip names in grid', 'showNames'),
        onoff('Inspector follows selection', 'followSelection', 'Selecting in Resolume (or here) switches the Inspect tab.'),
        onoff('Vibrate on press', 'haptics', 'A tick on fire and cue, a double pulse when something lands. Works on Android; on iPhone it tries a system tick, which may not work in every iOS version.'),
        onoff('Game layer', 'gameLayer', 'XP, ranks, badges, the weekly streak and the show recap. Never slows a fire. Off hides all of it.'),
        onoff('Sounds', 'sounds', 'Short chimes for rank-ups, badges and the recap only. Off by default, because the phone sits in a venue.'),
        onoff('BPM beat light', 'beatLed'),
        onoff('Live glow on the beat', 'liveGlow', 'Live clips breathe once per beat.'),
        onoff('Booth dim', 'boothDim', 'Lowers the whole screen\'s brightness for very dark rooms.'),
        onoff('Imp', 'mascot', 'The little LED mascot. It cheers rank-ups, badges and the recap, and never shows during errors.'),
        onoff('Confirm destructive actions', 'confirmDanger'),
        onoff('Performance lock', 'perfLock', 'Hides every delete/clear/load action so nothing can be wrecked mid-show. Also toggled by holding the lock in Launch.'),
      );
      s.body.appendChild(h('div.btn-row',
        h('button.btn', { type: 'button', onclick: () => { IMM.store.set('effectOffsetBase', null); toast('Effect calibration reset', 'ok'); } }, 'Reset effect calibration'),
        h('button.btn', { type: 'button', onclick: () => { settings.reset(); toast('Settings reset', 'ok'); build(); } }, 'Reset settings')));
      wrap.appendChild(s.card);
    }

    // ---- connection
    {
      const s = ui.section('Connection', 'more.conn', { open: false });
      const p = model.product;
      const info = h('div.kv',
        h('span', 'Resolume'), h('b', p ? `${p.name} ${p.major}.${p.minor}.${p.micro}${p.revision ? ' rev ' + p.revision : ''}` : '—'),
        h('span', 'Address'), h('b', IMM.HOST),
        h('span', 'Status'), h('b', conn.state === 'open' ? 'Connected' : conn.state));
      s.body.appendChild(info);
      s.body.appendChild(h('div.btn-row',
        h('button.btn', { type: 'button', onclick: () => { conn.reconnectNow(); toast('Reconnecting…'); } }, 'Reconnect now'),
        h('button.btn', { type: 'button', onclick: hostOverride }, 'Resolume address…')));
      s.body.appendChild(h('p.hint', 'Tip: add this page to your home screen for a full-screen app. Turn off auto-lock on the phone during a show.'));
      wrap.appendChild(s.card);
    }

    wrap.appendChild(h('div.about',
      IMM.lockup(),
      h('div.dim.small', 'Resolume control surface · v2.0 Afterglow')));
    root.appendChild(wrap);
  }

  function run(promise, okMsg) {
    return promise.then((r) => toast(typeof okMsg === 'function' ? okMsg(r) : okMsg, 'ok', 1400))
      .catch((e) => toast(e.status === 412 ? (e.body || 'Nothing to do') : (e.message || String(e)), 'error', 3500));
  }

  async function saveAs() {
    const p = await promptDialog('Save composition as', '', { placeholder: 'C:\\Users\\VJ\\Documents\\Resolume Arena\\Compositions\\show.avc', hint: 'Full path on the Resolume computer, ending in .avc' });
    if (p) run(ops.save(IMM.toFileUrl(p)), 'Saved');
  }
  async function openComp() {
    const p = await promptDialog('Open composition', '', { placeholder: 'C:\\Users\\VJ\\Documents\\Resolume Arena\\Compositions\\show.avc', hint: 'Unsaved changes in the current composition are lost.' });
    if (p) run(ops.openComposition(IMM.toFileUrl(p)), 'Opening composition…');
  }
  async function disconnectAll() {
    const ok = await confirmDialog('Disconnect every clip?', 'Everything on screen stops. Output goes black until you fire something.', 'Disconnect all');
    if (!ok) return;
    ops.disconnectAll(); haptic(20); toast('All clips disconnected', 'ok');
  }
  async function newComp() {
    const ok = await confirmDialog('Start a blank composition?', 'Throws away any unsaved changes in Resolume. Output goes black.', 'Yes, new composition');
    if (ok) run(ops.newComposition(), 'New composition');
  }
  async function growTo() {
    const s = await promptDialog('Grow to columns × layers', `${(model.comp.columns || []).length}x${(model.comp.layers || []).length}`, { hint: 'For example 16x6. Never removes anything.' });
    if (!s) return;
    const m = s.match(/(\d+)\s*[x×*, ]\s*(\d+)/i);
    if (!m) { toast('Use the form 16x6', 'error'); return; }
    run(ops.growTo(parseInt(m[1], 10), parseInt(m[2], 10)), 'Grown');
  }
  async function hostOverride() {
    const cur = IMM.store.get('hostOverride', '');
    const v = await promptDialog('Resolume address', cur, { placeholder: '192.168.1.20:8080', hint: 'Leave empty to use the address this page was opened from (normal). Only needed if the app is hosted somewhere else.' });
    if (v === null) return;
    IMM.store.set('hostOverride', v.trim());
    location.reload();
  }

  function startPreview(img, id) {
    stopPreview();
    const ms = Math.round(1000 / (settings.get('previewFps') || 4));
    let busy = false;
    const tick = () => {
      if (busy || document.hidden) return;
      busy = true;
      const next = new Image();
      next.onload = () => { img.src = next.src; busy = false; };
      next.onerror = () => { busy = false; };
      next.src = api.url(`/composition/monitors/${id}/snapshot.jpg?t=${Date.now()}`);
    };
    preview = { timer: setInterval(tick, ms) };
    tick();
  }
  function stopPreview() { if (preview) { clearInterval(preview.timer); preview = null; } }

  // Don't rebuild (and kill a running preview) on structural changes; just refresh when idle.
  model.on('structure', () => { if (IMM.app && IMM.app.current === 'more' && !preview) build(); });
  IMM.more = { show: build, hide: stopPreview };
})();
