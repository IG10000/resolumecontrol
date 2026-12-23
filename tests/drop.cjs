// End-to-end test for Imminence Drop against the mock Resolume server.
//
//   cd dev && npm run test:drop
//
// Needs FFmpeg + ffprobe on PATH (any recent build; DXV is only checked as
// arguments, since most builds here can't encode it). The browser part runs
// when Playwright and its Chromium are installed, and is skipped otherwise.

const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const MOCK_PORT = 8150, DROP_PORT = 8195, PIN = '424242';
const M = `http://localhost:${MOCK_PORT}`, D = `http://localhost:${DROP_PORT}`;
const API = M + '/api/v1';

let failures = 0;
const check = (cond, msg) => { if (cond) console.log('  ✓', msg); else { failures++; console.log('  ✗', msg); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, step = 100) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(step); }
  return false;
}
const json = async (url, init) => { const r = await fetch(url, init); const t = await r.text(); try { return { status: r.status, body: JSON.parse(t), headers: r.headers }; } catch { return { status: r.status, body: t, headers: r.headers }; } };

function start(script, args) {
  const p = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve) => p.stdout.once('data', () => resolve(p)));
}

function makeMedia(dir) {
  const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a]);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:d=3:r=25', '-f', 'lavfi', '-i', 'sine=d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(dir, 'Promo Video.mp4'));
  ff('-f', 'lavfi', '-i', 'color=c=red@0.5:s=320x240:d=2,format=yuva420p', '-c:v', 'qtrle', path.join(dir, 'logo-alpha.mov'));
  ff('-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=1,format=rgba', '-c:v', 'qtrle', path.join(dir, 'solid-4444.mov')); // alpha channel, but fully solid
  ff('-f', 'lavfi', '-i', 'testsrc=s=800x600:d=1', '-frames:v', '1', path.join(dir, 'poster.png'));
  ff('-f', 'lavfi', '-i', 'sine=d=2', '-c:a', 'libmp3lame', path.join(dir, 'jingle.mp3'));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not media');
  fs.writeFileSync(path.join(dir, 'playlist.m3u8'), '#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n');
}

// ------------------------------------------------------------------ unit checks
async function unit() {
  console.log('\n=== unit ===');
  const screens = await import(path.join(ROOT, 'drop/lib/screens.mjs'));
  const media = await import(path.join(ROOT, 'drop/lib/media.mjs'));
  const resolume = await import(path.join(ROOT, 'drop/lib/resolume.mjs'));
  const setup = screens.parseScreenSetup(fs.readFileSync(path.join(__dirname, 'fixtures/drop-screens.xml'), 'utf8'));
  const [left, right] = setup.screens;
  check(setup.comp.w === 1920 && setup.comp.h === 1080, 'screen map: composition size read');
  check(setup.screens.length === 2 && left.name === 'LED Left' && right.name === 'LED Right', 'screen map: both screens read by name');
  check(JSON.stringify(right.region) === '{"x":960,"y":140,"w":960,"h":900}', 'screen map: LED Right area is 960x900 at 960,140 (float noise removed)');
  check(right.slices.length === 2, 'screen map: DMX slice skipped');
  check(right.suggestedLayer === 3 && left.suggestedLayer === null, 'screen map: "layer 3" input suggested for LED Right only');
  check(screens.readInputSource('0:1').kind === 'composition', 'input source 0:1 is the composition');
  let threw = false;
  try { screens.parseScreenSetup('<hello/>'); } catch { threw = true; }
  check(threw, 'a non-Resolume XML file is refused');

  const caps = { dxv: true, hap: true, h264: 'libx264' };
  const vid = { kind: 'video', width: 1280, height: 720, duration: 3, codec: 'h264', audio: true };
  const plan = media.planOutput(vid, { region: { w: 1000, h: 900 }, fit: 'fit', alpha: false, caps });
  check(plan.codec === 'dxv' && plan.frame.w === 1008 && plan.frame.h === 912 && plan.content.w === 1000, 'DXV: frame padded to multiples of 16, picture kept at screen size');
  const args = media.convertArgs('in.mp4', 'out.mov', plan, vid).join(' ');
  check(/-c:v dxv -format dxt1/.test(args) && /pcm_s16le/.test(args) && /-protocol_whitelist file/.test(args), 'DXV: arguments use DXT1, PCM audio and the safe-input list');
  check(/pad=1008:912/.test(args), 'DXV: padding centred to the codec block');
  const alphaPlan = media.planOutput(vid, { region: { w: 1000, h: 900 }, fit: 'fill', alpha: true, caps });
  check(alphaPlan.codec === 'hap_alpha' && alphaPlan.frame.w === 1000 && alphaPlan.frame.h === 900, 'transparent video goes to HAP Alpha');
  check(media.planOutput(vid, { region: { w: 960, h: 540 }, fit: 'fit', alpha: false, caps: { ...caps, dxv: false } }).codec === 'hap', 'no DXV encoder: falls back to HAP');
  check(resolume.uploadsColumnNumber('UPLOADS') === 1 && resolume.uploadsColumnNumber('UPLOADS 3') === 3 && resolume.uploadsColumnNumber('Uploads old') === 0, 'UPLOADS column names recognised');

  // The browser preview's slice math, run with a stand-in canvas.
  const ctx = { console, Math, Number, Infinity, WeakMap, window: { devicePixelRatio: 1 } };
  const ops = [];
  const fakeCtx = () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : (...a) => ops.push([k, a])), set: (t, k, v) => { t[k] = v; return true; } });
  ctx.document = { createElement: () => ({ width: 0, height: 0, getContext: fakeCtx }) };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'drop/public/assets/preview.js'), 'utf8'), ctx);
  const P = ctx.window.DropPreview;
  const r = P.placeRect('fit', 1280, 720, right.region);
  check(Math.abs(r.w - 960) < 1e-6 && Math.abs(r.y - (140 + (900 - 540) / 2)) < 1e-6, 'preview Fit matches the converter (960x540, centred)');
  const f = P.placeRect('fill', 1280, 720, right.region);
  check(Math.abs(f.h - 900) < 1e-6 && f.w > 960, 'preview Fill covers the area');
  const canvas = { width: 0, height: 0, clientWidth: 960, getContext: fakeCtx };
  ops.length = 0;
  P.drawScreen(canvas, setup, right, null, 'fit', 960);
  const t = ops.filter(([k]) => k === 'setTransform').map(([, a]) => a).filter((a) => !(a[0] === 1 && a[3] === 1 && a[4] === 0 && a[5] === 0));
  // Bottom slice: input (960,590) must land at output (960,0); comp canvas scale is 1600/1920.
  const so = 960 / 1920, sc = 1600 / 1920, [a, b, c, d, e, g] = t[1];
  const px = 960 * sc, py = 590 * sc;
  const outX = a * px + c * py + e, outY = b * px + d * py + g;
  check(Math.abs(outX - 960 * so) < 0.01 && Math.abs(outY - ((canvas.height - 450 * so) / 2)) < 0.01, 'preview moves each slice from its input to its output place');
}

