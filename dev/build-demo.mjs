// Builds the demo pages: the real app pages running on a mock Resolume and a
// pretend helper, so every screen can be seen and tapped in a browser with no
// Resolume, no helper and no network.
//
//   node dev/build-demo.mjs [outDir] [--current=<git ref>]
//     outDir defaults to dev/demo/out; --current picks the look to compare
//     against (default origin/main).
//
// Output:
//   index.html      gallery: every screen as a pair, current look beside new look
//   new/app/        the one app (controller + Uploads), the code in this folder
//   new/client/     the client upload page, the code in this folder
//   current/...     the same two, as they are at the --current git ref

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseScreenSetup } from '../drop/lib/screens.mjs';
import { createMock } from './mock-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const OUT = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(here, 'demo', 'out'));
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const copyDir = (from, to) => fs.cpSync(from, to, { recursive: true });
function fromGit(ref, dir, to) {
  let files;
  try { files = execFileSync('git', ['-C', ROOT, 'ls-tree', '-r', '--name-only', ref, dir], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n').filter(Boolean); }
  catch { console.log(`(skipping the "current" screens: ${ref} isn't fetched)`); return false; }
  for (const f of files) {
    const dest = path.join(to, path.relative(dir, f));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, execFileSync('git', ['-C', ROOT, 'show', `${ref}:${f}`]));
  }
  return files.length > 0;
}

// ------------------------------------------------------------ shared demo scripts
const shared = path.join(OUT, 'shared');
fs.mkdirSync(shared, { recursive: true });
const core = fs.readFileSync(path.join(here, 'mock-core.mjs'), 'utf8').replace(/^export function createMock/m, 'function createMock') + '\nwindow.createMock = createMock;\n';
fs.writeFileSync(path.join(shared, 'mock-core.js'), core);
fs.copyFileSync(path.join(here, 'demo', 'shim.js'), path.join(shared, 'shim.js'));

// ------------------------------------------------------------ sample data for the pretend helper
const mock = createMock();
const comp = mock.comp;
const val = (p) => (p && typeof p === 'object' && 'value' in p ? p.value : p);
const layers = comp.layers.map((l, i) => ({ id: l.id, index: i + 1, name: val(l.name) || `Layer ${i + 1}` }));
const setup = parseScreenSetup(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'drop-screens.xml'), 'utf8'), 'Main stage');
setup.source = 'Main stage.xml';
const [left, right] = setup.screens;
const mapping = {
  [left.id]: { layerId: layers[0].id, layerIndex: 1, layerName: layers[0].name, clients: true },
  [right.id]: { layerId: layers[2].id, layerIndex: 3, layerName: layers[2].name, clients: true },
};
const now = Date.now();
const status = {
  event: { name: 'Adebayo & Tolu · Wedding', code: 'GOLD24', endsAt: now + 9 * 3600e3 },
  maxUploadGB: 20,
  resolumeHost: '127.0.0.1:8080',
  resolume: { ok: true, product: { name: 'Arena', major: 7, minor: 23, micro: 2 }, comp: { width: 1920, height: 1080, layers, columns: comp.columns.length } },
  ffmpeg: { ok: true, version: '8.0', dxv: true, ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' },
  mediaDir: 'D:\\Imminence\\Clips',
  freeGB: 214.6,
  addresses: ['192.168.1.20'],
  port: 8090,
  yUp: false,
  mapping,
  setup,
  screenFile: '',
  candidates: [{ path: 'C:\\Users\\VJ\\Documents\\Resolume Arena\\Preferences\\screensetup\\advanced.xml', label: 'Resolume Arena: current setup' }],
  queue: { converting: 1, preparing: 0, waiting: 1 },
  holdMode: 'big',
  holdOverMB: 500,
};
const MB = 1048576;
const item = (o) => ({ received: o.size, progress: 0, error: '', warnings: [], fit: 'fit', screen: null, slot: null, output: null, preview: null, previewType: null, thumb: null, kind: 'video', media: { width: 1920, height: 1080, duration: 12, alpha: false }, ...o });
const items = [
  item({ id: 'd1', name: 'Couple entrance loop.mp4', client: 'Acme Events', size: 412 * MB, status: 'done', createdAt: now - 40 * 60e3, screen: right.id, fit: 'fill', slot: { layerName: layers[2].name, layerIndex: 3, columnName: 'UPLOADS', columnIndex: 9 }, output: { label: 'DXV' }, thumb: '/files-thumb/d1', hue: 32 }),
  item({ id: 'd2', name: 'Sponsor logo.mov', client: 'Bolt', size: 38 * MB, status: 'done', createdAt: now - 25 * 60e3, screen: left.id, slot: { layerName: layers[0].name, layerIndex: 1, columnName: 'UPLOADS', columnIndex: 9 }, output: { label: 'HAP Alpha' }, media: { width: 1080, height: 1080, duration: 8, alpha: true }, thumb: '/files-thumb/d2', hue: 200 }),
  item({ id: 'd3', name: 'Photo slideshow.mp4', client: 'Acme Events', size: 1.6 * 1024 * MB, status: 'converting', progress: 0.62, createdAt: now - 6 * 60e3, screen: right.id, thumb: '/files-thumb/d3', hue: 300 }),
  item({ id: 'd4', name: 'Bridal party names.png', client: 'Tolu\'s cousin', size: 4.2 * MB, status: 'ready', kind: 'image', createdAt: now - 4 * 60e3, previewType: 'image', preview: '/files-preview/d4', media: { width: 3000, height: 2000 }, hue: 140 }),
  item({ id: 'd5', name: 'First dance visuals.mov', client: 'Acme Events', size: 2.3 * 1024 * MB, received: 0.37 * 2.3 * 1024 * MB, status: 'uploading', createdAt: now - 60e3, hue: 260 }),
  item({ id: 'd7', name: 'Full show reel 4K.mov', client: 'Acme Events', size: 3.1 * 1024 * MB, status: 'waiting', createdAt: now - 2 * 60e3, heldAt: now - 90e3, screen: right.id, fit: 'fill', previewType: 'video', media: { width: 3840, height: 2160, duration: 312, alpha: false }, thumb: '/files-thumb/d7', hue: 45 }),
  item({ id: 'd6', name: 'Old promo.wmv', client: 'Bolt', size: 120 * MB, status: 'failed', error: 'This file is damaged near the end. Ask the client to export it again.', createdAt: now - 50 * 60e3, hue: 0 }),
];
const clientScreens = { comp: setup.comp, screens: setup.screens.filter((s) => mapping[s.id]) };
fs.writeFileSync(path.join(shared, 'fixture.js'), `window.DEMO_FIXTURE = ${JSON.stringify({ status, items, clientScreens })};\n`);

// ------------------------------------------------------------ pages
const HEAD = (rel) => `<script src="${rel}shared/fixture.js"></script><script src="${rel}shared/mock-core.js"></script><script src="${rel}shared/shim.js"></script>`;
function inject(file, rel, extra = '') {
  let html = fs.readFileSync(file, 'utf8');
  html = html.replace(/(href|src)="\/assets\//g, '$1="assets/');
  html = html.replace(/<head>/i, `<head>${HEAD(rel)}`);
  if (extra) html = html.replace(/<\/body>/i, `${extra}</body>`);
  fs.writeFileSync(file, html);
}
function fixAssetPaths(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) fixAssetPaths(p);
    else if (/\.(js|css)$/.test(f)) fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/(['"(])\/assets\//g, '$1assets/'));
  }
}
/** One app + client page into out/<name>/, with preview.js loaded before the app asks for it. */
function stage(name, appDir, clientDir) {
  const app = path.join(OUT, name, 'app'), client = path.join(OUT, name, 'client');
  inject(path.join(app, 'index.html'), '../../');
  let html = fs.readFileSync(path.join(app, 'index.html'), 'utf8');
  html = html.replace('<script src="../../shared/shim.js"></script>', '<script src="../../shared/shim.js"></script><script src="../client/assets/preview.js"></script>');
  fs.writeFileSync(path.join(app, 'index.html'), html);
  fixAssetPaths(client);
  inject(path.join(client, 'index.html'), '../../');
  void appDir; void clientDir;
}

// new: the code in this folder now
copyDir(path.join(ROOT, 'imminence'), path.join(OUT, 'new', 'app'));
copyDir(path.join(ROOT, 'drop', 'public'), path.join(OUT, 'new', 'client'));
stage('new');

// current: the look he has now (Stagelight), from git. Pass --current=<git ref> to choose.
const curArg = process.argv.find((a) => a.startsWith('--current='));
const CURRENT = curArg ? curArg.slice(10) : 'origin/main';
const hadApp = fromGit(CURRENT, 'imminence', path.join(OUT, 'current', 'app'));
const hadClient = fromGit(CURRENT, 'drop/public', path.join(OUT, 'current', 'client'));
const hasCurrent = hadApp && hadClient;
if (hasCurrent) stage('current');

// ------------------------------------------------------------ gallery: current look beside the new look
const S = (label, q, opts = {}) => ({ label, q, ...opts });
const screens = [
  S('Launch', 'app/index.html?tab=launch#launch'),
  S('Mix', 'app/index.html?tab=mix#mix'),
  S('Inspect', 'app/index.html?tab=inspect#inspect'),
  S('Library', 'app/index.html?tab=library#library'),
  S('Uploads, with a big file waiting', 'app/index.html?tab=uploads#uploads'),
  S('Uploads: none yet', 'app/index.html?tab=uploads&empty=1#uploads'),
  S('More (Tonight, settings, danger)', 'app/index.html?tab=more#more'),
  S('PIN screen', 'app/index.html?login=1#launch'),
  S('Client: join', 'client/index.html?client=join'),
  S('Client: send', 'client/index.html?client=app'),
  S('New: your show (rank, streak, badges)', 'app/index.html?tab=more&game=career#more', { onlyNew: true }),
  S('New: rank-up moment', 'app/index.html?tab=more&game=rankup#more', { onlyNew: true }),
  S('New: end-of-show recap', 'app/index.html?tab=more&game=recap#more', { onlyNew: true }),
];
const phone = (src, label) => `<figure class="phone"><div class="screen"><iframe loading="lazy" src="${src}" title="${label}"></iframe></div><figcaption><a href="${src}">${label}</a></figcaption></figure>`;
const pair = (s) => `<section class="pair"><h3>${s.label}</h3><div class="two">` +
  (s.onlyNew ? '<div class="phone none"><span>New in this update</span></div>' : hasCurrent ? phone('current/' + s.q, 'Current') : '<div class="phone none"><span>Current look not built</span></div>') +
  phone('new/' + s.q, 'New') + '</div></section>';
fs.writeFileSync(path.join(OUT, 'index.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Imminence app: every screen</title>
<meta name="claude:search" content="Every screen of a phone app for controlling Resolume Arena video shows and taking client uploads, with the current Stagelight look beside the new Afterglow look. Each screen runs live in a phone frame on sample data and can be tapped.">
<style>
:root{color-scheme:dark;--bg:#0A0A12;--ink:#F2F2FA;--dim:#A9AAC4;--lime:#C6FF3D;--gold:#FFC93C;--line:#24253A}
*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
header{padding:32px 20px 8px;max-width:1240px;margin:0 auto}h1{font-size:clamp(28px,5vw,44px);line-height:1.05;margin:0 0 10px;letter-spacing:-.02em}h2{font-size:22px;margin:36px 0 4px}
h3{font-size:16px;margin:0 0 10px}p{color:var(--dim);max-width:72ch;margin:6px 0}main{max-width:1240px;margin:0 auto;padding:0 20px 60px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(520px,1fr));gap:28px 24px;margin-top:20px}
@media(max-width:600px){.grid{grid-template-columns:1fr}}
.pair{padding:16px;border:1px solid var(--line);border-radius:22px;background:#11111C}
.two{display:flex;gap:16px;overflow-x:auto;scroll-snap-type:x mandatory}
.phone{flex:none;scroll-snap-align:start;margin:0;width:236px}
.screen{width:236px;height:511px;border-radius:30px;border:6px solid #1c1d2b;background:#000;overflow:hidden;position:relative;box-shadow:0 18px 40px rgba(0,0,0,.55)}
.screen iframe{width:390px;height:844px;border:0;transform:scale(.574);transform-origin:0 0;position:absolute;left:0;top:0}
.none{height:511px;border-radius:30px;border:2px dashed var(--line);display:grid;place-items:center;color:var(--dim);font-weight:700;text-align:center;padding:20px}
figcaption{text-align:center;margin-top:8px;font-weight:700}a{color:var(--lime)}
.legend{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.legend span{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:99px;background:#191A28;font-size:13px;font-weight:600}
.legend i{width:12px;height:12px;border-radius:4px;display:inline-block}
.laptop{width:min(100%,960px);aspect-ratio:16/10;border-radius:14px;border:8px solid #1c1d2b;overflow:hidden;position:relative;margin-top:16px}
.laptop iframe{width:1440px;height:900px;border:0;transform-origin:0 0;position:absolute}
.note{font-size:13px}
</style></head><body>
<header><h1>Your Resolume app: current look and new look</h1>
<p>Each pair shows the current look (Stagelight) on the left and the new look (Afterglow) on the right. Every frame is the real app running on sample data, so you can scroll and tap inside it. Tap a name to open that screen full size.</p>
<div class="legend"><span><i style="background:#C6FF3D"></i>Live</span><span><i style="background:#4DD8FF"></i>Selected</span><span><i style="background:#FFC93C"></i>Rewards, Imp</span><span><i style="background:#A68BFF"></i>Client uploads</span><span><i style="background:#FFA53D"></i>Waiting for your Start</span><span><i style="background:#FF4F64"></i>Danger only</span></div>
<p class="note">Sample data only: nothing here talks to your Resolume. On the PIN screen the demo PIN is 424242. The sample show is a Headliner on a 7-week run, two hours into a wedding.</p></header>
<main>
<div class="grid">${screens.map(pair).join('\n')}</div>
<h2>New look on a laptop</h2>
<div class="laptop" id="lap"><iframe src="new/app/index.html?tab=launch#launch" title="Laptop view"></iframe></div>
</main>
<script>{const lap=document.getElementById('lap'),f=lap.querySelector('iframe');const fit=()=>{const s=lap.clientWidth/1440;f.style.transform='scale('+s+')'};new ResizeObserver(fit).observe(lap);fit();}</script>
</body></html>
`);
console.log('Demo built in', OUT);
process.exit(0); // the mock's playback timer would keep Node running
