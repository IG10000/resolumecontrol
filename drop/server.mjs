#!/usr/bin/env node
// Imminence: one app for the VJ, plus the client upload page.
//
// Your app (/vj/) is the Resolume controller with an Uploads tab. This server
// passes its Resolume calls (REST and WebSocket) through to Resolume, so the
// show and the client uploads run from one address and one login.
//
// Clients upload any content from their phone (/), it's converted for
// Resolume, they preview it on your real screen layout, and it lands
// (unplayed) in an UPLOADS column on the layer that feeds the screen they chose.
//
//   node server.mjs [--port 8090] [--data "<folder>"] [--resolume 127.0.0.1:8080]
//
// Runs on the Resolume computer. Needs Node.js 20+ and FFmpeg (8 or newer for DXV).
// Your app:     http://<this-pc-ip>:8090/vj   (PIN shown when it starts)
// Client page:  http://<this-pc-ip>:8090/

import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { createTusHandler, newId } from './lib/tus.mjs';
import { openStore, defaultDataDir, randomCode, slug } from './lib/store.mjs';
import { parseScreenSetup, wholeComposition } from './lib/screens.mjs';
import { detectFfmpeg, probe, classify, hasRealAlpha, planOutput, convertArgs, proxyArgs, thumbArgs, ffmpegJob } from './lib/media.mjs';
import { createResolume } from './lib/resolume.mjs';
import { createMeaning } from './lib/meaning.mjs';
import { labelUpload, jpegFrame } from './lib/labels.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, 'public');
const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d; };
const PORT = Number(arg('--port', process.env.DROP_PORT || 8090));
const DATA = path.resolve(arg('--data', process.env.DROP_DATA || defaultDataDir()));
const QUIET = args.includes('--quiet');
const log = (...a) => { if (!QUIET) console.log(new Date().toLocaleTimeString(), ...a); };

const store = openStore(DATA);
const { config, items, sessions, dirs } = store;
if (arg('--resolume')) { config.resolume = arg('--resolume'); store.saveConfig(); }
if (arg('--ffmpeg')) { config.ffmpeg = arg('--ffmpeg'); store.saveConfig(); }
if (arg('--ffprobe')) { config.ffprobe = arg('--ffprobe'); store.saveConfig(); }
if (!config.operatorSessions || typeof config.operatorSessions !== 'object') config.operatorSessions = {};
if (arg('--pin') && String(arg('--pin')) !== config.adminPin) { config.adminPin = String(arg('--pin')); config.operatorSessions = {}; store.saveConfig(); }
// The VJ app (the Resolume controller). Defaults to the imminence folder next to drop/.
const APP = path.resolve(arg('--app', process.env.IMM_APP || path.join(here, '..', 'imminence')));

const resolume = createResolume(() => config.resolume);
// Meaning search: his own Cloudflare "meaning" Worker when set up, else a local index.
// The key stays in this computer's settings file, never in the app or the repo.
if (!config.meaning || typeof config.meaning !== 'object') config.meaning = { url: '', key: '', uploads: false, captions: false };
// This computer makes its own key for the meaning engine and keeps it here.
// Only its SHA-256 (the pairing code) ever leaves, to be registered with the engine.
function ensureMeaningKey() {
  if (!config.meaning.key) { config.meaning.key = crypto.randomBytes(32).toString('hex'); store.saveConfig(); }
}
ensureMeaningKey();
const pairingCode = () => crypto.createHash('sha256').update(config.meaning.key).digest('hex');
const meaning = createMeaning({ dataDir: DATA, getConfig: () => config.meaning, log });
setInterval(() => { meaning.catchUp().catch(() => {}); }, 5 * 60e3).unref();
let caps = await detectFfmpeg(config.ffmpeg, config.ffprobe);

// ------------------------------------------------------------------ live updates (Server-Sent Events)
const streams = new Set(); // { res, admin, session }
function publicItem(it, admin = false) {
  const out = {
    id: it.id, name: it.name, size: it.size, received: it.received, status: it.status, progress: it.progress || 0,
    client: it.client, createdAt: it.createdAt, kind: it.media && it.media.kind, error: it.error || '',
    media: it.media ? { width: it.media.width, height: it.media.height, duration: it.media.duration, alpha: !!it.alpha } : null,
    screen: it.screen || null, fit: it.fit || 'fit', output: it.output ? { label: it.output.label, frame: it.output.frame } : null,
    slot: it.slot ? { layerName: it.slot.layerName, layerIndex: it.slot.layerIndex, columnName: it.slot.columnName, columnIndex: it.slot.columnIndex } : null,
    preview: it.preview ? `/files-preview/${it.id}?v=${it.previewV || 1}` : null,
    previewType: it.preview ? (it.preview.endsWith('.png') ? 'image' : 'video') : null,
    thumb: it.thumb ? `/files-thumb/${it.id}?v=${it.thumbV || 1}` : null,
    warnings: it.warnings || [],
  };
  if (admin) { out.file = it.output && it.output.file; out.session = it.session; out.labels = it.labels || []; out.caption = it.caption || ''; out.clipName = clipNameFor(it); }
  return out;
}
function broadcastItem(it) {
  for (const s of streams) {
    if (s.admin || s.session === it.session) sse(s.res, 'item', publicItem(it, s.admin));
  }
}
function broadcastAdmin(type, data) { for (const s of streams) if (s.admin) sse(s.res, type, data); }
function sse(res, type, data) { try { res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* closed */ } }
setInterval(() => { for (const s of streams) { try { s.res.write(': ping\n\n'); } catch { /* closed */ } } }, 20000).unref();

