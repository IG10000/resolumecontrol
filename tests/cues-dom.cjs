// Cue bar end-to-end without a real browser: loads the real app in jsdom
// against the mock Resolume and checks Resolume's state over REST.
//
//   node tests/cues-dom.cjs          (needs jsdom: npm i jsdom, or set JSDOM_PATH)
//
// Covers firing by name with and without a fade, the crossfade on a busy
// layer, fade out, column, tempo, solo, the two-tap STOP ALL, clip search and
// the sheet itself (typing, preview, Go).

const { spawn } = require('node:child_process');
const path = require('node:path');
let JSDOM;
try { ({ JSDOM } = require(process.env.JSDOM_PATH || 'jsdom')); }
catch { try { ({ JSDOM } = require(require.resolve('jsdom', { paths: [process.cwd(), path.join(__dirname, '..', 'dev'), '/home/claude/tools'] }))); } catch { console.log('  - skipped: jsdom is not installed'); process.exit(0); } }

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
  const port = 8150;
  const BASE = `http://localhost:${port}`;
  const mock = spawn(process.execPath, [path.join(ROOT, 'dev', 'mock-resolume.mjs'), '--port', String(port), '--quiet'], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => mock.stdout.once('data', r));
  const api = async (p, init) => { const r = await fetch(BASE + '/api/v1' + p, init); return r.status === 204 ? null : r.json(); };
  const comp = () => api('/composition');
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
    check(await until(() => w.IMM && w.IMM.model && w.IMM.model.comp, 8000), 'app loads and gets the composition');
    const IMM = w.IMM;
    check(!!w.document.querySelector('#view-launch .cue-btn'), 'Cue button sits in the Launch tools');

    let c = await comp();
    const name = (p) => p.value;
    const layer1 = c.layers[0];
    const filled = layer1.clips.filter((x) => x.connected.index > 0);
    const target = filled[0];
    const tName = name(target.name);

    // --- fire by name, no fade
    let cmd = IMM.cues.parse(`play ${tName} on layer 1`);
    check(cmd.ok && cmd.action === 'fire' && cmd.clip.id === target.id, `parses "play ${tName} on layer 1"`, cmd);
    await IMM.cues.run(cmd);
    check(await until(async () => (await comp()).layers[0].clips.find((x) => x.id === target.id).connected.index >= 3), 'that clip is live in Resolume');

    // --- fire with a fade on a busy layer: Resolume crossfades (layer transition)
    const second = filled[1];
    cmd = IMM.cues.parse(`${name(second.name)} on layer 1 fade in over 1 second`);
    check(cmd.ok && cmd.seconds === 1, 'parses a 1 s fade', cmd);
    const run1 = IMM.cues.run(cmd);
    check(await until(async () => (await comp()).layers[0].transition.duration.value === 1, 1500), 'busy layer: transition set to 1 s for the crossfade');
    await run1;
    check(await until(async () => (await comp()).layers[0].clips.find((x) => x.id === second.id).connected.index >= 3), 'second clip is live');
    check(await until(async () => (await comp()).layers[0].transition.duration.value === 0, 3000), 'transition time goes back to what it was');

    // --- fade in on an empty layer: master ramps up from 0
    const l2 = c.layers[1];
    const l2clip = l2.clips.find((x) => x.connected.index > 0);
    cmd = IMM.cues.parse(`${name(l2clip.name)} on layer 2 fade in over 1 second`);
    const t0 = Date.now();
    const run2 = IMM.cues.run(cmd);
    const mid = await until(async () => { const m = (await comp()).layers[1].master.value; return m > 0.05 && m < 0.95 ? m : false; }, 1500, 30);
    check(mid !== false, 'empty layer: master is part way up during the fade', mid);
    await run2;
    check(Date.now() - t0 >= 900, 'fade takes about a second');
    check(await until(async () => Math.abs((await comp()).layers[1].master.value - 1) < 0.001), 'master ends back at 100%');
    check(await until(async () => (await comp()).layers[1].clips.find((x) => x.id === l2clip.id).connected.index >= 3), 'layer 2 clip is live');

    // --- fade out a layer, then it's cleared and the master is reset
    cmd = IMM.cues.parse('fade out layer 2 over 1 second');
    check(cmd.ok && cmd.action === 'fadeOut', 'parses fade out', cmd);
    await IMM.cues.run(cmd);
    check(await until(async () => !(await comp()).layers[1].clips.some((x) => x.connected.index >= 3)), 'layer 2 is cleared after the fade');
    check(await until(async () => Math.abs((await comp()).layers[1].master.value - 1) < 0.001), 'layer 2 master is back up for the next clip');

    // --- level, solo, tempo, column, step
    await IMM.cues.run(IMM.cues.parse('layer 3 40%'));
    check(await until(async () => Math.abs((await comp()).layers[2].master.value - 0.4) < 0.001), 'layer 3 master set to 40%');
    await IMM.cues.run(IMM.cues.parse('solo layer 3'));
    check(await until(async () => (await comp()).layers[2].solo.value === true), 'solo layer 3');
    await IMM.cues.run(IMM.cues.parse('unsolo layer 3'));
    check(await until(async () => (await comp()).layers[2].solo.value === false), 'unsolo layer 3');
    await IMM.cues.run(IMM.cues.parse('bpm 140'));
    check(await until(async () => (await comp()).tempocontroller.tempo.value === 140), 'tempo set to 140');
    await IMM.cues.run(IMM.cues.parse('column 2'));
    check(await until(async () => (await comp()).columns[1].connected.index >= 3), 'column 2 fired');
    cmd = IMM.cues.parse('next on layer 1');
    await IMM.cues.run(cmd);
    check(await until(async () => (await comp()).layers[0].clips.some((x) => x.connected.index >= 3)), 'next clip on layer 1 plays');

    // --- the sheet: type, preview, Go
    IMM.cues.open();
    const sheet = () => IMM.cues.sheet;
    check(!!sheet(), 'cue sheet opens');
    const input = sheet().input;
    input.value = 'stop layer 1';
    input.dispatchEvent(new w.Event('input'));
    check(await until(() => /Stop/.test(sheet().preview.textContent)), 'preview explains the cue while typing', sheet().preview.textContent);
    sheet().go.click();
    check(await until(async () => !(await comp()).layers[0].clips.some((x) => x.connected.index >= 3)), 'Go runs it: layer 1 stopped');
    check(await until(() => !IMM.cues.sheet), 'sheet closes after a cue');

    // STOP ALL needs a second tap.
    await IMM.cues.run(IMM.cues.parse('column 3'));
    await until(async () => (await comp()).layers.some((l) => l.clips.some((x) => x.connected.index >= 3)));
    IMM.cues.open('stop all');
    await until(() => sheet() && sheet().cmd);
    sheet().go.click();
    await sleep(200);
    check((await comp()).layers.some((l) => l.clips.some((x) => x.connected.index >= 3)), 'one tap on STOP ALL does nothing yet');
    check(/Tap again/.test(sheet().go.textContent), 'button asks for a second tap');
    sheet().go.click();
    check(await until(async () => !(await comp()).layers.some((l) => l.clips.some((x) => x.connected.index >= 3))), 'second tap stops everything');

    // --- clip search
    c = await comp();
    const anyName = c.layers.flatMap((l) => l.clips).map((x) => x.name.value).find(Boolean);
    const word = anyName.split(' ')[1] || anyName.split(' ')[0];
    IMM.cues.open(word.toLowerCase() + ' visuals');
    check(await until(() => sheet() && sheet().results.querySelectorAll('.cue-hit').length > 0), `search "${word.toLowerCase()} visuals" lists clips`);
    const hitNames = [...sheet().results.querySelectorAll('.cue-hit-name')].map((e) => e.textContent);
    check(hitNames.length && hitNames.every((n) => n.toLowerCase().includes(word.toLowerCase())), 'every hit has that word', hitNames);
    sheet().results.querySelector('.cue-hit .btn.primary').click();
    check(await until(async () => (await comp()).layers.some((l) => l.clips.some((x) => x.connected.index >= 3 && x.name.value === hitNames[0]))), 'Fire on a search hit plays that clip');

    check(errors.length === 0, 'no page errors', errors.slice(0, 5));
  } catch (e) {
    failures++;
    console.log('  ✗ crashed:', e.stack || e.message);
  } finally {
    if (dom) dom.window.close();
    mock.kill();
  }
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})();
