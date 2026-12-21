// Talks to Resolume on the same computer through its REST API, and does the
// one job Drop needs: put a converted file into the UPLOADS column, on the
// layer for the chosen screen, without playing it.
//
// Safety rules this file keeps:
//   - It never triggers (connects) anything.
//   - It only ever loads into an EMPTY cell. Playing or filled cells are never touched.
//   - New columns are only ever added at the END, so existing columns keep their places.
//   - All Resolume changes go through one queue, so two uploads can't race.

import { pathToFileURL } from 'node:url';

export const COLUMN_BASE = 'UPLOADS';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function uploadsColumnNumber(name) {
  const m = String(name || '').trim().match(/^UPLOADS(?:\s+(\d+))?$/i);
  if (!m) return 0;
  return m[1] ? Number(m[1]) : 1;
}
const columnLabel = (n) => (n <= 1 ? COLUMN_BASE : `${COLUMN_BASE} ${n}`);
export const isEmptyCell = (clip) => !clip || !clip.connected || clip.connected.index === 0 || clip.connected.value === 'Empty';
const isDefaultName = (v) => !v || /#/.test(v);
const paramVal = (p) => (p && typeof p === 'object' ? p.value : p);

/** Resolume's file URL format: file:///C:/My%20Media/clip.mov */
export const fileUrl = (p) => pathToFileURL(p).href;