function update(it, patch) {
  Object.assign(it, patch);
  store.saveItems();
  broadcastItem(it);
}

// ------------------------------------------------------------------ screens
function currentScreens() {
  if (store.screens && store.screens.screens && store.screens.screens.length) return store.screens;
  return wholeComposition({ w: lastComp.width || 1920, h: lastComp.height || 1080 });
}
function screenById(id) { return currentScreens().screens.find((s) => s.id === id) || null; }
function clientScreens() {
  const setup = currentScreens();
  return {
    comp: setup.comp,
    screens: setup.screens.filter((s) => config.mapping[s.id] && config.mapping[s.id].clients !== false && (config.mapping[s.id].layerId || config.mapping[s.id].layerIndex)),
  };
}
export function screenFileCandidates() {
  const docs = path.join(os.homedir(), 'Documents');
  const out = [];
  for (const app of ['Resolume Arena', 'Resolume Avenue', 'Resolume Arena 7', 'Resolume Avenue 7']) {
    out.push({ path: path.join(docs, app, 'Preferences', 'screensetup', 'advanced.xml'), label: `${app}: current setup` });
    for (const sub of [['Presets', 'Advanced Output'], ['Presets', 'screensetup']]) {
      const dir = path.join(docs, app, ...sub);
      let list = [];
      try { list = fs.readdirSync(dir).filter((f) => /\.xml$/i.test(f)); } catch { /* none */ }
      for (const f of list) out.push({ path: path.join(dir, f), label: `${app}: ${f.replace(/\.xml$/i, '')}` });
    }
  }
  return out.filter((c) => { try { return fs.statSync(c.path).isFile(); } catch { return false; } });
}
function loadScreenFile(file, label) {
  const text = fs.readFileSync(file, 'utf8');
  const setup = parseScreenSetup(text, label || path.basename(file, '.xml'));
  setup.source = { path: file, loadedAt: Date.now() };
  store.setScreens(setup);
  config.screenFile = file;
  store.saveConfig();
  return setup;
}
if (config.screenFile) { try { loadScreenFile(config.screenFile); } catch (e) { log('Could not re-read the screen map:', e.message); } }

// ------------------------------------------------------------------ Resolume status
let lastComp = { width: 0, height: 0, layers: [] };
let resolumeState = { ok: false, error: 'Not checked yet' };
async function refreshResolume() {
  try {
    const s = await resolume.status();
    lastComp = s.comp;
    resolumeState = { ok: true, product: s.product, comp: s.comp };
  } catch (e) {
    resolumeState = { ok: false, error: e.message };
  }
  return resolumeState;
}
refreshResolume();
setInterval(() => { refreshResolume().then(() => broadcastAdmin('resolume', resolumeState)); }, 10000).unref();

// ------------------------------------------------------------------ work queues
// One conversion at a time (CPU is the show's), one preview at a time.
function makeQueue() {
  let running = false;
  const q = [];
  const pump = async () => {
    if (running) return;
    const job = q.shift();
    if (!job) return;
    running = true;
    try { await job(); } catch (e) { log('job error', e.message); }
    running = false;
    pump();
  };
  return { push(job) { q.push(job); pump(); }, get size() { return q.length + (running ? 1 : 0); } };
}
const prepQueue = makeQueue();
const convertQueue = makeQueue();

async function prepare(it) {
  update(it, { status: 'checking', progress: 0, error: '' });
  let info, media;
  try {
    info = await probe(config.ffprobe, it.raw);
    media = classify(info);
  } catch (e) {
    return update(it, { status: 'rejected', error: e.user ? e.message : 'Not a video, picture or sound file we can read.' });
  }
  if (media.kind === 'unsupported') return update(it, { status: 'rejected', error: media.reason });
  let alpha = false;
  if (media.kind !== 'audio' && media.mayHaveAlpha) alpha = await hasRealAlpha(config.ffmpeg, it.raw, media.kind);
  update(it, { media, alpha });
  await labelItem(it);
  if (media.kind !== 'audio') {
    const ext = media.kind === 'still' ? '.png' : caps.h264 ? '.mp4' : caps.vp8 ? '.webm' : '';
    if (ext) {
      const out = path.join(dirs.previews, it.id + '-preview' + ext);
      try {
        await ffmpegJob(config.ffmpeg, proxyArgs(it.raw, out, media, caps), { lowPriority: true });
        update(it, { preview: out, previewV: (it.previewV || 0) + 1 });
      } catch (e) {
        log('preview failed', it.id, e.message);
      }
    }
  }
  update(it, { status: 'ready', progress: 0 });
}

/** Does this file wait for the VJ's Start before converting? */
function mustHold(it) {
  if (config.holdMode === 'all') return true;
  if (config.holdMode === 'off') return false;
  return it.size >= Math.max(1, Number(config.holdOverMB) || 500) * 1024 * 1024;
}