// ------------------------------------------------------------------ the full flow
async function flow(tmp) {
  console.log('\n=== Drop against the mock ===');
  const media = path.join(tmp, 'media-in');
  fs.mkdirSync(media);
  makeMedia(media);
  const mock = await start(path.join(ROOT, 'dev/mock-resolume.mjs'), ['--port', String(MOCK_PORT), '--quiet', '--select-on-open']);
  const drop = await start(path.join(ROOT, 'drop/server.mjs'), ['--port', String(DROP_PORT), '--data', path.join(tmp, 'drop-data'), '--resolume', `127.0.0.1:${MOCK_PORT}`, '--pin', PIN, '--quiet']);
  const procs = [mock, drop];
  try {
    const admin = { 'X-Drop-Pin': PIN };
    const adminJson = { ...admin, 'Content-Type': 'application/json' };

    // PIN and status
    check((await json(D + '/admin/api/status')).status === 401, 'admin page refuses without the PIN');
    check((await json(D + '/admin/api/status', { headers: { 'X-Drop-Pin': '000000' } })).status === 401, 'admin page refuses a wrong PIN');
    let st = (await json(D + '/admin/api/status', { headers: admin })).body;
    check(st.resolume.ok && st.resolume.comp.layers.length >= 3, 'Drop sees the mock Resolume and its layers');
    check(st.ffmpeg.ok, `Drop found FFmpeg ${st.ffmpeg.version} (DXV ${st.ffmpeg.dxv ? 'yes' : 'no'})`);

    // Screen map + layer mapping
    const xml = fs.readFileSync(path.join(__dirname, 'fixtures/drop-screens.xml'), 'utf8');
    st = (await json(D + '/admin/api/screens/upload?name=Test', { method: 'POST', headers: { ...admin, 'Content-Type': 'text/plain' }, body: xml })).body;
    check(st.setup.screens.length === 2, 'screen map uploaded on the admin page');
    const layers = st.resolume.comp.layers;
    const L1 = layers[0], L3 = layers[2];
    st = (await json(D + '/admin/api/mapping', { method: 'PUT', headers: adminJson, body: JSON.stringify({ mapping: {
      1001: { layerId: L1.id, layerIndex: 1, layerName: L1.name },
      1002: { layerId: L3.id, layerIndex: 3, layerName: L3.name },
    } }) })).body;
    check(Object.keys(st.mapping).length === 2, 'LED Left mapped to layer 1, LED Right to layer 3');

    // Joining
    const bad = await json(D + '/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Acme', code: 'WRONG1' }) });
    check(bad.status === 403 && /not right/.test(bad.body.error), 'a wrong event code is refused with a plain message');
    const join = async (name) => (await json(D + '/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, code: st.event.code.toLowerCase() }) })).body.token;
    const tokA = await join('Acme Events'), tokB = await join('Bolt');
    check(tokA && tokB, 'two clients join with the event code (any letter case)');
    const screensSeen = (await json(D + '/api/screens', { headers: { 'X-Drop-Token': tokA } })).body;
    check(screensSeen.screens.map((s) => s.name).join() === 'LED Left,LED Right', 'clients see only the mapped screens');

    // Resumable upload (tus)
    const tus = (tok, extra) => ({ 'Tus-Resumable': '1.0.0', 'X-Drop-Token': tok, ...extra });
    async function upload(tok, file, { resumeCheck = false } = {}) {
      const buf = fs.readFileSync(file);
      const r = await fetch(D + '/files', { method: 'POST', headers: tus(tok, { 'Upload-Length': String(buf.length), 'Upload-Metadata': 'filename ' + Buffer.from(path.basename(file)).toString('base64') }) });
      if (r.status !== 201) return { status: r.status, text: await r.text() };
      const loc = r.headers.get('location');
      const half = Math.floor(buf.length / 2);
      await fetch(D + loc, { method: 'PATCH', headers: tus(tok, { 'Upload-Offset': '0', 'Content-Type': 'application/offset+octet-stream' }), body: buf.subarray(0, half) });
      if (resumeCheck) {
        const h = await fetch(D + loc, { method: 'HEAD', headers: tus(tok) });
        check(Number(h.headers.get('upload-offset')) === half, 'upload stopped halfway reports where to carry on');
        const wrong = await fetch(D + loc, { method: 'PATCH', headers: tus(tok, { 'Upload-Offset': '0', 'Content-Type': 'application/offset+octet-stream' }), body: buf.subarray(0, 10) });
        check(wrong.status === 409, 'sending from the wrong place is refused, not written twice');
        const other = await fetch(D + loc, { method: 'HEAD', headers: tus(tokB) });
        check(other.status === 404, 'another client can\'t see or touch this upload');
      }
      await fetch(D + loc, { method: 'PATCH', headers: tus(tok, { 'Upload-Offset': String(half), 'Content-Type': 'application/offset+octet-stream' }), body: buf.subarray(half) });
      return { id: loc.split('/').pop() };
    }
    const items = async (tok) => (await json(D + '/api/items', { headers: { 'X-Drop-Token': tok } })).body;
    const waitFor = (tok, id, states, ms = 60000) => until(async () => { const it = (await items(tok)).find((x) => x.id === id); return it && states.includes(it.status) ? it : null; }, ms, 150);
    const send = (tok, id, screen, fit) => json(D + `/api/items/${id}/send`, { method: 'POST', headers: { 'X-Drop-Token': tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ screen, fit }) });
    const sources = async () => (await json(M + '/__mock/sources')).body;
    const clip = async (id) => (await json(`${API}/composition/clips/by-id/${id}`)).body;
    const comp = async () => (await json(API + '/composition')).body;

    // Before anything lands: something playing on layer 3, and a clip selected.
    let c0 = await comp();
    const playing = c0.layers[2].clips.find((cl) => cl.connected.index > 0);
    await fetch(`${API}/composition/clips/by-id/${playing.id}/connect`, { method: 'POST' });
    const selectedClip = c0.layers[0].clips.find((cl) => cl.connected.index > 0);
    await fetch(`${API}/composition/clips/by-id/${selectedClip.id}/select`, { method: 'POST' });
    check((await until(async () => (await clip(playing.id)).connected.value.startsWith('Connected'))), 'setup: a clip is playing on layer 3');
    const colsBefore = c0.columns.length;

    // 1. Video to LED Right with Fill
    const v = await upload(tokA, path.join(media, 'Promo Video.mp4'), { resumeCheck: true });
    const vReady = await waitFor(tokA, v.id, ['ready', 'rejected']);
    check(vReady && vReady.status === 'ready' && vReady.kind === 'video' && vReady.previewType === 'video', 'video checked and a phone preview made');
    const pv = await fetch(D + vReady.preview + '&token=' + tokA, { headers: { Range: 'bytes=0-99' } });
    check(pv.status === 206 && (await pv.arrayBuffer()).byteLength === 100, 'preview streams in parts (needed for iPhone video)');
    check((await fetch(D + vReady.preview + '&token=' + tokB)).status === 404, 'another client can\'t open this preview');
    await send(tokA, v.id, '1002', 'fill');
    const vDone = await waitFor(tokA, v.id, ['done', 'failed'], 120000);
    check(vDone && vDone.status === 'done', `video converted and loaded${vDone && vDone.error ? ': ' + vDone.error : ''}`);
    let c1 = await comp();
    let srcs = await sources();
    const vSrc = srcs.find((s) => /Promo Video/.test(decodeURIComponent(s.source)));
    check(vSrc && vSrc.layer === 3, 'video landed on layer 3 (the layer for LED Right)');
    check(c1.columns.length === colsBefore + 1 && c1.columns[vSrc.column - 1].name.value === 'UPLOADS', 'a column named UPLOADS was added at the end');
    const vc = await clip(vSrc.id);
    check(vc.connected.value === 'Disconnected', 'the uploaded clip is loaded but not playing');
    check(vc.ignorecolumntrigger.value === 'On', 'the clip ignores column triggers');
    check(vc.colorid.value === 'Orange' && /^Acme Events · Promo Video/.test(vc.name.value), 'the clip is orange and named after the client');
    check(vc.video.resize.value === 'Original', 'the clip is set to Original size (framing is baked in)');
    const tr = vc.video.effects.find((e) => /transform/i.test(e.name)).params;
    check(tr['Position X'].value === 480 && tr['Position Y'].value === 50, 'the clip is moved to LED Right\'s area (480 right, 50 down)');
    check((await clip(playing.id)).connected.value.startsWith('Connected'), 'the clip already playing on layer 3 kept playing');
    check((await clip(selectedClip.id)).selected.value === true, 'your clip selection was put back after loading');
    const outFile = decodeURIComponent(new URL(vSrc.source).pathname);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', outFile]).toString()).streams;
    const vs = probe.find((s) => s.codec_type === 'video');
    check(vs && ['dxv', 'hap'].includes(vs.codec_name) && vs.width === (st.ffmpeg.dxv ? 960 : 960) && vs.height === (st.ffmpeg.dxv ? 912 : 900), `file is ${vs && vs.codec_name} at the screen's size (${vs && vs.width}x${vs && vs.height})`);
    check(probe.some((s) => s.codec_type === 'audio' && s.codec_name === 'pcm_s16le'), 'its sound is kept as PCM');

    // 2. Second file to the same screen: next UPLOADS column
    const a = await upload(tokA, path.join(media, 'logo-alpha.mov'));
    const aReady = await waitFor(tokA, a.id, ['ready', 'rejected']);
    check(aReady && aReady.media.alpha, 'transparent file detected');
    await send(tokA, a.id, '1002', 'fit');
    const aDone = await waitFor(tokA, a.id, ['done', 'failed'], 120000);
    check(aDone && aDone.status === 'done' && aDone.output.label === 'HAP Alpha' && aDone.slot.columnName === 'UPLOADS 2', 'a second file for the same layer goes to a new UPLOADS 2 column, as HAP Alpha');

    // 3. Another client, other screen: reuses the first UPLOADS column
    const p = await upload(tokB, path.join(media, 'poster.png'));
    const pReady = await waitFor(tokB, p.id, ['ready', 'rejected']);
    check(pReady && pReady.kind === 'still' && pReady.previewType === 'image', 'picture checked');
    await send(tokB, p.id, '1001', 'stretch');
    const pDone = await waitFor(tokB, p.id, ['done', 'failed'], 60000);
    check(pDone && pDone.status === 'done' && pDone.slot.layerIndex === 1 && pDone.slot.columnName === 'UPLOADS', 'a file for LED Left uses the free cell in the existing UPLOADS column, layer 1');
    check((await comp()).columns.length === colsBefore + 2, 'no extra column was added for it');
    const pc = await clip((await sources()).find((s) => /poster/.test(s.source)).id);
    const ptr = pc.video.effects.find((e) => /transform/i.test(e.name)).params;
    check(ptr['Position X'].value === -480 && ptr['Position Y'].value === 0, 'the picture is moved to LED Left\'s area (480 left)');

    // 4. Fully solid "4444" file is not treated as transparent; sound file works
    const s4 = await upload(tokB, path.join(media, 'solid-4444.mov'));
    const s4r = await waitFor(tokB, s4.id, ['ready', 'rejected']);
    check(s4r && !s4r.media.alpha, 'a file with a solid alpha channel is treated as normal video (DXV, not HAP Alpha)');
    const au = await upload(tokB, path.join(media, 'jingle.mp3'));
    const aur = await waitFor(tokB, au.id, ['ready', 'rejected']);
    check(aur && aur.kind === 'audio', 'sound file accepted');
    await send(tokB, au.id, '1001', 'fit');
    const aud = await waitFor(tokB, au.id, ['done', 'failed'], 60000);
    check(aud && aud.status === 'done' && /\.wav$/.test(decodeURIComponent((await sources()).find((s) => /jingle/.test(s.source)).source)), 'sound loaded as WAV');

    // 5. Refused files
    for (const name of ['notes.txt', 'playlist.m3u8']) {
      const x = await upload(tokB, path.join(media, name));
      const xr = await waitFor(tokB, x.id, ['ready', 'rejected']);
      check(xr && xr.status === 'rejected' && xr.error.length > 0, `${name} is refused with a plain message ("${xr && xr.error}")`);
    }

    // 6. Resolume closed: the clip waits, then goes in when it's back
    mock.kill();
    await sleep(300);
    const late = await upload(tokB, path.join(media, 'poster.png'));
    await waitFor(tokB, late.id, ['ready']);
    await send(tokB, late.id, '1001', 'fit');
    const waiting = await waitFor(tokB, late.id, ['loading'], 30000);
    check(waiting && /Waiting for Resolume/.test(waiting.error), 'with Resolume closed, the clip waits instead of failing');
    const mock2 = await start(path.join(ROOT, 'dev/mock-resolume.mjs'), ['--port', String(MOCK_PORT), '--quiet']);
    procs.push(mock2);
    const lateDone = await waitFor(tokB, late.id, ['done', 'failed'], 30000);
    check(lateDone && lateDone.status === 'done', 'when Resolume is back, the clip goes in');

    // 6b. Big files wait for your Start
    check(st.holdMode === 'big' && st.holdOverMB === 500, 'by default, files of 500 MB or more wait for your Start');
    let sh = (await json(D + '/admin/api/settings', { method: 'PUT', headers: adminJson, body: JSON.stringify({ holdMode: 'all' }) })).body;
    check(sh.holdMode === 'all', 'you can make every file wait for your Start');
    const srcCount = (await sources()).length;
    const h1 = await upload(tokA, path.join(media, 'poster.png'));
    await waitFor(tokA, h1.id, ['ready']);
    await send(tokA, h1.id, '1001', 'fit');
    const h1w = await waitFor(tokA, h1.id, ['waiting', 'done', 'failed'], 10000);
    check(h1w && h1w.status === 'waiting', 'a held file waits instead of converting');
    await sleep(1500);
    check((await sources()).length === srcCount && (await waitFor(tokA, h1.id, ['waiting'], 500)), 'nothing is converted or loaded into Resolume while it waits');
    check((await send(tokA, h1.id, '1001', 'fit')).status === 409, 'the client can\'t push it past the wait');
    sh = (await json(D + '/admin/api/status', { headers: admin })).body;
    check(sh.queue.waiting === 1, 'your app sees one file waiting');
    check((await json(D + `/admin/api/items/${h1.id}/start`, { method: 'POST', headers: adminJson, body: '{}' })).status === 200, 'you press Start');
    const h1d = await waitFor(tokA, h1.id, ['done', 'failed'], 60000);
    check(h1d && h1d.status === 'done' && (await sources()).length === srcCount + 1, 'after Start, it converts and lands in Resolume');
    check((await json(D + `/admin/api/items/${h1.id}/start`, { method: 'POST', headers: adminJson, body: '{}' })).status === 409, 'Start on a file that isn\'t waiting is refused');
    const h2 = await upload(tokA, path.join(media, 'poster.png'));
    const h3 = await upload(tokB, path.join(media, 'jingle.mp3'));
    await waitFor(tokA, h2.id, ['ready']); await waitFor(tokB, h3.id, ['ready']);
    await send(tokA, h2.id, '1002', 'fill'); await send(tokB, h3.id, '1001', 'fit');
    check(await waitFor(tokA, h2.id, ['waiting'], 10000) && await waitFor(tokB, h3.id, ['waiting'], 10000), 'two files wait together');
    const sa = (await json(D + '/admin/api/items/start-all', { method: 'POST', headers: adminJson, body: '{}' })).body;
    check(sa.started === 2, 'Start all starts both');
    check(await waitFor(tokA, h2.id, ['done'], 60000) && await waitFor(tokB, h3.id, ['done'], 60000), 'both convert, one at a time, and land in Resolume');
    sh = (await json(D + '/admin/api/settings', { method: 'PUT', headers: adminJson, body: JSON.stringify({ holdMode: 'big', holdOverMB: 1 }) })).body;
    const h4 = await upload(tokA, path.join(media, 'poster.png'));
    await waitFor(tokA, h4.id, ['ready']);
    await send(tokA, h4.id, '1001', 'fit');
    check(await waitFor(tokA, h4.id, ['done'], 60000), 'with "big files only", a file under the size goes straight in');
    await json(D + '/admin/api/settings', { method: 'PUT', headers: adminJson, body: JSON.stringify({ holdOverMB: 500 }) });

    // 7. Admin list and code change
    const all = (await json(D + '/admin/api/items', { headers: admin })).body;
    check(all.length >= 8 && all.some((x) => x.client === 'Bolt') && all.some((x) => x.client === 'Acme Events'), 'your page lists every client\'s uploads');
    const st2 = (await json(D + '/admin/api/settings', { method: 'PUT', headers: adminJson, body: JSON.stringify({ event: { newCode: true } }) })).body;
    check(st2.event.code !== st.event.code, 'a new event code can be made');
    check((await json(D + '/api/items', { headers: { 'X-Drop-Token': tokA } })).status === 401, 'after a new code, old client sessions stop working');

    // 7b. Labels and meaning search
    const byName = (n) => all.find((x) => x.name === n);
    const promo = byName('Promo Video.mp4'), poster = byName('poster.png'), jingle = byName('jingle.mp3');
    check(all.filter((x) => x.status !== 'rejected').every((x) => Array.isArray(x.labels) && x.labels.length), 'every upload got labels');
    check(promo && promo.labels.includes('colourful') && promo.labels.includes('landscape') && promo.labels.includes('promo'), `video labels read its pixels and name (${promo && promo.labels.join(', ')})`);
    check(poster && poster.labels.includes('picture'), `picture labels (${poster && poster.labels.join(', ')})`);
    check(jingle && jingle.labels.includes('sound') && jingle.labels.includes('jingle'), `sound labels (${jingle && jingle.labels.join(', ')})`);
    check(promo && promo.clipName && vc.name.value === promo.clipName, 'the app can match labels to the clip by its name in Resolume');
    check((await json(D + '/admin/api/meaning/status')).status === 401, 'meaning search needs the PIN');
    let ms = (await json(D + '/admin/api/meaning/status', { headers: admin })).body;
    check(ms.mode === 'local' && !ms.engine, 'with no engine set up, search runs on the local index');
    const idx = (await json(D + '/admin/api/meaning/index', { method: 'POST', headers: adminJson, body: JSON.stringify({ docs: [{ key: 'clip-abc1', text: 'Gold Particles. gold, slow, dark' }, { key: 'clip-zz2', text: 'Neon Tunnel' }, { key: '../evil', text: 'x' }, { key: 'clip-big', text: '' }] }) })).body;
    check(idx && idx.sent === 0, 'clip texts are kept locally (no engine to send to)');
    let mq = (await json(D + '/admin/api/meaning/query', { method: 'POST', headers: adminJson, body: JSON.stringify({ text: 'gold partcles', topK: 5 }) })).body;
    check(mq.mode === 'local' && mq.matches[0] && mq.matches[0].id === 'clip-abc1' && !mq.matches.some((m) => m.id === '../evil'), 'clip search by description works, bad keys ignored');
    mq = (await json(D + '/admin/api/meaning/query', { method: 'POST', headers: adminJson, body: JSON.stringify({ text: 'promo', scope: 'uploads' }) })).body;
    check(mq.matches[0] && mq.matches[0].id === 'upload-' + promo.id, 'upload search finds the promo video by its labels');
    const badUrl = await json(D + '/admin/api/settings', { method: 'PUT', headers: adminJson, body: JSON.stringify({ meaning: { url: 'http://meaning.example.workers.dev' } }) });
    check(badUrl.status === 400, 'the meaning engine address must be https');
    let ss = (await json(D + '/admin/api/settings', { method: 'PUT', headers: adminJson, body: JSON.stringify({ meaning: { url: 'https://meaning.example.invalid', uploads: false } }) })).body;
    check(ss.meaning.url === 'https://meaning.example.invalid' && ss.meaning.hasKey && /^[0-9a-f]{64}$/.test(ss.meaning.pairingCode), 'the helper made its own key and shows only its pairing code (SHA-256)');
    const cfgFile = JSON.parse(fs.readFileSync(path.join(tmp, 'drop-data', 'drop-config.json'), 'utf8'));
    check(require('node:crypto').createHash('sha256').update(cfgFile.meaning.key).digest('hex') === ss.meaning.pairingCode && !JSON.stringify(ss).includes(cfgFile.meaning.key), 'the key stays in the settings file and is never sent to the phone');
    mq = (await json(D + '/admin/api/meaning/query', { method: 'POST', headers: adminJson, body: JSON.stringify({ text: 'gold particles' }) })).body;
    check(mq.mode === 'local' && mq.matches[0] && mq.matches[0].id === 'clip-abc1', 'engine unreachable: search still answers from the local index');
    const oldCode = ss.meaning.pairingCode;
    ss = (await json(D + '/admin/api/settings', { method: 'PUT', headers: adminJson, body: JSON.stringify({ meaning: { url: '', newKey: true } }) })).body;
    check(!ss.meaning.engine && ss.meaning.pairingCode !== oldCode, 'a new key gives a new pairing code, and the engine can be switched off');

    // 8. Pages load
    const page = await (await fetch(D + '/')).text();
    check(/Send your content/.test(page), 'client page is served at /');
    const old = await fetch(D + '/admin', { redirect: 'manual' });
    check(old.status === 302 && old.headers.get('location') === '/vj/#uploads', 'old /admin address goes to the Uploads tab of your app');

    // 9. One app: your controller is served by the helper and talks to Resolume through it
    await oneApp();
    check((await fetch(D + '/assets/../server.mjs')).status === 404 && (await fetch(D + '/assets/%2e%2e/server.mjs')).status !== 200, 'files outside the page folder can\'t be fetched');

    await browserChecks(st2, media);
  } finally {
    for (const p of procs) p.kill();
    await sleep(500);
  }
}

