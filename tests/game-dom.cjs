// The game layer (Afterglow) end-to-end without a real browser: loads the real
// app in jsdom against the mock Resolume, fires clips and checks that
//   - the fire reaches Resolume first, and XP never blocks it,
//   - XP, ranks, badges, the beat combo, the weekly streak and the recap work,
//   - nothing covers the clip grid on a live tab,
//   - firing faster doesn't earn more, and the whole layer switches off.
//
//   node tests/game-dom.cjs          (needs jsdom: npm i jsdom, or set JSDOM_PATH)

const { spawn } = require('node:child_process');
const path = require('node:path');
let JSDOM;
try { ({ JSDOM } = require(process.env.JSDOM_PATH || 'jsdom')); }
catch { try { ({ JSDOM } = require(require.resolve('jsdom', { paths: [process.cwd(), path.join(__dirname, '..', 'dev'), '/home/claude/tools', '/home/claude/shot-tools'] }))); } catch { console.log('  - skipped: jsdom is not installed'); process.exit(0); } }

const ROOT = path.resolve(__dirname, '..');
let failures = 0, passes = 0;
function check(cond, msg, extra) {
  if (cond) { passes++; console.log('  ✓', msg); } else { failures++; console.log('  ✗', msg, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000, step = 50) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(step); }
  return false;
}