/** A client (or you) sends a file to a screen. `start` is true when it's your own action. */
function send(it, { screen, fit, start = false }) {
  const sc = screenById(screen);
  const map = config.mapping[screen];
  if (!sc || !map) throw Object.assign(new Error('That screen is not available.'), { status: 400 });
  if (!['fit', 'fill', 'stretch'].includes(fit)) fit = 'fit';
  if (!start && mustHold(it)) {
    update(it, { screen, screenName: sc.name, fit, status: 'waiting', progress: 0, error: '', warnings: [], heldAt: Date.now() });
    log(`Waiting for your Start: "${it.name}" (${(it.size / 1048576).toFixed(0)} MB) from ${it.client}`);
    return;
  }
  update(it, { screen, screenName: sc.name, fit, status: 'queued', progress: 0, error: '', warnings: [], heldAt: null });
  convertQueue.push(() => convertAndLoad(it));
}

/** You pressed Start on a waiting file. */
function startHeld(it) {
  if (it.status !== 'waiting') return false;
  send(it, { screen: it.screen, fit: it.fit, start: true });
  log(`Started by you: "${it.name}"`);
  return true;
}

async function convertAndLoad(it) {
  if (!items.has(it.id) || it.status !== 'queued') return;
  const sc = screenById(it.screen);
  const map = config.mapping[it.screen];
  if (!sc || !map) return update(it, { status: 'failed', error: 'The screen was removed from Drop settings.' });
  const comp = currentScreens().comp;
  try {
    // 1. Convert (before anything touches Resolume).
    update(it, { status: 'converting', progress: 0 });
    const plan = planOutput(it.media, { region: sc.region, fit: it.fit, alpha: it.alpha, caps });
    const eventDir = path.join(config.mediaDir || dirs.media, slug(config.event.name), slug(it.client));
    fs.mkdirSync(eventDir, { recursive: true });
    const base = slug(path.parse(it.name).name, 48);
    const file = path.join(eventDir, `${base} - ${slug(sc.name, 24)} ${it.fit} ${it.id.slice(0, 5)}.${plan.ext}`);
    const tmp = file.replace(/\.(\w+)$/, '.part.$1');
    const job = ffmpegJob(config.ffmpeg, convertArgs(it.raw, tmp, plan, it.media), {
      duration: it.media.duration,
      onProgress: (p) => { if (Math.abs(p - (it.progress || 0)) > 0.02) update(it, { progress: p }); },
    });
    it._cancel = job.cancel;
    await job;
    it._cancel = null;
    if (!items.has(it.id)) { fs.rmSync(tmp, { force: true }); return; }
    fs.renameSync(tmp, file);
    const thumb = path.join(dirs.previews, it.id + '-thumb.png');
    if (plan.kind !== 'audio') await ffmpegJob(config.ffmpeg, thumbArgs(file, thumb, it.media)).then(() => update(it, { thumb, thumbV: (it.thumbV || 0) + 1 })).catch(() => {});
    update(it, { output: { file, label: plan.label, frame: plan.frame || null, codec: plan.codec }, progress: 1 });

    // 2. Load into Resolume: UPLOADS column, the screen's layer, not playing.
    await loadIntoResolume(it, sc, map, comp);
  } catch (e) {
    it._cancel = null;
    update(it, { status: 'failed', error: e.message });
  }
}

/** The name the clip gets in Resolume (the app matches labels to clips by it). */
function clipNameFor(it) { return `${it.client} · ${path.parse(it.name).name}`.slice(0, 60); }

// ------------------------------------------------------------------ labels for uploads
// Colours, light, movement, shape and file-name words, made here with FFmpeg.
// Optional extras, both off until switched on in Upload settings:
//   captions  a small picture goes to his meaning engine to say what it shows
//   uploads   the labels go to his meaning engine so search works by meaning
async function labelItem(it) {
  if (!it.media || !it.raw || !fs.existsSync(it.raw)) return;
  try {
    const L = await labelUpload(config.ffmpeg, it);
    let labels = L.labels;
    let caption = it.caption || '';
    if (config.meaning.captions && it.media.kind !== 'audio' && meaning.mode === 'engine') {
      try {
        const d = await meaning.describe(await jpegFrame(config.ffmpeg, it.raw, it.media));
        if (d) { caption = d.caption; labels = [...new Set([...d.tags.map((t) => t.toLowerCase()), ...labels])].slice(0, 16); }
      } catch { /* labels without words are fine */ }
    }
    if (!items.has(it.id)) return;
    update(it, { labels, caption });
    await indexItem(it);
  } catch (e) { log('labels failed', it.id, e.message); }
}
function itemText(it) {
  return [path.parse(it.name).name.replace(/[_-]+/g, ' '), it.caption, (it.labels || []).join(', '), it.client ? 'from ' + it.client : ''].filter(Boolean).join('. ');
}
async function indexItem(it) {
  await meaning.upsert([{ id: 'upload-' + it.id, text: itemText(it), meta: { kind: 'upload', item: it.id } }], { localOnly: !config.meaning.uploads });
}