export function createResolume(getHost) {
  const base = () => `http://${getHost()}/api/v1`;
  async function call(method, path, body, { timeout = 8000 } = {}) {
    const init = { method, headers: {}, signal: AbortSignal.timeout(timeout) };
    if (body !== undefined) {
      if (typeof body === 'string') { init.headers['Content-Type'] = 'text/plain'; init.body = body; }
      else { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    }
    let res;
    try { res = await fetch(base() + path, init); } catch (e) {
      const err = new Error('Resolume is not reachable. Check that Arena is open and its webserver is on.');
      err.offline = true;
      throw err;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(`Resolume said ${res.status} to ${method} ${path}${text ? ': ' + text.slice(0, 120) : ''}`);
      err.status = res.status;
      throw err;
    }
    if (res.status === 204) return null;
    const type = res.headers.get('content-type') || '';
    return type.includes('json') ? res.json() : res.text();
  }
  const setParam = (p, value) => (p && p.id ? call('PUT', `/parameter/by-id/${p.id}`, { value }) : Promise.resolve());

  let chain = Promise.resolve();
  const serial = (fn) => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };

  async function status() {
    const product = await call('GET', '/product', undefined, { timeout: 3000 });
    const comp = await call('GET', '/composition', undefined, { timeout: 8000 });
    return { product, comp: compSummary(comp) };
  }

  function compSummary(comp) {
    return {
      name: paramVal(comp.name) || '',
      width: Number(paramVal(comp.video && comp.video.width)) || 0,
      height: Number(paramVal(comp.video && comp.video.height)) || 0,
      layers: (comp.layers || []).map((l, i) => ({ id: l.id, index: i + 1, name: displayName(paramVal(l.name), 'Layer', i + 1) })),
      columns: (comp.columns || []).length,
    };
  }

  function resolveLayer(comp, ref) {
    const layers = comp.layers || [];
    if (!ref) return null;
    let i = layers.findIndex((l) => l.id === ref.layerId);
    if (i < 0 && ref.layerName && !/^Layer \d+$/.test(ref.layerName)) {
      const named = layers.map((l, k) => [k, displayName(paramVal(l.name), 'Layer', k + 1)]).filter(([, n]) => n === ref.layerName);
      if (named.length === 1) i = named[0][0];
    }
    if (i < 0 && ref.layerIndex >= 1 && ref.layerIndex <= layers.length) i = ref.layerIndex - 1;
    return i < 0 ? null : { layer: layers[i], index: i + 1 };
  }

  /** Finds (or makes) the first UPLOADS column whose cell on this layer is empty. */
  async function freeCell(layerRef) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const comp = await call('GET', '/composition');
      const target = resolveLayer(comp, layerRef);
      if (!target) throw new Error('The layer for this screen is missing in Resolume. Map the screen to a layer again in Drop settings.');
      const cols = (comp.columns || []).map((c, i) => ({ col: c, index: i + 1, n: uploadsColumnNumber(paramVal(c.name)) }));
      const uploadCols = cols.filter((c) => c.n > 0).sort((a, b) => a.n - b.n || a.index - b.index);
      for (const c of uploadCols) {
        const clip = target.layer.clips[c.index - 1];
        if (clip && isEmptyCell(clip)) return { comp, target, column: c.col, columnIndex: c.index, columnName: paramVal(c.col.name), clip };
      }
      // None free: add one column at the end and name it.
      const next = uploadCols.length ? Math.max(...uploadCols.map((c) => c.n)) + 1 : 1;
      const before = (comp.columns || []).length;
      await call('POST', '/composition/columns/add');
      let after = null;
      for (let k = 0; k < 20; k++) {
        after = await call('GET', '/composition');
        if ((after.columns || []).length > before) break;
        await sleep(150);
      }
      const added = after && after.columns[after.columns.length - 1];
      if (!added || (after.columns || []).length <= before) throw new Error('Resolume did not add the UPLOADS column.');
      await setParam(added.name, columnLabel(next));
    }
    throw new Error('Could not find a free cell in the UPLOADS columns.');
  }

  async function waitLoaded(clipId) {
    for (let k = 0; k < 40; k++) {
      const c = await call('GET', `/composition/clips/by-id/${clipId}`).catch(() => null);
      if (c && !isEmptyCell(c)) return c;
      await sleep(200);
    }
    throw new Error('Resolume did not load the file. Check that the Drop media folder is on a drive Resolume can read.');
  }

  /**
   * opts: { file, layerRef, clipName, placement: { compW, compH, region }, yUp, colorName }
   * Returns where it landed, plus any warnings.
   */
  function load(opts) {
    return serial(async () => {
      const warnings = [];
      const cell = await freeCell(opts.layerRef);
      const selectedBefore = [...(cell.comp.layers || [])].flatMap((l) => l.clips || []).find((c) => c.selected && c.selected.value);
      await call('POST', `/composition/clips/by-id/${cell.clip.id}/open`, fileUrl(opts.file), { timeout: 30000 });
      const clip = await waitLoaded(cell.clip.id);

      // Name it so you can see who sent it.
      if (clip.name && opts.clipName) await setParam(clip.name, opts.clipName).catch(() => warnings.push('Could not rename the clip.'));
      // Never fire with the column: a stray tap on the UPLOADS header leaves these alone.
      const ict = clip.ignorecolumntrigger;
      if (ict) {
        const v = ict.valuetype === 'ParamBoolean' ? true : (ict.options || []).find((o) => /^on$/i.test(o)) || 'On';
        await setParam(ict, v).catch(() => warnings.push('Could not set the clip to ignore column triggers.'));
      }
      if (clip.colorid && opts.colorName && (clip.colorid.options || []).includes(opts.colorName)) await setParam(clip.colorid, opts.colorName).catch(() => {});

      // Placement: the file is already the exact size of the screen's area,
      // so show it pixel for pixel and move it to that area.
      const video = clip.video;
      if (video && video.resize && (video.resize.options || []).includes('Original')) await setParam(video.resize, 'Original').catch(() => warnings.push('Could not set the clip to Original size.'));
      else if (video) warnings.push('This Resolume has no Original size option for clips; check the framing before firing.');
      const pl = opts.placement;
      if (pl && video) {
        const dx = Math.round(pl.region.x + pl.region.w / 2 - pl.compW / 2);
        const dyDown = Math.round(pl.region.y + pl.region.h / 2 - pl.compH / 2);
        const dy = opts.yUp ? -dyDown : dyDown;
        if (dx || dy) {
          const tr = (video.effects || []).find((e) => /transform/i.test(e.name || e.display_name || ''));
          const px = tr && tr.params && tr.params['Position X'];
          const py = tr && tr.params && tr.params['Position Y'];
          if (px && py) { await setParam(px, dx); await setParam(py, dy); }
          else warnings.push('Could not move the clip to its screen area. Set its position by hand.');
        }
      }
      // Loading can select the new clip in Resolume; put your selection back.
      const now = await call('GET', `/composition/clips/by-id/${cell.clip.id}`).catch(() => null);
      if (selectedBefore && selectedBefore.id !== cell.clip.id && now && now.selected && now.selected.value) {
        await call('POST', `/composition/clips/by-id/${selectedBefore.id}/select`).catch(() => {});
      }
      return {
        clipId: cell.clip.id,
        layerIndex: cell.target.index,
        layerName: displayName(paramVal(cell.target.layer.name), 'Layer', cell.target.index),
        columnIndex: cell.columnIndex,
        columnName: displayName(cell.columnName, 'Column', cell.columnIndex),
        warnings,
      };
    });
  }

  return { call, status, load, resolveLayer, compSummary };
}

export function displayName(v, kind, index) {
  if (isDefaultName(v)) return `${kind} ${index}`;
  return String(v);
}