(async () => {
  const port = 8152;
  const BASE = `http://localhost:${port}`;
  const mock = spawn(process.execPath, [path.join(ROOT, 'dev', 'mock-resolume.mjs'), '--port', String(port), '--quiet'], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => mock.stdout.once('data', r));
  const api = async (p) => { const r = await fetch(BASE + '/api/v1' + p); return r.json(); };
  const errors = [];
  let dom;
  try {
    dom = await JSDOM.fromURL(BASE + '/imminence/', {
      runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) {
        w.HTMLElement.prototype.scrollIntoView = function () {};
        w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
        if (!w.PointerEvent) w.PointerEvent = class extends w.MouseEvent {};
        w.addEventListener('error', (e) => errors.push(String(e.message || e.error)));
      },
    });
    const w = dom.window;
    w.console.error = (...a) => errors.push(a.join(' '));
    check(await until(() => w.IMM && w.IMM.model && w.IMM.model.comp && w.IMM.conn.state === 'open', 8000), 'app loads and connects');
    const IMM = w.IMM, G = IMM.game, d = w.document;
    G._reset();
    IMM.app.show('launch');

    // --- the header ring
    check(!!d.querySelector('#meter .ring') && d.querySelector('.meter-lvl').textContent === '1', 'show ring sits in the header at level 1');

    // --- a fire reaches Resolume, then counts
    const c = await api('/composition');
    const clips = c.layers[0].clips.filter((x) => x.connected.index > 0);
    const fire = (clip) => IMM.trigger(`/composition/clips/by-id/${clip.id}/connect`, true);
    check(fire(clips[0]) === true, 'fire command goes out (trigger returns at once)');
    check(await until(async () => (await api('/composition')).layers[0].clips.find((x) => x.id === clips[0].id).connected.index >= 3), 'that clip is live in Resolume');
    check(IMM.tonight.data().fired === 1, 'Tonight counts the fire');
    check(G.career().xp > 0, 'the fire earned XP', G.career().xp);
    check(!!G.career().badges.first_light, 'first fire unlocks the First light badge');

    // --- on a live tab nothing covers the grid
    check(!d.querySelector('.celebrate'), 'no celebration covers the Launch tab');
    check(G.pending() >= 1, 'the badge waits for a calm screen', G.pending());
    check(await until(() => d.querySelector('.game-chip.in'), 500), 'a small chip shows the reward instead');

    // --- speed doesn't pay: ten fast fires earn no more than one
    const before = G.career().xp;
    for (let i = 0; i < 10; i++) fire(clips[i % clips.length]);
    const fastGain = G.career().xp - before;
    check(fastGain <= 2 + 1 + 20 * 0 + 0, 'ten fires in a row inside two seconds earn at most one fire of XP', fastGain);
    check(IMM.tonight.data().fired === 11, 'but every fire is still counted', IMM.tonight.data().fired);

    // --- the beat combo counts timing
    const realBeat = IMM.beat;
    IMM.beat = { error: () => 20 };
    for (let i = 0; i < 4; i++) fire(clips[i % clips.length]);
    check(IMM.tonight.data().combo >= 4, 'four fires on the beat make a combo of 4', IMM.tonight.data().combo);
    check(!!G.career().badges.on_the_one, 'the On the one badge unlocks');
    IMM.beat = { error: () => 200 };
    fire(clips[0]);
    check(IMM.tonight.data().combo === 0, 'a fire off the beat resets the combo');
    IMM.beat = realBeat;

    // --- calm tab: the waiting celebrations play
    IMM.app.show('more');
    check(await until(() => d.querySelector('.celebrate'), 800), 'opening More plays the celebration that waited');
    d.querySelector('.celebrate button').click();
    check(!!d.querySelector('.rank-card'), 'More shows the rank card in Tonight');

    // --- a rank-up
    const C = G.career(); C.xp = 495; IMM.store.set('career', C);
    IMM.tonight.bump('delivered');
    check(G.rankFor(G.career().xp).name !== 'Opener', 'XP over a rank line moves him up', G.rankFor(G.career().xp));
    check(!!G.career().badges.client_hero, 'a delivered client file unlocks Client hero');

    // --- streak: weekly, with one quiet week covered
    const wk = (n) => G.weekKey(Date.now() - n * 7 * 864e5);
    let s = G.streakOf([wk(0), wk(1), wk(2)]);
    check(s.weeks === 3 && s.thisWeek, 'three weeks in a row make a streak of 3', s);
    s = G.streakOf([wk(1), wk(2), wk(4), wk(5), wk(6), wk(7)]);
    check(s.weeks === 6 && s.rests === 1, 'one quiet week after four shows is bridged by a rest week', s);
    s = G.streakOf([wk(2), wk(3), wk(4), wk(5)]);
    check(s.weeks === 4 && s.rests === 1, 'a quiet last week after a 4-week run keeps the streak', s);
    s = G.streakOf([wk(1), wk(2), wk(4), wk(5), wk(7), wk(8), wk(9), wk(10)]);
    check(s.weeks === 2, 'a quiet week without 4 shows before it ends the run', s);
    s = G.streakOf([wk(1), wk(3)]);
    check(s.weeks === 1, 'a gap before four weeks ends the run', s);

    // --- recap
    G.endShow();
    check(await until(() => d.querySelector('.recap .recap-card'), 800), 'End show opens the recap');
    const big = d.querySelector('.recap-big');
    check(!!big, 'the first card shows a number', big && big.textContent);
    check(IMM.tonight.data().fired === 0, 'a new show starts at zero');
    check(!!G.career().last && G.career().last.fired >= 15, 'the recap is kept as Last show', G.career().last);
    d.querySelector('.recap-close').click();

    // --- switching it off
    IMM.settings.set('gameLayer', false);
    const x0 = G.career().xp;
    IMM.app.show('launch');
    await sleep(2100);
    fire(clips[0]);
    check(G.career().xp === x0, 'with the game layer off, no XP');
    check(d.querySelector('#meter').hidden, 'and the ring hides');
    IMM.settings.set('gameLayer', true);

    // --- danger needs a hold
    IMM.app.show('more');
    await sleep(100);
    const dis = [...d.querySelectorAll('.btn.danger')].find((b) => /Disconnect all/.test(b.textContent));
    check(!!dis && dis.classList.contains('hold-arm'), 'Disconnect all is a press-and-hold button');
    dis.click();
    await sleep(50);
    check(!d.querySelector('.overlay .confirm, .overlay .dialog'), 'a plain tap does nothing');

    check(errors.length === 0, 'no page errors', errors.slice(0, 5));
  } catch (e) {
    failures++; console.log('  ✗ test crashed:', e && e.stack || e);
  } finally {
    if (dom) dom.window.close();
    mock.kill();
  }
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})();