async function oneApp() {
  console.log('\n=== one app: controller + uploads from the helper ===');
  const app = await fetch(D + '/vj/');
  const html = await app.text();
  check(app.status === 200 && /data-tab="uploads"/.test(html) && /75-uploads\.js/.test(html), 'your app is served at /vj/ with an Uploads tab');
  check((await fetch(D + '/vj/js/10-conn.js')).status === 200 && (await fetch(D + '/vj/css/app.css')).status === 200, 'its scripts and styles load');
  check((await fetch(D + '/vj/../server.mjs')).status !== 200 && (await fetch(D + '/vj/%2e%2e/drop/server.mjs')).status !== 200, 'nothing outside the app folder can be fetched through /vj/');
  check((await fetch(D + '/vj', { redirect: 'manual' })).headers.get('location') === '/vj/', '/vj goes to /vj/');

  // Locked until the PIN
  let r = await json(D + '/vj/session');
  check(r.status === 200 && r.body.helper === true && r.body.operator === false, 'session check says: helper here, not logged in');
  check((await fetch(D + '/api/v1/product')).status === 401, 'Resolume can\'t be reached through the helper without the PIN');
  check((await json(D + '/vj/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '111111' }) })).status === 403, 'a wrong PIN is refused');
  r = await fetch(D + '/vj/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: PIN }) });
  const setCookie = r.headers.get('set-cookie') || '';
  check(r.status === 200 && /imm_op=[\w-]{20,}/.test(setCookie) && /HttpOnly/.test(setCookie) && /SameSite=Strict/.test(setCookie), 'the right PIN logs in with a private cookie');
  const cookie = setCookie.split(';')[0];
  const C = { Cookie: cookie };
  check((await json(D + '/vj/session', { headers: C })).body.operator === true, 'session check sees the login');

  // REST pass-through
  r = await json(D + '/api/v1/product', { headers: C });
  check(r.status === 200 && r.body.name === 'Arena' && r.body.major === 7, 'REST goes through to Resolume (product)');
  r = await json(D + '/api/v1/composition', { headers: C });
  check(r.status === 200 && Array.isArray(r.body.layers) && r.body.layers.length >= 3, 'REST goes through to Resolume (composition)');
  const thumb = await fetch(D + '/api/v1/composition/thumbnail/dummy', { headers: C });
  check(thumb.status === 200 && thumb.headers.get('content-type') === 'image/png' && (await thumb.arrayBuffer()).byteLength > 100, 'thumbnails come through as pictures');
  const op = r.body.master;
  const put = await fetch(D + `/api/v1/parameter/by-id/${op.id}`, { method: 'PUT', headers: { ...C, 'Content-Type': 'application/json' }, body: JSON.stringify({ value: 0.25 }) });
  check(put.status === 204 && (await json(M + `/api/v1/parameter/by-id/${op.id}`)).body.value === 0.25, 'a change sent through the helper reaches Resolume');
  check((await fetch(D + '/api/v1/product', { headers: { ...C, Origin: 'http://evil.example' } })).status === 403, 'another website can\'t use your login to drive Resolume');
  check((await json(D + '/admin/api/status', { headers: C })).status === 200, 'the same login opens the uploads data (no second PIN)');

  // WebSocket pass-through
  const ws = await wsOpen(DROP_PORT, '/api/v1', cookie);
  check(ws.status === 101, 'WebSocket goes through to Resolume after login');
  if (ws.status === 101) {
    const first = await ws.next();
    check(first && Array.isArray(first.layers), 'live composition arrives over the WebSocket');
    ws.send({ action: 'set', parameter: `/parameter/by-id/${op.id}`, value: 0.6 });
    const reply = await ws.next((m) => m.type === 'parameter_set');
    check(reply && reply.value === 0.6 && (await json(M + `/api/v1/parameter/by-id/${op.id}`)).body.value === 0.6, 'a fader move over the WebSocket reaches Resolume');
    ws.close();
  }
  check((await wsOpen(DROP_PORT, '/api/v1', '')).status === 401, 'WebSocket is refused without the login');
  check((await wsOpen(DROP_PORT, '/api/v1', cookie, 'http://evil.example')).status === 403, 'WebSocket from another website is refused');

  // Log out
  await fetch(D + '/vj/logout', { method: 'POST', headers: C });
  check((await fetch(D + '/api/v1/product', { headers: C })).status === 401, 'after logging out, the old cookie stops working');
}

/** Minimal WebSocket client over a raw socket, so the test needs no packages. */
function wsOpen(port, pathName, cookie, origin) {
  const net = require('node:net');
  const crypto = require('node:crypto');
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1');
    const key = crypto.randomBytes(16).toString('base64');
    let buf = Buffer.alloc(0), opened = false;
    const queue = [], waiters = [];
    sock.on('connect', () => sock.write(`GET ${pathName} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n${cookie ? 'Cookie: ' + cookie + '\r\n' : ''}${origin ? 'Origin: ' + origin + '\r\n' : ''}\r\n`));
    const deliver = () => {
      for (let i = 0; i < waiters.length; i++) {
        const w = waiters[i];
        const idx = queue.findIndex(w.match);
        if (idx >= 0) { const [m] = queue.splice(idx, 1); waiters.splice(i--, 1); clearTimeout(w.t); w.resolve(m); }
      }
    };
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!opened) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        const status = Number(buf.slice(0, end).toString().split(' ')[1]);
        buf = buf.slice(end + 4);
        opened = true;
        if (status !== 101) { sock.destroy(); resolve({ status }); return; }
        resolve({
          status,
          send(obj) {
            const p = Buffer.from(JSON.stringify(obj)); const mask = crypto.randomBytes(4);
            const head = p.length < 126 ? Buffer.from([0x81, 0x80 | p.length]) : Buffer.from([0x81, 0x80 | 126, p.length >> 8, p.length & 255]);
            const body = Buffer.from(p); for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
            sock.write(Buffer.concat([head, mask, body]));
          },
          next(match = () => true, ms = 3000) { return new Promise((res) => { const w = { match, resolve: res, t: setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); res(null); }, ms) }; waiters.push(w); deliver(); }); },
          close() { sock.destroy(); },
        });
      }
      while (buf.length >= 2) {
        let len = buf[1] & 127, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) return;
        const op = buf[0] & 15, payload = buf.slice(off, off + len);
        buf = buf.slice(off + len);
        if (op === 1) { try { queue.push(JSON.parse(payload.toString())); } catch { /* skip */ } }
      }
      deliver();
    });
    sock.on('error', () => { if (!opened) resolve({ status: 0 }); });
    sock.on('close', () => { if (!opened) resolve({ status: 0 }); });
  });
}

