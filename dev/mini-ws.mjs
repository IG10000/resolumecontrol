// A small WebSocket server (RFC 6455) with no dependencies, enough for the
// mock: text frames, ping/pong, close. Used when the "ws" package isn't
// installed, so the mock needs no npm install at all.

import crypto from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}

/** Accept an HTTP upgrade. Returns a ws-like object: send(), on('message'|'close'), terminate(), readyState. */
export function acceptWebSocket(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') { socket.destroy(); return null; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);

  const handlers = { message: [], close: [] };
  const ws = {
    readyState: 1,
    send(text) { if (ws.readyState === 1) socket.write(frame(0x1, Buffer.from(String(text)))); },
    on(ev, fn) { (handlers[ev] || (handlers[ev] = [])).push(fn); },
    terminate() { socket.destroy(); },
    close() { if (ws.readyState === 1) { socket.write(frame(0x8, Buffer.alloc(0))); ws.readyState = 2; socket.end(); } },
  };
  let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  let parts = [];
  const finish = () => { if (ws.readyState === 3) return; ws.readyState = 3; for (const fn of handlers.close) fn(); };
  socket.on('close', finish);
  socket.on('error', finish);
  socket.on('data', (d) => { buf = Buffer.concat([buf, d]); parse(); });
  function parse() {
    while (buf.length >= 2) {
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let payload = buf.subarray(off + (masked ? 4 : 0), need);
      if (masked) { const m = buf.subarray(off, off + 4); payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3]; }
      buf = buf.subarray(need);
      if (op === 0x8) { ws.close(); socket.destroy(); return; }
      if (op === 0x9) { socket.write(frame(0xA, payload)); continue; }
      if (op === 0xA) continue;
      if (op === 0x1 || op === 0x2 || op === 0x0) {
        parts.push(payload);
        if (fin) { const msg = Buffer.concat(parts); parts = []; for (const fn of handlers.message) fn(msg); }
      }
    }
  }
  if (buf.length) setImmediate(parse);
  return ws;
}