async function loadIntoResolume(it, sc, map, comp) {
  update(it, { status: 'loading', error: '' });
  const clipName = clipNameFor(it);
  for (let attempt = 0; ; attempt++) {
    try {
      const slot = await resolume.load({
        file: it.output.file,
        layerRef: map,
        clipName,
        colorName: config.colorName,
        placement: it.output.codec === 'pcm' ? null : { compW: comp.w, compH: comp.h, region: sc.region },
        yUp: !!config.yUp,
      });
      update(it, { status: 'done', slot, warnings: slot.warnings, error: '', loadedAt: Date.now() });
      log(`Loaded "${it.name}" from ${it.client} → ${slot.layerName} · ${slot.columnName}`);
      return;
    } catch (e) {
      if (e.offline && attempt < 60) {
        update(it, { status: 'loading', error: 'Waiting for Resolume…' });
        await new Promise((r) => setTimeout(r, 5000));
        if (!items.has(it.id)) return;
        continue;
      }
      throw e;
    }
  }
}

// ------------------------------------------------------------------ auth
const fails = new Map(); // ip -> [times]
function limited(ip) {
  const now = Date.now();
  const list = (fails.get(ip) || []).filter((t) => now - t < 60000);
  fails.set(ip, list);
  return list.length >= 10;
}
const noteFail = (ip) => { const l = fails.get(ip) || []; l.push(Date.now()); fails.set(ip, l); };
const safeEqual = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ------------------------------------------------------------------ the VJ's login (one PIN for the whole app)
// After the PIN, the browser keeps an HttpOnly cookie for 30 days. It covers the
// Uploads tab and the pass-through to Resolume, which clients can never reach.
const OP_COOKIE = 'imm_op';
const OP_MAX_AGE = 30 * 24 * 3600;
function readCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function isOperator(req) {
  const t = readCookies(req)[OP_COOKIE];
  if (!t || !Object.prototype.hasOwnProperty.call(config.operatorSessions, t)) return false;
  if (Date.now() - config.operatorSessions[t] > OP_MAX_AGE * 1000) { delete config.operatorSessions[t]; store.saveConfig(); return false; }
  return true;
}
function startOperator(res) {
  const t = crypto.randomBytes(24).toString('base64url');
  config.operatorSessions[t] = Date.now();
  // Keep the newest 20 devices.
  const keys = Object.keys(config.operatorSessions).sort((a, b) => config.operatorSessions[b] - config.operatorSessions[a]);
  for (const k of keys.slice(20)) delete config.operatorSessions[k];
  store.saveConfig();
  res.setHeader('Set-Cookie', `${OP_COOKIE}=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${OP_MAX_AGE}`);
}
function endOperator(req, res) {
  const t = readCookies(req)[OP_COOKIE];
  if (t && config.operatorSessions[t]) { delete config.operatorSessions[t]; store.saveConfig(); }
  res.setHeader('Set-Cookie', `${OP_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}
/** A browser on another site can't drive Resolume through us: its Origin must be this server. */
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

// ------------------------------------------------------------------ pass-through to Resolume (REST + WebSocket)
function resolumeTarget() {
  const m = String(config.resolume || '127.0.0.1:8080').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
  return { host: m ? m[1].replace(/^\[|\]$/g, '') : '127.0.0.1', port: m && m[2] ? Number(m[2]) : 8080 };
}
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host', 'cookie', 'origin', 'referer', 'x-drop-pin']);
function proxyRest(req, res) {
  const { host, port } = resolumeTarget();
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
  headers.host = `${host}:${port}`;
  const up = http.request({ host, port, method: req.method, path: req.url, headers, timeout: 15000 }, (ur) => {
    const out = {};
    for (const [k, v] of Object.entries(ur.headers)) if (!HOP.has(k) && k !== 'set-cookie') out[k] = v;
    res.writeHead(ur.statusCode || 502, out);
    ur.pipe(res);
  });
  up.on('timeout', () => up.destroy(new Error('timeout')));
  up.on('error', () => { if (!res.headersSent) fail(res, 502, `Resolume is not answering at ${host}:${port}. In Arena: Preferences > Webserver > turn it on.`); else res.destroy(); });
  req.pipe(up);
}
function proxyUpgrade(req, socket, head) {
  const refuse = (code, text) => { try { socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch { socket.destroy(); } };
  const p = new URL(req.url, 'http://drop').pathname;
  if (!p.startsWith('/api/v1')) return refuse(404, 'Not Found');
  if (!sameOrigin(req)) return refuse(403, 'Forbidden');
  if (!isOperator(req)) return refuse(401, 'Unauthorized');
  const { host, port } = resolumeTarget();
  const up = net.connect(port, host);
  up.setNoDelay(true);
  socket.setNoDelay(true);
  up.on('connect', () => {
    let lines = `${req.method} ${req.url} HTTP/1.1\r\nHost: ${host}:${port}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      if (/^(host|cookie|origin|referer)$/i.test(k)) continue;
      lines += `${k}: ${req.rawHeaders[i + 1]}\r\n`;
    }
    up.write(lines + '\r\n');
    if (head && head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  const close = () => { up.destroy(); socket.destroy(); };
  up.on('error', close);
  socket.on('error', close);
  up.on('close', close);
  socket.on('close', close);
}

function clientSession(req, url) {
  const token = req.headers['x-drop-token'] || (url && url.searchParams.get('token'));
  if (!token) return null;
  const s = sessions.get(String(token));
  if (!s || s.code !== config.event.code || Date.now() > config.event.endsAt) return null;
  return s;
}
function isAdmin(req, url) {
  if (isOperator(req)) return true;
  const ip = req.socket.remoteAddress;
  const pin = req.headers['x-drop-pin'] || (url && url.searchParams.get('pin'));
  if (!pin) return false;
  if (limited(ip)) return false;
  if (safeEqual(pin, config.adminPin)) return true;
  noteFail(ip);
  return false;
}

// ------------------------------------------------------------------ uploads (tus)
function freeBytes(dir) {
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return Infinity; }
}
const tus = createTusHandler('/files', {
  maxSize: () => Math.round(config.maxUploadGB * 1024 ** 3),
  authorize: (req) => clientSession(req, null),
  async create({ length, metadata, context }) {
    // Raw upload + converted copy + room to spare.
    const need = length * 2.2 + 2 * 1024 ** 3;
    if (freeBytes(dirs.incoming) < need) throw Object.assign(new Error('The show computer is low on disk space. Please tell the VJ.'), { status: 507 });
    const id = newId();
    const name = String(metadata.filename || 'upload').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'upload';
    const ext = (path.extname(name).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin').slice(0, 8);
    const raw = path.join(dirs.incoming, `${id}.${ext}`);
    fs.writeFileSync(raw, '');
    const it = { id, name, size: length, received: 0, raw, status: 'uploading', progress: 0, client: context.name, session: context.session, createdAt: Date.now(), event: config.event.name };
    items.set(id, it);
    store.saveItems();
    broadcastItem(it);
    log(`Upload started: "${name}" (${(length / 1048576).toFixed(1)} MB) from ${context.name}`);
    return { id, path: raw };
  },
  get(id) {
    const it = items.get(id);
    if (!it || it.status !== 'uploading') return it && it.received === it.size ? { id, path: it.raw, length: it.size, offset: it.size, context: { session: it.session } } : null;
    return { id, path: it.raw, length: it.size, offset: it.received, context: { session: it.session } };
  },
  setOffset(id, offset) {
    const it = items.get(id);
    if (!it) return;
    it.received = offset;
    it.progress = it.size ? offset / it.size : 1;
    store.saveItems();
    broadcastItem(it);
  },
  async complete(id) {
    const it = items.get(id);
    if (!it || it.status !== 'uploading') return;
    update(it, { status: 'uploaded', progress: 0 });
    log(`Upload finished: "${it.name}"`);
    prepQueue.push(() => prepare(it));
  },
  async remove(id) { removeItem(items.get(id)); },
});

function removeItem(it, { keepOutput = true } = {}) {
  if (!it) return;
  if (it._cancel) it._cancel();
  items.delete(it.id);
  for (const f of [it.raw, it.preview, it.thumb]) if (f) fs.rmSync(f, { force: true });
  if (!keepOutput && it.output && it.output.file && it.status !== 'done') fs.rmSync(it.output.file, { force: true });
  meaning.remove(['upload-' + it.id]).catch(() => {});
  store.saveItems();
  for (const s of streams) if (s.admin || s.session === it.session) sse(s.res, 'removed', { id: it.id });
}

// Resume preparation for files that finished uploading before a restart.
for (const it of items.values()) if (it.status === 'uploaded') prepQueue.push(() => prepare(it));
// Uploads from before labels existed get theirs now, one at a time.
for (const it of items.values()) if (it.media && !it.labels && it.status !== 'uploaded') prepQueue.push(() => labelItem(it));

// ------------------------------------------------------------------ HTTP helpers
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.mp4': 'video/mp4', '.webm': 'video/webm', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function fail(res, code, message) { json(res, code, { error: message }); }
async function body(req, limit = 1024 * 1024) {
  const chunks = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('Too much data'), { status: 413 }); chunks.push(c); }
  const text = Buffer.concat(chunks).toString('utf8');
  if ((req.headers['content-type'] || '').includes('json')) { try { return JSON.parse(text || '{}'); } catch { throw Object.assign(new Error('Bad JSON'), { status: 400 }); } }
  return text;
}
function sendFile(req, res, file, { cache = 'no-cache' } = {}) {
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404); return res.end(); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range && req.headers.range.match(/^bytes=(\d*)-(\d*)$/);
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' };
  if (range) {
    let start = range[1] === '' ? st.size - Number(range[2]) : Number(range[1]);
    let end = range[1] === '' || range[2] === '' ? st.size - 1 : Number(range[2]);
    start = Math.max(0, start); end = Math.min(st.size - 1, end);
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}

