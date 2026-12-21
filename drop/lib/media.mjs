// Everything FFmpeg: finding it, reading files, choosing the output format,
// converting, and making light previews for phones.
//
// Output rules (Resolume plays all of these natively):
//   video, no transparency  -> DXV Normal Quality (DXT1) in .mov   (needs FFmpeg with the dxv encoder)
//                              HAP in .mov if this FFmpeg has no dxv encoder
//   video with transparency -> HAP Alpha in .mov
//   still image             -> PNG (keeps transparency)
//   animated GIF            -> treated as video
//   audio only              -> WAV (PCM)
// Audio inside a video becomes uncompressed PCM, like Alley does.
//
// The client's Fit / Fill / Stretch choice is baked in: the output frame is
// exactly the size of the area the chosen screen reads from the composition.

import { spawn, execFile } from 'node:child_process';
import os from 'node:os';

// Only plain media containers are opened. Playlist and script-like formats
// (HLS, concat, subtitles...) can point FFmpeg at other files, so they're refused.
export const FORMAT_WHITELIST = [
  'mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2', 'matroska', 'webm', 'avi', 'mpegts', 'mpeg', 'mpegvideo', 'flv', 'asf',
  'mxf', 'dv', 'h264', 'hevc', 'm4v', 'ogg', 'wav', 'w64', 'aiff', 'mp3', 'aac', 'flac', 'gif', 'image2',
  'png_pipe', 'jpeg_pipe', 'webp_pipe', 'bmp_pipe', 'tiff_pipe', 'psd_pipe', 'dpx_pipe', 'exr_pipe', 'j2k_pipe',
  'qoi_pipe', 'gem_pipe', 'pam_pipe', 'pgm_pipe', 'ppm_pipe', 'svg_pipe', 'apng', 'ivf', 'nut', 'yuv4mpegpipe', 'hap', 'caf',
];
const SAFE_INPUT = ['-protocol_whitelist', 'file', '-format_whitelist', FORMAT_WHITELIST.join(',')];

const ALPHA_PIX = /^(yuva|rgba|bgra|argb|abgr|ya8|ya16|gbrap|pal8|rgba64|bgra64)/;
const IMAGE_CODECS = new Set(['png', 'mjpeg', 'jpegls', 'webp', 'bmp', 'tiff', 'psd', 'dpx', 'exr', 'jpeg2000', 'qoi', 'targa', 'pam', 'pgm', 'ppm', 'svg', 'hdr', 'jpegxl']);

function run(bin, args, { timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); return reject(err); }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** What this FFmpeg can do. */
export async function detectFfmpeg(ffmpeg, ffprobe) {
  const out = { ok: false, ffmpeg, ffprobe, version: '', dxv: false, hap: false, h264: null, vp8: false, png: false, probe: false, error: '' };
  try {
    const v = await run(ffmpeg, ['-hide_banner', '-version']);
    out.version = (v.stdout.match(/ffmpeg version (\S+)/) || [])[1] || 'unknown';
    const e = await run(ffmpeg, ['-hide_banner', '-encoders']);
    const has = (name) => new RegExp(`^\\s*V\\S*\\s+${name}\\s`, 'm').test(e.stdout);
    out.dxv = has('dxv');
    out.hap = has('hap');
    out.png = has('png');
    out.h264 = ['libx264', 'h264_mf', 'libopenh264', 'h264_nvenc', 'h264_qsv', 'h264_amf'].find(has) || null;
    out.vp8 = has('libvpx');
    out.mjpeg = has('mjpeg');
    out.ok = out.hap && out.png;
    if (!out.ok) out.error = 'This FFmpeg has no HAP or PNG encoder. Install a full FFmpeg build.';
  } catch (err) {
    out.error = `FFmpeg not found at "${ffmpeg}". Install FFmpeg or set its path in Drop settings.`;
    return out;
  }
  try { await run(ffprobe, ['-hide_banner', '-version']); out.probe = true; } catch { out.ok = false; out.error = `ffprobe not found at "${ffprobe}".`; }
  return out;
}

export async function probe(ffprobe, file) {
  const { stdout } = await run(ffprobe, ['-v', 'error', ...SAFE_INPUT, '-show_format', '-show_streams', '-of', 'json', file], { timeout: 60000 })
    .catch((e) => { const err = new Error(cleanFfError(e.stderr) || 'Not a video, picture or sound file we can read.'); err.user = true; throw err; });
  let info;
  try { info = JSON.parse(stdout); } catch { const err = new Error('Not a video, picture or sound file we can read.'); err.user = true; throw err; }
  return info;
}

