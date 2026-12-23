// Settings, uploads and sessions, kept as small JSON files in the Drop data folder.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export function defaultDataDir() {
  return path.join(os.homedir(), 'Documents', 'Imminence Drop');
}

const randomCode = (n = 6) => {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
  let s = '';
  for (const b of crypto.randomBytes(n)) s += A[b % A.length];
  return s;
};
export const randomPin = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');
export { randomCode };

export function slug(s, max = 40) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 _.-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).replace(/[ .]+$/, '') || 'untitled';
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export function openStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dirs = {
    data: dataDir,
    incoming: path.join(dataDir, 'incoming'),
    previews: path.join(dataDir, 'previews'),
    media: path.join(dataDir, 'media'),
  };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

  const files = {
    config: path.join(dataDir, 'drop-config.json'),
    items: path.join(dataDir, 'items.json'),
    sessions: path.join(dataDir, 'sessions.json'),
    screens: path.join(dataDir, 'screens.json'),
  };

  const defaults = {
    resolume: '127.0.0.1:8080',
    ffmpeg: 'ffmpeg',
    ffprobe: 'ffprobe',
    mediaDir: dirs.media,
    adminPin: randomPin(),
    event: { name: 'Tonight\'s event', code: randomCode(), endsAt: Date.now() + 24 * 3600e3 },
    maxUploadGB: 50,
    mapping: {},
    yUp: false,
    colorName: 'Orange',
    // Big files wait for the VJ to press Start before converting, so the
    // conversion never takes CPU from Arena at a bad moment.
    holdMode: 'big',   // 'big' | 'all' | 'off'
    holdOverMB: 500,
    screenFile: '',
  };
  const config = { ...defaults, ...readJson(files.config, {}) };
  config.event = { ...defaults.event, ...(config.event || {}) };
  writeJsonAtomic(files.config, config);

  const items = new Map((readJson(files.items, []) || []).map((x) => [x.id, x]));
  const sessions = new Map(Object.entries(readJson(files.sessions, {})));
  let screens = readJson(files.screens, null);

  // An upload or a conversion that was running when the helper stopped can't
  // carry on by itself; mark it so it can be resumed or retried.
  for (const it of items.values()) {
    if (it.status === 'checking' || it.status === 'converting' || it.status === 'loading' || it.status === 'queued') {
      it.status = it.status === 'checking' ? 'uploaded' : 'failed';
      if (it.status === 'failed') it.error = 'Drop was restarted during this step. Tap Retry.';
      it.progress = 0;
    }
  }

  let saveTimer = null;
  const saveItems = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => writeJsonAtomic(files.items, [...items.values()]), 150);
  };
  const flush = () => { clearTimeout(saveTimer); writeJsonAtomic(files.items, [...items.values()]); };

  return {
    dirs,
    config,
    items,
    sessions,
    get screens() { return screens; },
    setScreens(s) { screens = s; writeJsonAtomic(files.screens, s); },
    saveConfig() { writeJsonAtomic(files.config, config); },
    saveItems,
    saveSessions() { writeJsonAtomic(files.sessions, Object.fromEntries(sessions)); },
    flush,
  };
}