async function browserChecks(st, media) {
  let playwright;
  try { playwright = require('playwright'); } catch {
    try { playwright = require(require.resolve('playwright', { paths: [process.cwd(), execFileSync('npm', ['root', '-g']).toString().trim()] })); } catch { /* none */ }
  }
  let browser;
  try { browser = playwright && (await playwright.chromium.launch()); } catch { /* no browser */ }
  if (!browser) { console.log('  - browser checks skipped (Playwright Chromium not installed)'); return; }
  console.log('\n=== client page in a phone browser ===');
  const ctx = await browser.newContext({ ...playwright.devices['iPhone 13'] });
  const pg = await ctx.newPage();
  const errors = [];
  pg.on('pageerror', (e) => errors.push(e.message));
  await pg.goto(D + '/');
  await pg.fill('#joinName', 'Phone Client');
  await pg.fill('#joinCode', 'NOPE');
  await pg.click('#joinForm button');
  await until(async () => (await pg.textContent('#joinErr')).length > 0, 3000);
  check(/not right/.test(await pg.textContent('#joinErr')), 'wrong code shows a message on the phone');
  await pg.fill('#joinCode', st.event.code);
  await pg.click('#joinForm button');
  await pg.waitForSelector('#app:not([hidden])');
  await pg.setInputFiles('#files', path.join(media, 'Promo Video.mp4'));
  const card = pg.locator('.item').first();
  check(await until(async () => /Ready to send/.test(await card.locator('.status').textContent()), 60000), 'phone upload finishes and shows Ready to send');
  await card.locator('.chips .chip', { hasText: 'LED Right' }).click();
  await card.locator('.fit button[data-fit="fill"]').click();
  await sleep(800);
  const lit = await card.locator('canvas').evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 16) if (d[i] + d[i + 1] + d[i + 2] > 60) n++; return n; });
  check(lit > 100, 'preview canvas shows the video on the screen');
  await card.locator('.send').click();
  check(await until(async () => /With the VJ/.test(await card.locator('.status').textContent()), 120000), 'phone shows "With the VJ" once it is in Resolume');
  const ap = await ctx.newPage();
  await ap.goto(D + '/vj/#uploads');
  await ap.fill('#vj-pin', PIN);
  await ap.click('.login-card button[type=submit]');
  await ap.waitForSelector('.login-screen', { state: 'detached' });
  check(await until(async () => (await ap.textContent('.big-code')) === st.event.code, 8000), 'your app\'s Uploads tab shows the event code');
  check(await until(async () => (await ap.locator('.up-item').count()) >= 5, 8000), 'your app lists the uploads');
  await ap.click('#tabbar [data-tab="launch"]');
  check(await until(async () => (await ap.locator('#view-launch .clip').count()) > 0, 8000), 'the same app shows the Resolume clip grid through the helper');
  check(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join('; ') : ''));
  await browser.close();
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-test-'));
  try {
    await unit();
    await flow(tmp);
  } catch (e) {
    failures++;
    console.log('  ✗ crashed:', e.stack || e.message);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll Drop checks passed');
  process.exit(failures ? 1 : 0);
})();