function cleanFfError(s) {
  const line = String(s || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || '';
  if (/Invalid data found|could not find codec|no such file|not whitelisted|Protocol not on whitelist|format not on whitelist/i.test(line)) return 'Not a video, picture or sound file we can read.';
  return line.replace(/^.*?:\s*/, '').slice(0, 160);
}

const fps = (r) => { const [a, b] = String(r || '0/1').split('/').map(Number); return b ? a / b : a || 0; };

/** video | still | audio, plus the facts conversion needs. */
export function classify(info) {
  const streams = (info && info.streams) || [];
  const fmt = (info && info.format && info.format.format_name) || '';
  const video = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const audio = streams.find((s) => s.codec_type === 'audio');
  const duration = Number((info.format && info.format.duration) || (video && video.duration) || (audio && audio.duration) || 0);
  if (/pdf/i.test(fmt)) return { kind: 'unsupported', reason: 'PDFs and slides are not supported yet. Please export them as pictures or a video.' };
  if (!video && !audio) return { kind: 'unsupported', reason: 'Not a video, picture or sound file we can read.' };
  if (!video) return { kind: 'audio', duration, audio: true };
  const frames = Number(video.nb_frames || 0);
  const isImageCodec = IMAGE_CODECS.has(video.codec_name);
  const isGif = video.codec_name === 'gif';
  const imageFormat = /(_pipe|image2)$/.test(fmt) || fmt === 'image2';
  let kind = 'video';
  if (isGif) kind = frames > 1 || duration > 0.2 ? 'video' : 'still';
  else if (isImageCodec && (imageFormat || frames <= 1) && !(duration > 1 && frames > 1)) kind = 'still';
  const rotate = Number((video.tags && video.tags.rotate) || ((video.side_data_list || []).find((d) => d.rotation !== undefined) || {}).rotation || 0);
  let w = video.width, h = video.height;
  if (Math.abs(rotate) % 180 === 90) [w, h] = [h, w];
  return {
    kind, width: w, height: h, duration, fps: fps(video.avg_frame_rate) || fps(video.r_frame_rate),
    codec: video.codec_name, pixFmt: video.pix_fmt || '', mayHaveAlpha: ALPHA_PIX.test(video.pix_fmt || '') || isGif,
    audio: !!audio && kind === 'video', format: fmt,
  };
}

/** Looks at real pixels: many "4444" files carry an alpha channel that is fully solid. */
export async function hasRealAlpha(ffmpeg, file, kind) {
  const args = ['-hide_banner', '-nostats', ...SAFE_INPUT];
  if (kind === 'video') args.push('-t', '10');
  args.push('-i', file, '-an',
    '-vf', `${kind === 'video' ? 'fps=2,' : ''}format=rgba,alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YMIN`,
    '-f', 'null', '-');
  try {
    const { stderr } = await run(ffmpeg, args, { timeout: 120000 });
    const mins = [...stderr.matchAll(/lavfi\.signalstats\.YMIN=(\d+)/g)].map((m) => Number(m[1]));
    return mins.length > 0 && Math.min(...mins) < 250;
  } catch {
    return false;
  }
}

const up = (v, m) => Math.ceil(v / m) * m;

/**
 * Plans the output for one item.
 * region: { w, h } pixels of composition the screen reads; fit: fit | fill | stretch
 */
export function planOutput(media, { region, fit, alpha, caps }) {
  const W = Math.max(2, Math.round(region.w)), H = Math.max(2, Math.round(region.h));
  if (media.kind === 'audio') return { kind: 'audio', ext: 'wav', codec: 'pcm', label: 'WAV' };
  if (media.kind === 'still') return { kind: 'still', ext: 'png', codec: 'png', label: 'PNG', alpha, frame: { w: W, h: H }, content: { w: W, h: H }, fit };
  let codec, label, block;
  if (alpha) { codec = 'hap_alpha'; label = 'HAP Alpha'; block = 4; }
  else if (caps.dxv) { codec = 'dxv'; label = 'DXV Normal Quality'; block = 16; }
  else { codec = 'hap'; label = 'HAP'; block = 4; }
  // The frame is padded (centred) up to the block size the codec needs; the
  // picture itself stays exactly the screen's size and position.
  return { kind: 'video', ext: 'mov', codec, label, alpha, frame: { w: up(W, block), h: up(H, block) }, content: { w: W, h: H }, fit, audio: !!media.audio };
}

/** FFmpeg filter that places the picture like Resolume's Fit / Fill / Stretch, then pads. */
export function placementFilter(plan) {
  const { w, h } = plan.content;
  const F = plan.frame;
  const bg = plan.alpha ? 'black@0' : 'black';
  const parts = [];
  if (plan.fit === 'stretch') parts.push(`scale=${w}:${h}:flags=lanczos`);
  else if (plan.fit === 'fill') parts.push(`scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos`, `crop=${w}:${h}`);
  else parts.push(`scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos`, `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=${bg}`);
  parts.push('setsar=1');
  if (F.w !== w || F.h !== h) parts.push(`pad=${F.w}:${F.h}:(ow-iw)/2:(oh-ih)/2:color=${bg}`);
  return parts;
}

export function convertArgs(input, output, plan, media) {
  const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', ...SAFE_INPUT, '-i', input];
  if (plan.kind === 'audio') return [...args, '-vn', '-map', '0:a:0', '-c:a', 'pcm_s16le', '-ar', '48000', output];
  const vf = ['format=rgba', ...placementFilter(plan)];
  if (plan.kind === 'still') {
    vf.push(plan.alpha ? 'format=rgba' : 'format=rgb24');
    return [...args, '-map', '0:v:0', '-frames:v', '1', '-vf', vf.join(','), '-c:v', 'png', output];
  }
  vf.push('format=rgba');
  const out = [...args, '-map', '0:v:0', '-vf', vf.join(',')];
  if (media.codec === 'gif') out.splice(out.indexOf('-i'), 0, '-ignore_loop', '1');
  if (plan.codec === 'dxv') out.push('-c:v', 'dxv', '-format', 'dxt1');
  else if (plan.codec === 'hap_alpha') out.push('-c:v', 'hap', '-format', 'hap_alpha');
  else out.push('-c:v', 'hap', '-format', 'hap');
  if (plan.audio) out.push('-map', '0:a:0?', '-c:a', 'pcm_s16le', '-ar', '48000');
  else out.push('-an');
  out.push('-f', 'mov', output);
  return out;
}

/** Small file the client's phone can play, to preview framing. Transparency shows as black, like an empty LED. */
export function proxyArgs(input, output, media, caps) {
  const args = ['-hide_banner', '-nostdin', '-y', '-nostats', ...SAFE_INPUT];
  const flatten = '[0:v]scale=w=640:h=640:force_original_aspect_ratio=decrease:force_divisible_by=2,format=rgba,split[a][b];[a]drawbox=c=black:t=fill[bg];[bg][b]overlay=format=auto';
  if (media.kind === 'still') {
    return [...args, '-i', input, '-filter_complex', flatten + ',format=rgb24[o]', '-map', '[o]', '-frames:v', '1', '-c:v', 'png', output];
  }
  if (media.codec === 'gif') args.push('-ignore_loop', '1');
  args.push('-t', '30', '-i', input, '-filter_complex', flatten + ',format=yuv420p[o]', '-map', '[o]', '-an');
  if (output.endsWith('.webm')) return [...args, '-c:v', 'libvpx', '-b:v', '900k', '-deadline', 'realtime', '-cpu-used', '8', output];
  const enc = caps.h264;
  args.push('-c:v', enc);
  if (enc === 'libx264') args.push('-preset', 'veryfast', '-crf', '27');
  else args.push('-b:v', '1200k');
  return [...args, '-movflags', '+faststart', output];
}

/** A still from the converted file (decoded back, so it shows what Resolume will get). */
export function thumbArgs(input, output, media) {
  const args = ['-hide_banner', '-nostdin', '-y', '-nostats', ...SAFE_INPUT];
  if (media.kind === 'video' && media.duration > 2) args.push('-ss', '1');
  return [...args, '-i', input, '-frames:v', '1', '-filter_complex',
    '[0:v]scale=w=480:h=480:force_original_aspect_ratio=decrease,format=rgba,split[a][b];[a]drawbox=c=black:t=fill[bg];[bg][b]overlay=format=auto,format=rgb24[o]',
    '-map', '[o]', '-c:v', 'png', output];
}

/** Runs FFmpeg at low priority so the show keeps its CPU. onProgress gets 0..1. */
export function ffmpegJob(ffmpeg, args, { duration = 0, onProgress, lowPriority = true } = {}) {
  let child;
  const promise = new Promise((resolve, reject) => {
    child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (lowPriority) { try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed: fine */ } }
    let err = '';
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        const m = line.match(/^out_time_us=(\d+)/);
        if (m && duration > 0 && onProgress) onProgress(Math.min(0.99, Number(m[1]) / 1e6 / duration));
      }
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-8000); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) return resolve();
      const e = new Error(signal ? 'Conversion was stopped' : `Conversion failed: ${cleanFfError(err) || 'FFmpeg error ' + code}`);
      e.stderr = err;
      reject(e);
    });
  });
  promise.cancel = () => { try { child && child.kill(); } catch { /* gone */ } };
  return promise;
}
