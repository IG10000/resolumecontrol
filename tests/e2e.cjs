// End-to-end test: drives the Imminence controller in a phone-sized browser
// against the mock Resolume server and checks Resolume's state over the REST API.
//
//   cd dev && npm install && npm test
//
// Runs twice: once with the mock treating effect offsets as 0-based and once as
// 1-based, to prove the app's self-calibration works either way.

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(require.resolve('playwright', { paths: [process.cwd(), '/usr/lib/node_modules', '/usr/local/lib/node_modules'] })); }
const { chromium, devices } = playwright;

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

let failures = 0;
function check(cond, msg) {
  if (cond) console.log('  ✓', msg);
  else { failures++; console.log('  ✗', msg); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000, step = 50) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(step); }
  return false;
}

function startMock(port, base) {
  const p = spawn(process.execPath, [path.join(ROOT, 'dev', 'mock-resolume.mjs'), '--port', String(port), '--effect-base', String(base), '--quiet'], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve) => p.stdout.once('data', () => resolve(p)));
}

async function run(base) {
  const port = 8130 + base;
  const BASE = `http://localhost:${port}`;
  console.log(`\n=== effect offset base ${base} ===`);
  const mock = await startMock(port, base);
  const api = async (p, init) => { const r = await fetch(BASE + '/api/v1' + p, init); return r.status === 204 ? null : r.json(); };
  const comp = () => api('/composition');

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // 404s are expected while the app probes which effect offset Resolume uses.
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const notFound = [];
  page.on('response', (r) => { if (r.status() === 404 && !/\/effects\/(video|audio)\/(move\/)?\d+$/.test(r.url())) notFound.push(r.url()); });
  const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${base}-${name}.png`) });
  const longPress = async (loc, ms = 650) => {
    const b = await loc.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await sleep(ms);
    await page.mouse.up();
  };

  try {
    await page.goto(BASE + '/imminence/');
    await page.waitForSelector('.clip:not(.empty)');
    let c = await comp();
    const layers = c.layers.length, cols = c.columns.length;
    check(await page.locator('.cell.clip').count() === layers * cols, `grid shows ${layers}×${cols} clip slots`);
    check(await page.locator('#conn[data-state="open"]').count() === 1, 'connected indicator is live');

    // --- trigger a clip
    const l1 = c.layers[0];
    const target = l1.clips.find((x) => x.connected.index > 0);
    await page.locator(`[data-clip="${target.id}"]`).click();
    check(await until(async () => (await comp()).layers[0].clips.find((x) => x.id === target.id).connected.index >= 3), 'tapping a clip connects it in Resolume');
    check(await until(() => page.locator(`[data-clip="${target.id}"].live`).count()), 'clip shows LIVE in the grid');
    await sleep(400);
    check(await until(async () => parseFloat(await page.locator(`[data-clip="${target.id}"] .clip-prog-fill`).evaluate((e) => e.style.width)) > 0), 'live clip shows a moving playhead');
    await shot('01-live-clip');

    // --- column trigger
    await page.locator(`[data-col="${c.columns[1].id}"]`).click();
    check(await until(async () => { const cc = await comp(); return cc.layers.filter((l) => l.clips[1].connected.index >= 3).length >= 2; }), 'column trigger connects the column\'s clips');

    // --- clear layer 1 via its ✕
    await page.locator(`[data-layer="${l1.id}"] .lh-btn.clear`).click();
    check(await until(async () => (await comp()).layers[0].clips.every((x) => x.connected.index < 3)), 'layer ✕ clears the layer');

    // --- STOP ALL needs two taps
    await page.locator('.kill').click();
    await sleep(150);
    let anyLive = (await comp()).layers.some((l) => l.clips.some((x) => x.connected.index >= 3));
    check(anyLive, 'first STOP ALL tap only arms it');
    await page.locator('.kill').click();
    check(await until(async () => !(await comp()).layers.some((l) => l.clips.some((x) => x.connected.index >= 3))), 'second tap disconnects everything');

    // --- deck switching
    await page.locator('.chip', { hasText: 'Walk-in' }).click();
    check(await until(async () => (await page.locator('.cell.layerhead').count()) === 3), 'switching deck rebuilds the grid with that deck\'s layers');
    await page.locator('.chip', { hasText: 'Main Show' }).click();
    check(await until(async () => (await page.locator('.cell.layerhead').count()) === layers), 'switching back restores the main deck');

    // --- mix: master fader drag
    await page.locator('[data-tab="mix"]').click();
    const masterId = c.master.id;
    const track = page.locator(`.fader[data-param="${masterId}"] .fader-track`);
    const tb = await track.boundingBox();
    await page.mouse.move(tb.x + tb.width * 0.8, tb.y + tb.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(tb.x + tb.width * (0.8 - i * 0.05), tb.y + tb.height / 2);
    await page.mouse.up();
    check(await until(async () => (await comp()).master.value < 0.75), 'dragging the master fader lowers composition master');
    const relVal = (await comp()).master.value;
    check(relVal > 0.4, `relative fader did not jump to the finger (now ${relVal.toFixed(2)})`);
    await shot('02-mix');

    // --- layer bypass from mix strip
    const l2 = c.layers[1];
    await page.locator(`.strip[data-layer="${l2.id}"] .toggle`, { hasText: 'B' }).click();
    check(await until(async () => (await comp()).layers[1].bypassed.value === true), 'layer bypass toggles');
    await page.locator(`.strip[data-layer="${l2.id}"] .toggle`, { hasText: 'B' }).click();

    // --- tap tempo (4 taps at 500 ms ≈ 120 BPM)
    // Tap inside the page with precise 500 ms spacing (Playwright clicks add latency).
    await page.evaluate(() => new Promise((done) => {
      const tap = document.getElementById('tap');
      let n = 0;
      const fire = () => {
        tap.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        tap.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        if (++n < 4) setTimeout(fire, 500); else done();
      };
      fire();
    }));
    check(await until(async () => Math.abs((await comp()).tempocontroller.tempo.value - 120) < 6), `tap tempo sets ~120 BPM (got ${(await comp()).tempocontroller.tempo.value})`);
    check(await until(async () => /^1[12]\d\./.test(await page.locator('.bpm-val').textContent())), 'header BPM display follows');

    // --- edit mode: select clip, inspect
    await page.locator('[data-tab="launch"]').click();
    await page.locator('[data-mode="edit"]').click();
    c = await comp();
    const editClip = c.layers[1].clips.find((x) => x.connected.index > 0);
    await page.locator(`[data-clip="${editClip.id}"]`).click();
    check(await until(async () => (await comp()).layers[1].clips.find((x) => x.id === editClip.id).selected.value), 'edit-mode tap selects the clip in Resolume');
    check(await until(() => page.locator('#view-inspect:not([hidden]) .hero-thumb').count()), 'edit-mode tap opens the clip inspector');
    check((await comp()).layers[1].clips.find((x) => x.id === editClip.id).connected.index < 3, 'edit-mode tap does not trigger the clip');
    await shot('03-inspect-clip');

    // --- add effects via library
    const fxCount = () => comp().then((cc) => cc.layers[1].clips.find((x) => x.id === editClip.id).video.effects);
    await page.locator('.card-head', { hasText: 'Video effects' }).scrollIntoViewIfNeeded();
    await page.locator('button', { hasText: '+ Add video effect' }).click();
    await page.waitForSelector('#view-library:not([hidden])');
    check(/Clip ·/.test(await page.locator('.lib-target-name').textContent()), 'library targets the inspected clip');
    await page.locator('.lib-item', { hasText: 'Blur' }).first().click();
    check(await until(async () => (await fxCount()).length === 2), 'tapping Blur adds it to the clip');
    await page.locator('.lib-item', { hasText: 'Mirror' }).first().click();
    check(await until(async () => (await fxCount()).length === 3), 'tapping Mirror adds a second effect');
    await shot('04-library');

    // --- move Mirror up, above Blur
    await page.locator('[data-tab="inspect"]').click();
    await page.waitForSelector('.fx');
    let fx = await fxCount();
    const mirror = fx.find((e) => e.name === 'Mirror');
    await page.locator(`.fx[data-effect="${mirror.id}"] .btn.ghost`).click();
    await page.locator('.menu-item', { hasText: 'Move up' }).click();
    check(await until(async () => (await fxCount()).map((e) => e.name).join(',') === 'Transform,Mirror,Blur'), 'move up reorders the effect chain');

    // --- remove Blur (calibrates offset base)
    fx = await fxCount();
    const blur = fx.find((e) => e.name === 'Blur');
    await page.waitForSelector(`.fx[data-effect="${blur.id}"]`);
    await page.locator(`.fx[data-effect="${blur.id}"] .btn.ghost`).click();
    await page.locator('.menu-item', { hasText: 'Remove effect' }).click();
    await page.locator('.btn.danger', { hasText: 'Do it' }).click();
    check(await until(async () => (await fxCount()).map((e) => e.name).join(',') === 'Transform,Mirror', 5000), 'removing Blur removes exactly Blur');
    const stored = await page.evaluate(() => localStorage.getItem('imm.effectOffsetBase'));
    check(stored === String(base), `effect offset base calibrated to ${base} (stored ${stored})`);

    // --- edit an effect parameter
    await page.waitForSelector(`.fx[data-effect="${mirror.id}"]`);
    await page.locator(`.fx[data-effect="${mirror.id}"] .fx-name`).click();
    const mirrorEnabled = (await fxCount()).find((e) => e.name === 'Mirror').params.Enabled;
    await page.locator(`.fx[data-effect="${mirror.id}"] .toggle[data-param="${mirrorEnabled.id}"]`).click();
    check(await until(async () => (await fxCount()).find((e) => e.name === 'Mirror').params.Enabled.value === false), 'effect parameter toggles in Resolume');

    // --- load a source into an empty slot
    await page.locator('[data-tab="launch"]').click();
    await page.locator('[data-mode="play"]').click();
    c = await comp();
    const emptyClip = c.layers[0].clips.find((x) => x.connected.index === 0);
    await longPress(page.locator(`[data-clip="${emptyClip.id}"]`));
    await page.locator('.menu-item', { hasText: 'Load source' }).click();
    await page.waitForSelector('#view-library:not([hidden])');
    await page.locator('.lib-item', { hasText: 'Checkered' }).first().click();
    check(await until(async () => (await comp()).layers[0].clips.find((x) => x.id === emptyClip.id).connected.index > 0), 'source loads into the empty clip');
    await page.locator('[data-tab="launch"]').click();
    check(await until(async () => (await page.locator(`[data-clip="${emptyClip.id}"]`).getAttribute('class')).indexOf('empty') < 0), 'grid shows the newly loaded clip');

    // --- connection loss & recovery
    await fetch(BASE + '/__mock/drop');
    check(await until(() => page.locator('#conn:not([data-state="open"])').count(), 2000), 'app notices the dropped connection');
    check(await until(() => page.locator('#conn[data-state="open"]').count(), 6000), 'app reconnects by itself');
    const t2 = (await comp()).layers[1].clips.find((x) => x.connected.index > 0 && x.id !== editClip.id);
    await page.locator(`[data-clip="${t2.id}"]`).click();
    check(await until(async () => (await comp()).layers[1].clips.find((x) => x.id === t2.id).connected.index >= 3), 'triggering works after reconnect');
    check(await until(() => page.locator(`[data-clip="${t2.id}"].live`).count()), 'live state is re-subscribed after reconnect');

    // --- performance lock
    await longPress(page.locator('.launch-tools .btn.icon'));
    check(await until(() => page.evaluate(() => document.body.classList.contains('perf-lock'))), 'holding the lock enables performance lock');
    await longPress(page.locator(`[data-layer="${l1.id}"] .lh-top`));
    check((await page.locator('.menu-item', { hasText: 'Delete layer' }).count()) === 0, 'locked: layer menu hides Delete layer');
    check((await page.locator('.menu-item', { hasText: 'Clear layer' }).count()) === 1, 'locked: show actions still available');
    await page.locator('.sheet-close').click();
    await sleep(300);
    await longPress(page.locator('.launch-tools .btn.icon'));

    // --- landscape & tablet screenshots
    await page.setViewportSize({ width: 844, height: 390 });
    await sleep(300);
    await shot('05-landscape');
    check(notFound.length === 0, 'no unexpected 404s' + (notFound.length ? ': ' + notFound.slice(0, 3).join(' | ') : ''));
    check(errors.length === 0, 'no JavaScript errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
  } catch (e) {
    failures++;
    console.log('  ✗ crashed:', e.message);
    await shot('crash');
  } finally {
    await browser.close();
    mock.kill();
  }
}

(async () => {
  await run(0);
  await run(1);
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
})();