function adminStatus() {
  return {
    event: config.event,
    maxUploadGB: config.maxUploadGB,
    resolumeHost: config.resolume,
    resolume: resolumeState,
    ffmpeg: caps,
    mediaDir: config.mediaDir,
    freeGB: Math.round(freeBytes(config.mediaDir || dirs.media) / 1024 ** 3 * 10) / 10,
    addresses: lanAddresses(),
    port: PORT,
    yUp: config.yUp,
    mapping: config.mapping,
    setup: currentScreens(),
    screenFile: config.screenFile,
    candidates: screenFileCandidates(),
    queue: { converting: convertQueue.size, preparing: prepQueue.size, waiting: [...items.values()].filter((it) => it.status === 'waiting').length },
    holdMode: config.holdMode,
    holdOverMB: config.holdOverMB,
    meaning: { url: config.meaning.url || '', hasKey: !!config.meaning.key, pairingCode: pairingCode(), uploads: !!config.meaning.uploads, captions: !!config.meaning.captions, ...meaning.status() },
  };
}

// ------------------------------------------------------------------ routes
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://drop');
  const p = decodeURIComponent(url.pathname);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    // ---- your app: the Resolume pass-through (login needed)
    if (p === '/api/v1' || p.startsWith('/api/v1/')) {
      if (!sameOrigin(req)) return fail(res, 403, 'Not allowed from another site.');
      if (!isOperator(req)) return fail(res, 401, 'Open your app and enter the PIN first.');
      return proxyRest(req, res);
    }
    // ---- your app: login and session
    if (p === '/vj/session') {
      return json(res, 200, { helper: true, operator: isOperator(req), event: isOperator(req) ? config.event.name : undefined, resolume: isOperator(req) ? config.resolume : undefined });
    }
    if (p === '/vj/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress;
      if (!sameOrigin(req)) return fail(res, 403, 'Not allowed from another site.');
      if (limited(ip)) return fail(res, 429, 'Too many tries. Wait a minute and try again.');
      const b = await body(req);
      if (!safeEqual(String(b.pin || '').trim(), config.adminPin)) { noteFail(ip); return fail(res, 403, 'Wrong PIN. It\'s shown in the window on the Resolume computer.'); }
      startOperator(res);
      log('VJ app logged in from', ip);
      return json(res, 200, { ok: true, event: config.event.name });
    }
    if (p === '/vj/logout' && req.method === 'POST') { endOperator(req, res); return json(res, 200, { ok: true }); }
    if (p === '/vj' || p === '/admin' || p === '/admin/') { res.writeHead(302, { Location: p === '/vj' ? '/vj/' : '/vj/#uploads' }); return res.end(); }
    if (p.startsWith('/vj/')) {
      let rel = p.slice('/vj/'.length) || 'index.html';
      if (rel.endsWith('/')) rel += 'index.html';
      const file = path.join(APP, path.normalize(rel).replace(/^([\\/]|\.\.[\\/])+/, ''));
      if (!file.startsWith(APP + path.sep)) { res.writeHead(403); return res.end(); }
      return sendFile(req, res, file);
    }

    if (await tus(req, res, p)) return;

    // ---- client API
    if (p === '/api/join' && req.method === 'POST') {
      const ip = req.socket.remoteAddress;
      if (limited(ip)) return fail(res, 429, 'Too many tries. Wait a minute and try again.');
      const b = await body(req);
      const code = String(b.code || '').trim().toUpperCase();
      const name = String(b.name || '').trim().replace(/[\u0000-\u001f<>]/g, '').slice(0, 40);
      if (!name) return fail(res, 400, 'Please enter your name.');
      if (!code || !safeEqual(code, String(config.event.code).toUpperCase())) { noteFail(ip); return fail(res, 403, 'That code is not right. Ask the VJ for the event code.'); }
      if (Date.now() > config.event.endsAt) return fail(res, 403, 'This event has ended.');
      const token = crypto.randomBytes(18).toString('base64url');
      sessions.set(token, { session: token, name, code: config.event.code, createdAt: Date.now() });
      store.saveSessions();
      log(`${name} joined`);
      return json(res, 200, { token, name, event: config.event.name });
    }
    if (p.startsWith('/api/')) {
      const s = clientSession(req, url);
      if (!s) return fail(res, 401, 'Your session has ended. Enter the event code again.');
      if (p === '/api/me') return json(res, 200, { name: s.name, event: config.event.name, maxUploadGB: config.maxUploadGB });
      if (p === '/api/screens') return json(res, 200, clientScreens());
      if (p === '/api/items') return json(res, 200, [...items.values()].filter((it) => it.session === s.session).map((it) => publicItem(it)));
      if (p === '/api/stream') return openStream(req, res, { admin: false, session: s.session });
      const m = p.match(/^\/api\/items\/([\w-]+)(\/send)?$/);
      if (m) {
        const it = items.get(m[1]);
        if (!it || it.session !== s.session) return fail(res, 404, 'Not found');
        if (m[2] && req.method === 'POST') {
          if (it.status !== 'ready' && it.status !== 'failed') return fail(res, 409, 'This file is not ready to send.');
          const b = await body(req);
          if (!clientScreens().screens.some((x) => x.id === b.screen)) return fail(res, 400, 'Pick one of the screens.');
          send(it, { screen: b.screen, fit: b.fit });
          return json(res, 200, publicItem(it));
        }
        if (req.method === 'DELETE') {
          if (['converting', 'loading', 'done'].includes(it.status)) return fail(res, 409, 'This file is already with the VJ.');
          removeItem(it, { keepOutput: false });
          return json(res, 200, { ok: true });
        }
      }
      return fail(res, 404, 'Not found');
    }

    // ---- previews (client who sent it, or admin)
    const fm = p.match(/^\/files-(preview|thumb)\/([\w-]+)$/);
    if (fm) {
      const it = items.get(fm[2]);
      const s = clientSession(req, url);
      if (!it || !(isAdmin(req, url) || (s && s.session === it.session))) { res.writeHead(404); return res.end(); }
      const f = fm[1] === 'preview' ? it.preview : it.thumb;
      if (!f) { res.writeHead(404); return res.end(); }
      return sendFile(req, res, f, { cache: 'private, max-age=3600' });
    }

    // ---- admin API
    if (p.startsWith('/admin/api/')) {
      if (!isAdmin(req, url)) return fail(res, 401, 'Wrong PIN');
      const route = p.slice('/admin/api'.length);
      if (route === '/status') { await refreshResolume(); return json(res, 200, adminStatus()); }
      if (route === '/items') return json(res, 200, [...items.values()].sort((a, b) => b.createdAt - a.createdAt).map((it) => publicItem(it, true)));
      if (route === '/stream') return openStream(req, res, { admin: true });
      if (route === '/settings' && req.method === 'PUT') {
        const b = await body(req);
        if (b.event) {
          if (typeof b.event.name === 'string' && b.event.name.trim()) config.event.name = b.event.name.trim().slice(0, 60);
          if (b.event.newCode) config.event.code = randomCode();
          if (typeof b.event.code === 'string' && /^[A-Z0-9]{4,12}$/i.test(b.event.code)) config.event.code = b.event.code.toUpperCase();
          if (Number.isFinite(b.event.hours) && b.event.hours > 0) config.event.endsAt = Date.now() + Math.min(24 * 14, b.event.hours) * 3600e3;
        }
        if (Number.isFinite(b.maxUploadGB) && b.maxUploadGB > 0) config.maxUploadGB = Math.min(500, b.maxUploadGB);
        if (typeof b.resolume === 'string' && /^[\w.-]+:\d+$/.test(b.resolume)) config.resolume = b.resolume;
        if (typeof b.yUp === 'boolean') config.yUp = b.yUp;
        if (['big', 'all', 'off'].includes(b.holdMode)) config.holdMode = b.holdMode;
        if (Number.isFinite(b.holdOverMB) && b.holdOverMB >= 1) config.holdOverMB = Math.min(500000, Math.round(b.holdOverMB));
        if (typeof b.ffmpeg === 'string' && b.ffmpeg.trim()) config.ffmpeg = b.ffmpeg.trim();
        if (typeof b.ffprobe === 'string' && b.ffprobe.trim()) config.ffprobe = b.ffprobe.trim();
        if (typeof b.mediaDir === 'string' && b.mediaDir.trim()) { fs.mkdirSync(b.mediaDir.trim(), { recursive: true }); config.mediaDir = b.mediaDir.trim(); }
        if (b.ffmpeg || b.ffprobe) caps = await detectFfmpeg(config.ffmpeg, config.ffprobe);
        if (b.meaning && typeof b.meaning === 'object') {
          const m = b.meaning;
          if (typeof m.url === 'string') {
            const u = m.url.trim().replace(/\/+$/, '');
            if (u && !/^https:\/\/[\w.-]+(:\d+)?(\/[\w./-]*)?$/.test(u)) return fail(res, 400, 'The meaning engine address must start with https://');
            config.meaning.url = u;
          }
          // A new key means a new pairing code; the old one stops working once it's revoked.
          if (m.newKey === true) { config.meaning.key = ''; ensureMeaningKey(); }
          const wasUploads = !!config.meaning.uploads;
          if (typeof m.uploads === 'boolean') config.meaning.uploads = m.uploads;
          if (typeof m.captions === 'boolean') config.meaning.captions = m.captions;
          if (wasUploads !== !!config.meaning.uploads) for (const it of items.values()) if (it.labels) indexItem(it).catch(() => {});
          meaning.catchUp().catch(() => {});
        }
        store.saveConfig();
        await refreshResolume();
        return json(res, 200, adminStatus());
      }
      if (route === '/mapping' && req.method === 'PUT') {
        const b = await body(req);
        const next = {};
        for (const [screenId, m] of Object.entries(b.mapping || {})) {
          if (!m || !(m.layerId || m.layerIndex)) continue;
          next[screenId] = { layerId: Number(m.layerId) || null, layerIndex: Number(m.layerIndex) || null, layerName: String(m.layerName || '').slice(0, 60), clients: m.clients !== false };
        }
        config.mapping = next;
        store.saveConfig();
        return json(res, 200, adminStatus());
      }
      if (route === '/screens/load' && req.method === 'POST') {
        const b = await body(req);
        const cand = screenFileCandidates().find((c) => c.path === b.path) || (b.path === config.screenFile ? { path: b.path } : null);
        if (!cand) return fail(res, 400, 'Pick one of the files found on this computer.');
        try { loadScreenFile(cand.path, cand.label); } catch (e) { return fail(res, 400, e.message); }
        return json(res, 200, adminStatus());
      }
      if (route === '/screens/upload' && req.method === 'POST') {
        const text = await body(req, 50 * 1024 * 1024);
        try {
          const setup = parseScreenSetup(text, String(url.searchParams.get('name') || 'Uploaded setup').slice(0, 60));
          const file = path.join(DATA, 'screen-setup.xml');
          fs.writeFileSync(file, text);
          setup.source = { path: file, loadedAt: Date.now() };
          store.setScreens(setup);
          config.screenFile = file;
          store.saveConfig();
        } catch (e) { return fail(res, 400, e.message); }
        return json(res, 200, adminStatus());
      }
      if (route === '/screens/clear' && req.method === 'POST') {
        store.setScreens(null); config.screenFile = ''; store.saveConfig();
        return json(res, 200, adminStatus());
      }
      if (route === '/items/start-all' && req.method === 'POST') {
        let n = 0;
        for (const it of [...items.values()].sort((a, b) => (a.heldAt || 0) - (b.heldAt || 0))) if (startHeld(it)) n++;
        return json(res, 200, { started: n });
      }
      // ---- meaning search (clips from the app, uploads from here)
      if (route === '/meaning/status') { if (meaning.mode === 'engine') await meaning.usage(); return json(res, 200, meaning.status()); }
      if (route === '/meaning/index' && req.method === 'POST') {
        const b = await body(req, 4 * 1024 * 1024);
        const docs = (Array.isArray(b.docs) ? b.docs : []).slice(0, 3000)
          .filter((d) => d && /^clip-[a-z0-9]{1,16}$/.test(String(d.key)) && typeof d.text === 'string' && d.text.trim())
          .map((d) => ({ id: d.key, text: d.text.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 400), meta: { kind: 'clip' } }));
        return json(res, 200, await meaning.upsert(docs));
      }
      if (route === '/meaning/query' && req.method === 'POST') {
        const b = await body(req);
        const text = String(b.text || '').trim().slice(0, 300);
        if (!text) return json(res, 200, { mode: meaning.mode, matches: [] });
        const prefix = b.scope === 'uploads' ? 'upload-' : 'clip-';
        const r = await meaning.query(text, Math.max(1, Math.min(20, Number(b.topK) || 8)), { prefix });
        return json(res, 200, r);
      }
      const im = route.match(/^\/items\/([\w-]+)(\/retry|\/reload|\/send|\/start)?$/);
      if (im) {
        const it = items.get(im[1]);
        if (!it) return fail(res, 404, 'Not found');
        if (req.method === 'DELETE') { removeItem(it, { keepOutput: true }); return json(res, 200, { ok: true }); }
        if (im[2] === '/start') {
          if (!startHeld(it)) return fail(res, 409, 'This file is not waiting for a start.');
          return json(res, 200, publicItem(it, true));
        }
        if (im[2] === '/retry') {
          if (it.status === 'rejected' || it.status === 'uploading') return fail(res, 409, 'Nothing to retry.');
          if (!it.media) { prepQueue.push(() => prepare(it)); return json(res, 200, publicItem(it, true)); }
          if (!it.screen) { update(it, { status: 'ready', error: '' }); return json(res, 200, publicItem(it, true)); }
          send(it, { screen: it.screen, fit: it.fit, start: true });
          return json(res, 200, publicItem(it, true));
        }
        if (im[2] === '/reload') {
          if (!it.output || !fs.existsSync(it.output.file)) return fail(res, 409, 'The converted file is missing. Use Retry.');
          const sc = screenById(it.screen); const map = config.mapping[it.screen];
          if (!sc || !map) return fail(res, 409, 'That screen is not mapped any more.');
          loadIntoResolume(it, sc, map, currentScreens().comp).catch((e) => update(it, { status: 'failed', error: e.message }));
          return json(res, 200, publicItem(it, true));
        }
        if (im[2] === '/send') {
          const b = await body(req);
          if (!it.media || !fs.existsSync(it.raw)) return fail(res, 409, 'The original upload is gone, so it can\'t be converted again.');
          if (!screenById(b.screen) || !config.mapping[b.screen]) return fail(res, 400, 'Map that screen to a layer first.');
          send(it, { screen: b.screen, fit: b.fit || it.fit, start: true });
          return json(res, 200, publicItem(it, true));
        }
      }
      return fail(res, 404, 'Not found');
    }

    // ---- pages and assets
    if (p === '/' || p === '/index.html') return sendFile(req, res, path.join(PUBLIC, 'index.html'));
    if (p.startsWith('/assets/')) {
      const file = path.join(PUBLIC, path.normalize(p).replace(/^[\\/]+/, ''));
      if (!file.startsWith(path.join(PUBLIC, 'assets'))) { res.writeHead(403); return res.end(); }
      return sendFile(req, res, file);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  } catch (e) {
    if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : 'Something went wrong on the show computer.');
    if (!e.status) log('error', e.stack || e.message);
  }
});

