// Labels for each client upload, made on this computer with FFmpeg, so they
// work with no internet and cost nothing:
//
//   colours     gold, red, blue, black and white…  (from the real pixels)
//   light       dark / bright, colourful / muted
//   movement    still, calm, slow, fast, flashing  (from frames 1/4 s apart)
//   shape       landscape, portrait, square, ultra wide, transparent
//   kind        video, picture, sound, short loop
//   words       from the file name ("EKO_logo_reveal_v2.mov" -> eko, logo, reveal)
//
// Words for *what* a picture shows ("a dancer on stage") need an AI that can
// look at pictures. That is optional and lives in meaning.mjs (describe()).

import { spawn } from 'node:child_process';
import os from 'node:os';
import { FORMAT_WHITELIST } from './media.mjs';

const SAFE_INPUT = ['-protocol_whitelist', 'file', '-format_whitelist', FORMAT_WHITELIST.join(',')];
const SIZE = 24; // each sampled frame is shrunk to 24x24: enough for colour and movement

/** Raw RGBA frames from FFmpeg, on a pipe. */
function grab(ffmpeg, file, media, { timeout = 60000 } = {}) {
  const args = ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', ...SAFE_INPUT];
  let vf;
  if (media.kind === 'still') vf = `scale=${SIZE}:${SIZE}:flags=area,format=rgba`;
  else {
    // Up to 24 frames, 4 a second, from the first 6 seconds.
    args.push('-t', '6');
    vf = `fps=4,scale=${SIZE}:${SIZE}:flags=area,format=rgba`;
  }
  if (media.codec === 'gif') args.push('-ignore_loop', '1');
  args.push('-i', file, '-an', '-vf', vf, '-frames:v', media.kind === 'still' ? '1' : '24', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1');
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch { /* fine */ }
    const chunks = [];
    let err = '';
    const t = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, timeout);
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) => { clearTimeout(t); reject(e); });
    child.on('close', (code) => {
      clearTimeout(t);
      const buf = Buffer.concat(chunks);
      const n = Math.floor(buf.length / (SIZE * SIZE * 4));
      if (!n) return reject(new Error(err.trim() || 'No frames: ' + code));
      const frames = [];
      for (let i = 0; i < n; i++) frames.push(buf.subarray(i * SIZE * SIZE * 4, (i + 1) * SIZE * SIZE * 4));
      resolve(frames);
    });
  });
}

function hsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

/** One pixel's colour word. Gold is a dim, warm yellow; LED people say gold. */
function colourWord({ h, s, v }) {
  if (v < 0.14) return 'black';
  if (s < 0.16) return v > 0.78 ? 'white' : 'grey';
  if (h < 14 || h >= 345) return 'red';
  if (h < 33) return v < 0.55 && s > 0.4 ? 'brown' : 'orange';
  if (h < 56) return s > 0.35 && v < 0.9 ? 'gold' : 'yellow';
  if (h < 75) return 'yellow';
  if (h < 160) return 'green';
  if (h < 195) return 'teal';
  if (h < 255) return 'blue';
  if (h < 290) return 'purple';
  return 'pink';
}

/** Pure maths on frames, so it can be tested without FFmpeg. */
export function analyse(frames, { alphaKnown = false } = {}) {
  const counts = {};
  let pixels = 0, vSum = 0, sSum = 0, transparent = 0;
  for (const f of frames) {
    for (let i = 0; i < f.length; i += 4) {
      const a = f[i + 3];
      if (a < 40) { transparent++; continue; }
      const c = hsv(f[i], f[i + 1], f[i + 2]);
      pixels++; vSum += c.v; sSum += c.s;
      const w = colourWord(c);
      counts[w] = (counts[w] || 0) + 1;
    }
  }
  const total = frames.length * SIZE * SIZE;
  const out = { colours: [], light: [], movement: null, transparentShare: total ? transparent / total : 0 };
  if (pixels) {
    const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    // Main colours: anything covering 12% or more, black last (most LED content has a black background).
    const main = ranked.filter(([, n]) => n / pixels >= 0.12).map(([w]) => w);
    const colourful = ranked.filter(([w, n]) => !['black', 'white', 'grey'].includes(w) && n / pixels >= 0.12);
    if (!colourful.length && main.length) main.push('black and white');
    out.colours = main.sort((a, b) => (a === 'black') - (b === 'black')).slice(0, 4);
    const v = vSum / pixels, s = sSum / pixels;
    if (v < 0.28) out.light.push('dark');
    else if (v > 0.66) out.light.push('bright');
    if (s > 0.55 && colourful.length >= 2) out.light.push('colourful');
    else if (s < 0.22 && colourful.length) out.light.push('muted');
  }
  if (frames.length >= 3) {
    // Average change between frames 1/4 s apart, and how jumpy that change is.
    const diffs = [];
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1], b = frames[i];
      let d = 0;
      for (let p = 0; p < a.length; p += 4) d += (Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2])) / 765;
      diffs.push(d / (a.length / 4));
    }
    const mean = diffs.reduce((x, y) => x + y, 0) / diffs.length;
    const jumps = diffs.filter((d) => d > Math.max(0.12, mean * 2.2)).length;
    let brightSwings = 0;
    const lum = frames.map((f) => { let s = 0; for (let p = 0; p < f.length; p += 4) s += f[p] + f[p + 1] + f[p + 2]; return s / (f.length / 4) / 765; });
    for (let i = 2; i < lum.length; i++) if (Math.abs(lum[i] - lum[i - 1]) > 0.18 && Math.sign(lum[i] - lum[i - 1]) !== Math.sign(lum[i - 1] - lum[i - 2])) brightSwings++;
    if (brightSwings >= 3) out.movement = 'flashing';
    else if (mean < 0.004) out.movement = 'still';
    else if (mean < 0.025) out.movement = 'calm';
    else if (mean < 0.07) out.movement = 'slow';
    else out.movement = 'fast';
    out.cuts = jumps;
    out.motion = Math.round(mean * 1000) / 1000;
  }
  if (alphaKnown) out.transparentShare = Math.max(out.transparentShare, 0.01);
  return out;
}

