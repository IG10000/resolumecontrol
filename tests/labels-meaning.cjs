// Upload labels (FFmpeg, on this computer) and the meaning search client.
//   node tests/labels-meaning.cjs      (needs ffmpeg + ffprobe on PATH for the label part)
//
// The meaning engine is faked here with a small local server that speaks the
// contract (/upsert, /query, /delete, /usage, and a 429 when capped), so the
// fallback to the local index can be tested without Cloudflare.

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

let failures = 0, passes = 0;
function check(cond, msg, extra) {
  if (cond) { passes++; console.log('  ✓', msg); } else { failures++; console.log('  ✗', msg, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const ROOT = path.resolve(__dirname, '..');
const has = (bin) => { try { execFileSync(bin, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } };

(async () => {
  const L = await import(path.join(ROOT, 'drop', 'lib', 'labels.mjs'));
  const M = await import(path.join(ROOT, 'drop', 'lib', 'media.mjs'));
  const { createMeaning } = await import(path.join(ROOT, 'drop', 'lib', 'meaning.mjs'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imm-labels-'));

  console.log('\n=== file-name words ===');
  check(JSON.stringify(L.nameWords('EKO_Logo-Reveal_FINAL_v2 (1080p).mov')) === JSON.stringify(['eko', 'logo', 'reveal']), 'EKO_Logo-Reveal_FINAL_v2 (1080p).mov -> eko, logo, reveal', L.nameWords('EKO_Logo-Reveal_FINAL_v2 (1080p).mov'));
  check(L.nameWords('WhatsApp Video 2026-12-01 at 21.04.mp4').length === 0, 'phone file names give nothing', L.nameWords('WhatsApp Video 2026-12-01 at 21.04.mp4'));

  if (!has('ffmpeg') || !has('ffprobe')) console.log('  - label checks skipped (no ffmpeg)');
  else {
    console.log('\n=== labels from real pixels ===');
    const mk = (name, args) => { const f = path.join(tmp, name); execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, f]); return f; };
    const files = {
      gold: mk('gold_logo_loop.mp4', ['-f', 'lavfi', '-i', 'color=c=0xC99B2E:s=320x180:d=4:r=25', '-pix_fmt', 'yuv420p']),
      fast: mk('city_rush.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=4:r=25', '-pix_fmt', 'yuv420p']),
      strobe: mk('strobe.mp4', ['-f', 'lavfi', '-i', "color=c=white:s=160x90:d=4:r=24,format=rgb24,geq=r='255*mod(floor(T*3),2)':g='255*mod(floor(T*3),2)':b='255*mod(floor(T*3),2)'", '-pix_fmt', 'yuv420p']),
      portrait: mk('Red Poster.png', ['-f', 'lavfi', '-i', 'color=c=0xD22020:s=360x640', '-frames:v', '1']),
      night: mk('blue night sky.png', ['-f', 'lavfi', '-i', 'color=c=0x0A1440:s=640x360', '-frames:v', '1']),
    };
    const item = async (f) => {
      const media = M.classify(await M.probe('ffprobe', f));
      return { id: 'x', name: path.basename(f), raw: f, media, alpha: false };
    };
    let it = await item(files.gold);
    let r = await L.labelUpload('ffmpeg', it);
    check(r.labels.includes('gold'), 'gold video is labelled gold', r.labels);
    check(r.labels.includes('still'), 'a still colour video is labelled still', r.labels);
    check(r.labels.includes('landscape') && r.labels.includes('short loop'), 'landscape, short loop', r.labels);
    check(r.labels.includes('logo') && r.labels.includes('loop'), 'file name words', r.labels);
    it = await item(files.fast);
    r = await L.labelUpload('ffmpeg', it);
    check(r.labels.includes('fast') || r.labels.includes('slow'), 'moving test pattern is labelled as moving', r.labels);
    check(r.labels.includes('colourful'), 'test pattern is colourful', r.labels);
    it = await item(files.strobe);
    r = await L.labelUpload('ffmpeg', it);
    check(r.labels.includes('flashing'), 'black/white strobe is labelled flashing', r.labels);
    it = await item(files.portrait);
    r = await L.labelUpload('ffmpeg', it);
    check(r.labels[0] === 'red' && r.labels.includes('portrait') && r.labels.includes('picture'), 'red portrait picture', r.labels);
    it = await item(files.night);
    r = await L.labelUpload('ffmpeg', it);
    check(r.labels.includes('blue') && r.labels.includes('dark'), 'dark blue picture', r.labels);
    const jpg = await L.jpegFrame('ffmpeg', files.fast, (await item(files.fast)).media);
    check(jpg.length > 1000 && jpg[0] === 0xff && jpg[1] === 0xd8, 'makes a small JPEG for the optional picture reader', jpg.length);
  }

  console.log('\n=== meaning search: local index (no engine) ===');
  const cfg = { url: '', key: '', uploads: false, captions: false };
  let me = createMeaning({ dataDir: tmp, getConfig: () => cfg });
  check(me.mode === 'local', 'with no engine set, mode is local');
  await me.upsert([
    { id: 'clip-a', text: 'Gold Particles. gold, slow, dark' },
    { id: 'clip-b', text: 'Neon Tunnel. blue, fast' },
    { id: 'clip-c', text: 'EKO riser plan' },
    { id: 'upload-1', text: 'brand reveal. red, portrait. from Acme' },
  ]);
  let q = await me.query('slow gold partcles', 5, { prefix: 'clip-' });
  check(q.mode === 'local' && q.matches[0] && q.matches[0].id === 'clip-a', 'local index finds a misspelt description', q);
  q = await me.query('acme', 5, { prefix: 'upload-' });
  check(q.matches.length === 1 && q.matches[0].id === 'upload-1', 'uploads are searched apart from clips', q);
  await new Promise((r) => setTimeout(r, 700));
  me = createMeaning({ dataDir: tmp, getConfig: () => cfg });
  q = await me.query('neon tunnel', 3);
  check(q.matches[0] && q.matches[0].id === 'clip-b', 'the local index is kept on disk between restarts', q);

  console.log('\n=== meaning search: engine (fake, same contract) ===');
  const seen = { upsert: 0, query: 0, ids: new Set(), auth: [] };
  let capped = false;
  const fake = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const body = JSON.parse(b || '{}');
    seen.auth.push(req.headers.authorization);
    const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (capped && req.url !== '/usage') return send(429, { error: 'Daily cap reached' });
    if (req.url === '/upsert') { seen.upsert++; for (const it of body.items) seen.ids.add(it.id); return send(200, { ok: true }); }
    if (req.url === '/query') { seen.query++; seen.minScore = body.minScore; return send(200, { matches: [{ id: 'clip-c', score: 0.81, meta: {} }, { id: 'clip-unknown', score: 0.7 }] }); }
    if (req.url === '/delete') { for (const id of body.ids) seen.ids.delete(id); return send(200, { ok: true }); }
    if (req.url === '/usage') return send(200, { neurons: 120, cap: 8000 });
    send(404, { error: 'no' });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  // The client needs https in real use (the helper checks that); the fake is http on this machine.
  cfg.url = `http://127.0.0.1:${fake.address().port}`;
  cfg.key = 'test-key';
  me = createMeaning({ dataDir: tmp, getConfig: () => cfg });
  check(me.mode === 'engine', 'with an address and key, mode is engine');
  await me.catchUp();
  check(seen.ids.has('clip-a') && seen.ids.has('clip-c') && seen.ids.has('upload-1'), 'catch-up sends what the engine didn\'t have', [...seen.ids]);
  check(seen.auth.every((a) => a === 'Bearer test-key'), 'sends the key as a Bearer header');
  const before = seen.upsert;
  await me.upsert([{ id: 'clip-a', text: 'Gold Particles. gold, slow, dark' }]);
  check(seen.upsert === before, 'unchanged text is not sent again');
  await me.upsert([{ id: 'upload-2', text: 'secret launch reveal' }], { localOnly: true });
  check(!seen.ids.has('upload-2'), 'local-only uploads never reach the engine');
  q = await me.query('stage drawings for eko', 5, { prefix: 'clip-' });
  check(q.mode === 'engine' && q.matches.length === 1 && q.matches[0].id === 'clip-c', 'engine answer is used, unknown ids dropped', q);
  check(seen.minScore === 0.72, 'asks only for good matches (minScore 0.72, from the engine\'s live test)');
  const u = await me.usage();
  check(u && u.neurons === 120, 'reads today\'s usage', u);
  await me.remove(['clip-b']);
  check(!seen.ids.has('clip-b'), 'removing deletes from the engine too');
  capped = true;
  q = await me.query('gold particles', 3);
  check(q.mode === 'local' && q.matches[0] && q.matches[0].id === 'clip-a', 'when capped (429) it falls back to local', q);
  check(me.mode === 'local' && me.status().capped, 'and stops asking the engine until tomorrow', me.status());
  const qBefore = seen.query;
  await me.query('gold', 3);
  check(seen.query === qBefore, 'no more engine calls while capped');
  fake.close();

  console.log('\n=== meaning search: not paired yet (401) ===');
  const f401 = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"error":"unauthorized"}'); }); });
  await new Promise((r) => f401.listen(0, '127.0.0.1', r));
  cfg.url = `http://127.0.0.1:${f401.address().port}`;
  me = createMeaning({ dataDir: tmp, getConfig: () => cfg });
  q = await me.query('gold particles', 3);
  check(q.mode === 'local' && q.matches[0] && q.matches[0].id === 'clip-a', 'unpaired key: local answer', q);
  check(me.status().paired === false && /pairing code/.test(me.status().note), 'status says it is not paired and how to fix it', me.status());
  f401.close();

  console.log('\n=== meaning search: engine unreachable ===');
  cfg.url = 'http://127.0.0.1:9'; // nothing listens there
  me = createMeaning({ dataDir: tmp, getConfig: () => cfg });
  const t0 = Date.now();
  q = await me.query('gold particles', 3);
  check(q.mode === 'local' && q.matches[0] && q.matches[0].id === 'clip-a', 'offline engine: local answer', q);
  check(Date.now() - t0 < 3000, `answers in ${Date.now() - t0} ms, the show never waits`);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.log('  ✗ crashed:', e.stack); process.exit(1); });