function openStream(req, res, s) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 2000\n\n');
  const entry = { res, ...s };
  streams.add(entry);
  const list = [...items.values()].filter((it) => s.admin || it.session === s.session);
  sse(res, 'snapshot', list.map((it) => publicItem(it, s.admin)));
  req.on('close', () => streams.delete(entry));
}

server.on('upgrade', proxyUpgrade);
server.requestTimeout = 0; // big uploads take as long as they take
server.headersTimeout = 60000;
server.listen(PORT, '0.0.0.0', () => {
  const ips = lanAddresses();
  const lines = [
    '',
    '  IMMINENCE is running',
    '',
    `  Your app:       ${ips.map((ip) => `http://${ip}:${PORT}/vj`).join('  or  ') || `http://localhost:${PORT}/vj`}`,
    `  Your PIN:       ${config.adminPin}`,
    `  Clients open:   ${ips.map((ip) => `http://${ip}:${PORT}/`).join('  or  ') || `http://localhost:${PORT}/`}`,
    `  Event code:     ${config.event.code}`,
    `  Resolume:       ${config.resolume}`,
    `  FFmpeg:         ${caps.ok ? caps.version + (caps.dxv ? ' (DXV ready)' : ' (no DXV encoder: videos will be HAP)') : caps.error}`,
    `  Data folder:    ${DATA}`,
    '',
    '  Keep this window open during the event.',
    '',
  ];
  console.log(lines.join('\n'));
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { store.flush(); process.exit(0); });
