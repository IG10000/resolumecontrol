// Resumable uploads using the tus 1.0 core protocol (tus.io) plus the
// "creation" and "termination" extensions. The browser sends a file in pieces;
// after a Wi-Fi drop it asks how much arrived (HEAD) and carries on from there.
//
//   OPTIONS /files          what the server supports
//   POST    /files          create an upload (Upload-Length, Upload-Metadata)
//   HEAD    /files/:id      how many bytes arrived (Upload-Offset)
//   PATCH   /files/:id      append bytes at Upload-Offset
//   DELETE  /files/:id      cancel
//
// Storage is up to the caller through hooks, so this file only speaks the protocol.

import fs from 'node:fs';
import crypto from 'node:crypto';

export const TUS_VERSION = '1.0.0';

export function parseMetadata(header) {
  const out = {};
  for (const pair of String(header || '').split(',')) {
    const [k, v] = pair.trim().split(/\s+/);
    if (!k) continue;
    try { out[k] = v ? Buffer.from(v, 'base64').toString('utf8') : ''; } catch { out[k] = ''; }
  }
  return out;
}

/**
 * hooks:
 *   authorize(req) -> context | null         who is uploading (null = 401)
 *   create({ length, metadata, context, req }) -> { id, path } | throws { status, message }
 *   get(id) -> { id, path, length, offset, context } | null
 *   setOffset(id, offset)
 *   complete(id)                              all bytes arrived
 *   remove(id)
 *   maxSize                                   bytes
 */
export function createTusHandler(base, hooks) {
  const locks = new Set();
  const common = (res) => {
    res.setHeader('Tus-Resumable', TUS_VERSION);
    res.setHeader('Access-Control-Expose-Headers', 'Location, Upload-Offset, Upload-Length, Tus-Resumable, Tus-Version, Tus-Max-Size, Tus-Extension');
    res.setHeader('Cache-Control', 'no-store');
  };
  const fail = (res, status, message) => { common(res); res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(message || ''); };

  return async function handle(req, res, pathname) {
    if (pathname !== base && !pathname.startsWith(base + '/')) return false;
    const id = pathname.slice(base.length).replace(/^\/+/, '');
    if (req.method === 'OPTIONS') {
      common(res);
      res.writeHead(204, { 'Tus-Version': TUS_VERSION, 'Tus-Extension': 'creation,termination', 'Tus-Max-Size': String(hooks.maxSize()) });
      res.end();
      return true;
    }
    if (req.headers['tus-resumable'] !== TUS_VERSION) {
      res.setHeader('Tus-Version', TUS_VERSION);
      fail(res, 412, 'Unsupported tus version');
      req.resume();
      return true;
    }
    const context = await hooks.authorize(req);
    if (!context) { fail(res, 401, 'Your session has ended. Enter the event code again.'); req.resume(); return true; }

    if (req.method === 'POST' && !id) {
      const length = Number(req.headers['upload-length']);
      if (!Number.isSafeInteger(length) || length < 0) { fail(res, 400, 'Upload-Length missing'); req.resume(); return true; }
      if (length > hooks.maxSize()) { fail(res, 413, 'This file is larger than the event allows.'); req.resume(); return true; }
      try {
        const up = await hooks.create({ length, metadata: parseMetadata(req.headers['upload-metadata']), context, req });
        req.resume();
        common(res);
        res.writeHead(201, { Location: `${base}/${up.id}`, 'Upload-Offset': '0' });
        res.end();
      } catch (e) {
        req.resume();
        fail(res, e.status || 500, e.message || 'Could not start the upload');
      }
      return true;
    }

    const up = id ? hooks.get(id) : null;
    if (!up || !sameOwner(up.context, context)) { fail(res, 404, 'Upload not found'); req.resume(); return true; }

    if (req.method === 'HEAD') {
      common(res);
      res.writeHead(200, { 'Upload-Offset': String(up.offset), 'Upload-Length': String(up.length) });
      res.end();
      return true;
    }
    if (req.method === 'DELETE') {
      req.resume();
      await hooks.remove(id);
      common(res); res.writeHead(204); res.end();
      return true;
    }
    if (req.method === 'PATCH') {
      if ((req.headers['content-type'] || '') !== 'application/offset+octet-stream') { fail(res, 415, 'Wrong content type'); req.resume(); return true; }
      const at = Number(req.headers['upload-offset']);
      if (at !== up.offset) {
        common(res);
        res.writeHead(409, { 'Upload-Offset': String(up.offset), 'Content-Type': 'text/plain' });
        res.end('Offset mismatch');
        req.resume();
        return true;
      }
      if (locks.has(id)) { fail(res, 423, 'This upload is already receiving data'); req.resume(); return true; }
      locks.add(id);
      let offset = up.offset;
      const out = fs.createWriteStream(up.path, { flags: 'r+', start: offset });
      let tooMuch = false;
      const done = new Promise((resolve) => {
        let finished = false;
        const finish = () => { if (finished) return; finished = true; out.end(() => resolve()); };
        req.on('data', (chunk) => {
          if (offset + chunk.length > up.length) { tooMuch = true; req.unpipe?.(); finish(); req.destroy(); return; }
          offset += chunk.length;
          if (!out.write(chunk)) { req.pause(); out.once('drain', () => req.resume()); }
        });
        req.on('end', finish);
        req.on('aborted', finish);
        req.on('close', finish);
        req.on('error', finish);
        out.on('error', () => { finish(); });
      });
      await done;
      locks.delete(id);
      // Trust only what is on disk.
      let onDisk = offset;
      try { onDisk = Math.min(fs.statSync(up.path).size, offset); } catch { /* keep */ }
      hooks.setOffset(id, onDisk);
      if (tooMuch) { if (!res.headersSent) fail(res, 400, 'More data than announced'); return true; }
      if (!res.writableEnded && !res.destroyed) {
        common(res);
        res.writeHead(204, { 'Upload-Offset': String(onDisk) });
        res.end();
      }
      if (onDisk === up.length) await hooks.complete(id);
      return true;
    }
    fail(res, 405, 'Method not allowed');
    req.resume();
    return true;
  };
}

function sameOwner(a, b) { return a && b && a.session === b.session; }

export const newId = () => crypto.randomBytes(9).toString('base64url');
