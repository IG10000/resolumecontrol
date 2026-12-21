// Mock Resolume Arena 7.x webserver.
//
// Emulates the parts of the Resolume REST + WebSocket API that the Imminence
// controller uses, so the app can be developed and tested without Arena.
// Behaviour follows the official API reference (resolume.com/docs/restapi)
// and Resolume's own open source example app.
//
//   node mock-resolume.mjs [--port 8080] [--effect-base 0|1]
//
// Then open http://localhost:8080/imminence/
//
// The model and API behaviour live in mock-core.mjs (also used by the demo
// pages); this file is the Node web server around it.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createMock } from './mock-core.mjs';
import { acceptWebSocket } from './mini-ws.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(here, '..', 'imminence');

const args = process.argv.slice(2);
const argVal = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const PORT = parseInt(argVal('--port', process.env.PORT || '8080'), 10);
// Which index the mock treats as the first effect in effect offset paths.
// Real Resolume's convention isn't documented, so the app calibrates itself;
// tests run the mock both ways.
const EFFECT_BASE = parseInt(argVal('--effect-base', process.env.EFFECT_BASE || '0'), 10);
const QUIET = args.includes('--quiet');
// Real Arena may select a clip when a file is opened into it; this flag mimics that.
const SELECT_ON_OPEN = args.includes('--select-on-open');
const log = (...a) => { if (!QUIET) console.log(...a); };

const mock = createMock({ effectBase: EFFECT_BASE, selectOnOpen: SELECT_ON_OPEN, log });

// ---------------------------------------------------------------------------
// Thumbnails: generated PNGs
// ---------------------------------------------------------------------------

const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function hsl(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
}
const pngCache = new Map();
function thumbPng(hue, seed = 0) {
  const key = hue + ':' + seed;
  if (pngCache.has(key)) return pngCache.get(key);
  const W = 160, H = 90;
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 0; x < W; x++) {
      const d = Math.hypot(x - W / 2, (y - H / 2) * 1.6) / 90;
      const ring = 0.5 + 0.5 * Math.sin(d * 9 - seed);
      const vignette = Math.max(0, 1 - d * 0.95);
      const [r, g, b] = hsl((hue + x * 0.25) % 360, 0.42, 0.05 + 0.42 * ring * vignette * vignette);
      const o = y * (W * 3 + 1) + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  pngCache.set(key, png);
  return png;
}


// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.ico': 'image/x-icon' };

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}
function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); }
function empty(res, code = 204) { res.writeHead(code); res.end(); }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);
  log(req.method, p);

  if (p.startsWith('/api/v1')) {
    const raw = await readBody(req);
    const r = mock.rest(req.method, p.slice('/api/v1'.length) || '/', raw, req.headers['content-type'] || '');
    if (r.json !== undefined) return json(res, r.status, r.json);
    if (r.text !== undefined) { res.writeHead(r.status, { 'Content-Type': 'text/plain' }); return res.end(r.text); }
    if (r.image) { res.writeHead(r.status, { 'Content-Type': r.image.type, 'Cache-Control': r.image.cache }); return res.end(thumbPng(r.image.hue, r.image.seed)); }
    return empty(res, r.status);
  }

  // Test hook: drop every WebSocket connection (simulates Wi-Fi loss).
  if (p === '/__mock/drop') { mock.dropAll(); return empty(res); }
  // Test hook: every filled clip with the file it was opened from (Drop tests).
  if (p === '/__mock/sources') return json(res, 200, mock.sources());

  // Static app files.
  if (p === '/' || p === '/index.html') { res.writeHead(302, { Location: '/imminence/' }); return res.end(); }
  if (p.startsWith('/imminence')) {
    let rel = p.slice('/imminence'.length) || '/';
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(APP_DIR, path.normalize(rel));
    if (!file.startsWith(APP_DIR)) return empty(res, 403);
    fs.readFile(file, (err, data) => {
      if (err) return empty(res, 404);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
    return;
  }
  empty(res, 404);
});

// ---------------------------------------------------------------------------
// WebSocket server
// ---------------------------------------------------------------------------

// Uses the "ws" package when it's installed (npm install in dev/), otherwise
// the small built-in one in mini-ws.mjs. Either way no install is needed.
let WebSocketServer = null;
try { ({ WebSocketServer } = await import('ws')); } catch { /* built-in fallback */ }
const wss = WebSocketServer ? new WebSocketServer({ noServer: true }) : null;

function attach(ws) {
  const c = mock.connect((text) => { if (ws.readyState === 1) ws.send(text); }, () => ws.terminate());
  ws.on('message', (data) => c.message(data));
  ws.on('close', () => c.close());
}

server.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith('/api/v1')) { socket.destroy(); return; }
  if (wss) { wss.handleUpgrade(req, socket, head, attach); return; }
  const ws = acceptWebSocket(req, socket, head);
  if (ws) attach(ws);
});

server.listen(PORT, () => {
  console.log(`Mock Resolume Arena 7.23 on http://localhost:${PORT}  (effect offset base ${EFFECT_BASE})`);
  console.log(`Open the controller at http://localhost:${PORT}/imminence/`);
});
