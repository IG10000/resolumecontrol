// Tiny XML reader for Resolume's own files (Advanced Output presets).
// Elements and attributes only; text content and comments are skipped.
// Returns { name, attrs, children } trees. No DTDs, no entity expansion beyond
// the five standard ones, so a hostile file can't make it fetch anything.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
  }
  return ENT[e.toLowerCase()] ?? m;
});

export function parseXml(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const root = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) break;
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith('<?', lt)) { const e = src.indexOf('?>', lt + 2); i = e < 0 ? n : e + 2; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith('<!', lt)) { const e = src.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
    if (src[lt + 1] === '/') {
      const e = src.indexOf('>', lt);
      const name = src.slice(lt + 2, e).trim();
      // Pop to the matching element (tolerates sloppy files).
      for (let k = stack.length - 1; k > 0; k--) { if (stack[k].name === name) { stack.length = k; break; } }
      i = e < 0 ? n : e + 1;
      continue;
    }
    // Start tag: find the closing '>' outside quotes.
    let j = lt + 1;
    let q = null;
    for (; j < n; j++) {
      const ch = src[j];
      if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break;
    }
    let body = src.slice(lt + 1, j);
    const selfClose = body.endsWith('/');
    if (selfClose) body = body.slice(0, -1);
    const m = body.match(/^\s*([^\s/>]+)/);
    if (!m) { i = j + 1; continue; }
    const el = { name: m[1], attrs: {}, children: [] };
    const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let a;
    const rest = body.slice(m[0].length);
    while ((a = re.exec(rest))) el.attrs[a[1]] = decode(a[3] !== undefined ? a[3] : a[4]);
    stack[stack.length - 1].children.push(el);
    if (!selfClose) stack.push(el);
    i = j + 1;
  }
  return root;
}

export const kids = (el, name) => (el ? el.children.filter((c) => !name || c.name === name) : []);
export const kid = (el, name) => (el ? el.children.find((c) => c.name === name) || null : null);

export function* walk(el) {
  if (!el) return;
  yield el;
  for (const c of el.children) yield* walk(c);
}
export const find = (el, name) => { for (const x of walk(el)) if (x.name === name) return x; return null; };