const STOP = new Set(['final', 'copy', 'new', 'edit', 'export', 'render', 'v', 'version', 'mov', 'mp4', 'png', 'jpg', 'jpeg', 'img', 'image', 'video', 'vid', 'file', 'untitled', 'the', 'and', 'of', 'for', 'a', 'an', 'to', 'in', 'on', 'with', 'hd', 'fhd', 'uhd', '4k', '1080p', '720p', 'fps', 'dxv', 'hap', 'prores', 'h264', 'h265', 'whatsapp', 'screen', 'recording', 'dsc', 'mvi', 'at', 'pxl', 'img', 'photo', 'pic', 'clip', 'trim', 'compressed']);
export function nameWords(name) {
  return String(name || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/whats ?app|screen ?shot|screen ?recording|snap ?chat|insta ?gram|tik ?tok|capcut/gi, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !STOP.has(w) && !/^\d+$/.test(w) && !/^v\d+$/.test(w) && !/^\d+(x\d+)?p?$/.test(w))
    .slice(0, 6);
}

/** Labels from what's known without looking at pixels. */
export function basicLabels(it) {
  const m = it.media || {};
  const out = [];
  if (m.kind === 'audio') out.push('sound');
  else if (m.kind === 'still') out.push('picture');
  else if (m.kind === 'video') out.push('video');
  if (m.width && m.height) {
    const r = m.width / m.height;
    if (r > 2.2) out.push('ultra wide');
    else if (r > 1.15) out.push('landscape');
    else if (r < 0.87) out.push('portrait');
    else out.push('square');
  }
  if (it.alpha) out.push('transparent');
  if (m.kind === 'video' && m.duration) {
    if (m.duration <= 12) out.push('short loop');
    else if (m.duration >= 120) out.push('long');
  }
  if (m.audio && m.kind === 'video') out.push('has sound');
  return out;
}

/** Everything together, best first, no repeats. */
export async function labelUpload(ffmpeg, it) {
  const labels = [];
  const pixels = it.media && it.media.kind !== 'audio';
  let a = null;
  if (pixels) {
    try { a = analyse(await grab(ffmpeg, it.raw, it.media), { alphaKnown: !!it.alpha }); } catch { a = null; }
  }
  if (a) {
    labels.push(...a.colours);
    labels.push(...a.light);
    if (a.movement && it.media.kind === 'video') labels.push(a.movement);
  }
  labels.push(...basicLabels(it));
  labels.push(...nameWords(it.name));
  const seen = new Set();
  return { labels: labels.filter((l) => l && !seen.has(l) && seen.add(l)).slice(0, 14), stats: a ? { motion: a.motion, cuts: a.cuts } : null };
}

/** One small JPEG from the file (for the optional picture reader). */
export function jpegFrame(ffmpeg, file, media, { timeout = 30000 } = {}) {
  const args = ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', ...SAFE_INPUT];
  if (media.kind === 'video' && media.duration > 2) args.push('-ss', String(Math.min(3, media.duration / 3)));
  if (media.codec === 'gif') args.push('-ignore_loop', '1');
  args.push('-i', file, '-an', '-frames:v', '1', '-vf', 'scale=384:384:force_original_aspect_ratio=decrease,format=yuvj420p', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '5', 'pipe:1');
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch { /* fine */ }
    const chunks = [];
    const t = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, timeout);
    child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', (e) => { clearTimeout(t); reject(e); });
    child.on('close', () => { clearTimeout(t); const b = Buffer.concat(chunks); b.length ? resolve(b) : reject(new Error('No picture')); });
  });
}
