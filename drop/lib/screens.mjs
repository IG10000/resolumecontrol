// Reads a Resolume Advanced Output setup (a preset in Presets/Advanced Output,
// or the live one in Preferences/screensetup/advanced.xml) into plain screens
// and slices the Drop pages can draw.
//
// What the files look like (Arena 7.x):
//   <XmlState>                       (presets only; the live file starts at ScreenSetup)
//     <ScreenSetup>
//       <CurrentCompositionTextureSize width="3840" height="2160"/>
//       <screens>
//         <Screen name=".." uniqueId="..">
//           <Params name="Params"><Param name="Name" value="LED Left"/><Param name="Enabled" value="1"/></Params>
//           <layers>
//             <Slice uniqueId="..">
//               <Params name="Common"><Param name="Name" value="Panel A"/>..</Params>
//               <Params name="Input"><ParamChoice name="Input Source" value="0:1"/>..</Params>
//               <InputRect orientation="0"> <v x y/> x4 </InputRect>   composition pixels
//               <OutputRect orientation="0"> <v x y/> x4 </OutputRect> output pixels
//
// The four corners are the slice's own corners in order, so a rotated slice
// simply has rotated points. DMX slices (lighting) are skipped.

import { parseXml, kids, kid, find, walk } from './xml.mjs';

const num = (v, d = 0) => { const x = parseFloat(v); return Number.isFinite(x) ? x : d; };

function paramValue(el, name) {
  for (const x of walk(el)) {
    if ((x.name === 'Param' || x.name === 'ParamChoice' || x.name === 'ParamRange') && x.attrs.name === name) return x.attrs.value;
  }
  return undefined;
}
// Only look at an element's own Params blocks, not nested slices'.
function ownParam(el, name) {
  for (const p of kids(el, 'Params')) { const v = paramValue(p, name); if (v !== undefined) return v; }
  return undefined;
}
const verts = (rect) => kids(rect, 'v').map((v) => [num(v.attrs.x), num(v.attrs.y)]);

/** Parses "0:1" style Input Source values. Only "1:N" is read as a layer hint. */
export function readInputSource(v) {
  if (!v) return { raw: '', kind: 'composition', label: 'Composition' };
  const m = String(v).match(/^(\d+):(\d+)$/);
  if (!m) return { raw: v, kind: 'other', label: 'Input ' + v };
  if (m[1] === '0') return { raw: v, kind: 'composition', label: 'Composition' };
  if (m[1] === '1') return { raw: v, kind: 'layer', index: Number(m[2]), label: 'Layer ' + m[2] };
  return { raw: v, kind: 'other', label: 'Input ' + v };
}

export function bbox(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Whole-pixel region inside the composition (Resolume coordinates come with float noise). */
export function pixelRegion(points, comp) {
  const b = bbox(points);
  const r = (v) => Math.round(v * 8) / 8; // drop 1e-4 noise like 1280.0001220703125
  let x0 = Math.floor(r(b.x)), y0 = Math.floor(r(b.y));
  let x1 = Math.ceil(r(b.x + b.w)), y1 = Math.ceil(r(b.y + b.h));
  if (comp && comp.w && comp.h) { x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(comp.w, x1); y1 = Math.min(comp.h, y1); }
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

export function parseScreenSetup(xmlText, sourceName = '') {
  const doc = parseXml(xmlText);
  const setup = find(doc, 'ScreenSetup');
  if (!setup) throw new Error('This file is not a Resolume Advanced Output setup (no ScreenSetup found).');
  const sizeEl = find(setup, 'CurrentCompositionTextureSize');
  const comp = { w: num(sizeEl && sizeEl.attrs.width), h: num(sizeEl && sizeEl.attrs.height) };
  const state = find(doc, 'XmlState');
  const version = find(doc, 'versionInfo');
  const screensEl = kid(setup, 'screens') || find(setup, 'screens');
  const screens = [];
  for (const s of kids(screensEl, 'Screen')) {
    const name = ownParam(s, 'Name') || s.attrs.name || `Screen ${screens.length + 1}`;
    const enabled = ownParam(s, 'Enabled') !== '0';
    const layersEl = kid(s, 'layers');
    const slices = [];
    for (const el of kids(layersEl)) {
      if (/dmx/i.test(el.name)) continue;
      const inRect = kid(el, 'InputRect');
      const outRect = kid(el, 'OutputRect');
      if (!inRect || !outRect) continue;
      const input = verts(inRect);
      const output = verts(outRect);
      if (input.length < 4 || output.length < 4) continue;
      const isMask = /mask/i.test(el.name);
      slices.push({
        id: el.attrs.uniqueId || `${screens.length}-${slices.length}`,
        name: ownParam(el, 'Name') || el.name,
        kind: el.name,               // Slice, Polygon, Mask ... (only Slice is exact)
        mask: isMask,
        enabled: ownParam(el, 'Enabled') !== '0',
        input: input.slice(0, 4),
        output: output.slice(0, 4),
        inputOrientation: num(inRect.attrs.orientation),
        outputOrientation: num(outRect.attrs.orientation),
        inputSource: readInputSource(ownParam(el, 'Input Source')),
        exact: el.name === 'Slice',
      });
    }
    const content = slices.filter((x) => !x.mask && x.enabled);
    const outBox = bbox(content.flatMap((x) => x.output));
    const region = pixelRegion(content.flatMap((x) => x.input), comp);
    // Suggest a layer when every slice on this screen takes the same layer as input.
    const srcs = [...new Set(content.map((x) => x.inputSource.raw))];
    const suggested = srcs.length === 1 && content[0] && content[0].inputSource.kind === 'layer' ? content[0].inputSource.index : null;
    screens.push({
      id: s.attrs.uniqueId || `screen-${screens.length + 1}`,
      name,
      enabled,
      slices,
      region,
      output: { w: Math.round(outBox.x + outBox.w), h: Math.round(outBox.y + outBox.h) },
      inputs: srcs.map((r) => readInputSource(r).label),
      suggestedLayer: suggested,
      exact: content.every((x) => x.exact),
    });
  }
  if (!comp.w || !comp.h) {
    const all = pixelRegion(screens.flatMap((s) => s.slices.flatMap((x) => x.input)));
    comp.w = all.x + all.w; comp.h = all.y + all.h;
  }
  return {
    name: (state && state.attrs.name) || sourceName || 'Screen setup',
    arena: version ? `${version.attrs.name || 'Resolume'} ${version.attrs.majorVersion}.${version.attrs.minorVersion}.${version.attrs.microVersion || 0}` : '',
    comp,
    screens: screens.filter((s) => s.slices.some((x) => !x.mask)),
  };
}

/** A stand-in when no Advanced Output file is loaded: one screen = whole composition. */
export function wholeComposition(comp) {
  const w = comp.w || 1920, h = comp.h || 1080;
  const quad = [[0, 0], [w, 0], [w, h], [0, h]];
  return {
    name: 'Whole composition',
    arena: '',
    comp: { w, h },
    screens: [{
      id: 'composition', name: 'Full screen', enabled: true, exact: true,
      slices: [{ id: 'composition', name: 'Composition', kind: 'Slice', mask: false, enabled: true, input: quad, output: quad, inputOrientation: 0, outputOrientation: 0, inputSource: readInputSource('0:1'), exact: true }],
      region: { x: 0, y: 0, w, h }, output: { w, h }, inputs: ['Composition'], suggestedLayer: null,
    }],
  };
}
