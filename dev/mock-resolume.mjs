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

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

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

// ---------------------------------------------------------------------------
// Parameter factory
// ---------------------------------------------------------------------------

let nextId = 1700000000000;
const newId = () => nextId++;
const params = new Map(); // id -> param object (shared with composition tree)
const defaults = new Map(); // id -> default value, for reset

function reg(p) {
  params.set(p.id, p);
  if ('value' in p) defaults.set(p.id, p.index !== undefined ? p.index : p.value);
  return p;
}
const P = {
  range: (value, min, max, view = {}) => reg({ id: newId(), valuetype: 'ParamRange', min, max, in: min, out: max, value, view: { suffix: '', step: 0, multiplier: 1, display_units: 'real', control_type: 'slider', ...view } }),
  bool: (value) => reg({ id: newId(), valuetype: 'ParamBoolean', value, view: { suffix: '' } }),
  choice: (options, index = 0, valuetype = 'ParamChoice') => reg({ id: newId(), valuetype, value: options[index], index, options, view: { suffix: '', control_type: 'based_on_param' } }),
  state: (options, index = 0) => P.choice(options, index, 'ParamState'),
  str: (value) => reg({ id: newId(), valuetype: 'ParamString', value, view: { suffix: '' } }),
  text: (value) => reg({ id: newId(), valuetype: 'ParamText', value, view: { suffix: '', control_type: 'text_multiline' } }),
  event: () => reg({ id: newId(), valuetype: 'ParamEvent', view: { suffix: '' } }),
  color: (value) => reg({ id: newId(), valuetype: 'ParamColor', value, palette: ['#ffffffff', '#ff0000ff', '#00ff00ff', '#0000ffff', '#ffff00ff', '#ff00ffff', '#00ffffff', '#000000ff'], view: { suffix: '', control_type: 'color_picker' } }),
  int: (value) => reg({ id: newId(), valuetype: 'ParamNumber', value, view: { suffix: '', step: 1 } }),
  file: (value) => reg({ id: newId(), valuetype: 'ParamFile', value, extensions: ['png', 'jpg'], view: { suffix: '' } }),
};
const pct = { multiplier: 100, suffix: '%', display_units: 'percent' };

const COLORS = ['None', 'Red', 'Orange', 'Yellow', 'Green', 'Cyan', 'Blue', 'Purple', 'Pink'];
const BLEND = ['Add', 'Alpha', 'Difference', 'Lighten', 'Multiply', 'Screen', 'Subtract', '50 Add', 'Static', 'Wipe Ellipse'];
const CONNECTED = ['Empty', 'Disconnected', 'Previewing', 'Connected', 'Connected & previewing'];

// ---------------------------------------------------------------------------
// Effects & sources catalogue
// ---------------------------------------------------------------------------

const effectCatalog = {
  video: [
    ['Blur', ['Soft', 'Heavy']], ['Bloom', []], ['Hue Rotate', ['Slow Cycle']], ['Kaleidoscope', ['Six', 'Twelve']],
    ['Mirror', []], ['Pixelate', []], ['RGB Split', []], ['Strobe', ['On Beat']], ['Tile', []], ['Invert RGB', []],
    ['Colorize', []], ['Edge Detection', []], ['Shift RGB', []], ['Wave Warp', []], ['Fragment', []],
  ].map(([name, presets], i) => ({ idstring: 'A' + (100 + i), name, description: `${name} video effect`, category: i < 5 ? 'Color' : 'Distortion', presets: presets.map((p, j) => ({ id: 2026880000 + i * 10 + j, name: p })) })),
  audio: [['Distortion', []], ['Delay', ['Short']], ['Filter', []], ['Reverb', []]].map(([name, presets], i) => ({ idstring: 'B' + (100 + i), name, description: `${name} audio effect`, category: 'Audio', presets: presets.map((p, j) => ({ id: 2026890000 + i * 10 + j, name: p })) })),
};
const sourceCatalog = {
  video: [
    ['Solid Color', ['Red', 'White']], ['Gradient', ['Dutch Sky']], ['Checkered', []], ['Text Block', []],
    ['Lines', []], ['Noise', []], ['Plasma', []], ['Shape', []],
  ].map(([name, presets], i) => ({ idstring: 'S' + (100 + i), name, description: `${name} generator`, category: 'Generators', presets: presets.map((p, j) => ({ id: 2026870000 + i * 10 + j, name: p })) })),
};

function makeEffect(name, removable = true) {
  const fx = {
    id: newId(), name, display_name: name, is_user_removable: removable,
    bypassed: removable ? P.bool(false) : null,
    mixer: removable ? { 'Blend Mode': P.choice(BLEND, 1), Opacity: P.range(1, 0, 1, pct) } : undefined,
    params: {},
  };
  if (!removable) {
    Object.assign(fx.params, {
      'Position X': P.range(0, -16384, 16384, { suffix: 'px', step: 1 }),
      'Position Y': P.range(0, -16384, 16384, { suffix: 'px', step: 1 }),
      Scale: P.range(1, 0, 10, pct),
      'Rotation Z': P.range(0, -180, 180, { suffix: '°', display_units: 'degrees', control_type: 'rotary' }),
      Anchor: P.choice(['Center', 'Top Left', 'Top Right'], 0),
    });
  } else {
    Object.assign(fx.params, {
      Amount: P.range(0.5, 0, 1, pct),
      Speed: P.range(1, 0, 10),
      Mode: P.choice(['Normal', 'Inverted', 'Ping Pong'], 0),
      Tint: P.color('#ff3b6bff'),
      Enabled: P.bool(true),
    });
  }
  return fx;
}

// ---------------------------------------------------------------------------
// Composition model
// ---------------------------------------------------------------------------

const CLIP_NAMES = ['Intro Glow', 'Pulse Grid', 'Neon Tunnel', 'Smoke Logo', 'Chrome Waves', 'Strobe Hit', 'Particles', 'Laser Fan', 'Ink Drop', 'City Night', 'Ember Rise', 'Glitch Out'];

function makeClip(layerNo, colNo, filled) {
  const durMs = 8000 + ((layerNo * 7 + colNo * 13) % 9) * 1000;
  const clip = {
    id: newId(),
    name: P.str(filled ? CLIP_NAMES[(layerNo * 5 + colNo) % CLIP_NAMES.length] : ''),
    colorid: P.choice(COLORS, 0),
    selected: P.bool(false),
    connected: P.state(CONNECTED, filled ? 1 : 0),
    target: P.choice(['Own Layer', 'Selected Layer', 'Layer 1', 'Layer 2', 'Layer 3'], 0),
    triggerstyle: P.choice(['Normal', 'Toggle', 'Piano'], 0),
    ignorecolumntrigger: P.choice(['Off', 'On'], 0),
    faderstart: P.choice(['Off', 'On'], 0),
    beatsnap: P.choice(['Layer', 'None', '8 Bars', '4 Bars', '2 Bars', '1 Bar', '1/2 Bar', '1/4 Bar'], 0),
    transporttype: P.choice(['Timeline', 'BPM Sync', 'SMPTE'], 0),
    transport: filled ? {
      position: P.range(0, 0, durMs, { suffix: 's', multiplier: 0.001, display_units: 'seconds' }),
      controls: {
        playdirection: P.choice(['<', '||', '>'], 2),
        playmode: P.choice(['Loop', 'Bounce', 'Random', 'Play Once & Clear', 'Play Once & Hold'], 0),
        playmodeaway: P.choice(['Continue', 'Restart', 'Freeze'], 0),
        duration: P.range(durMs / 1000, 0.01, 3600, { suffix: 's', display_units: 'seconds' }),
        speed: P.range(1, 0, 10, { suffix: 'x', display_units: 'factor' }),
      },
    } : null,
    transition: { layer_determined: P.bool(true), duration: P.range(0, 0, 10, { suffix: 's' }), blend_mode: P.choice(BLEND, 1) },
    dashboard: filled ? { 'Link 1': P.range(0, 0, 1, pct), 'Link 2': P.range(0.5, 0, 1, pct) } : {},
    audio: null,
    video: filled ? {
      width: P.range(1920, 1, 16384, { suffix: 'px', step: 1 }),
      height: P.range(1080, 1, 16384, { suffix: 'px', step: 1 }),
      opacity: P.range(1, 0, 1, pct),
      mixer: { 'Blend Mode': P.choice(BLEND, 1) },
      effects: [makeEffect('Transform', false)],
      description: 'Mock clip\nDXV 3, 1920x1080, 30 fps',
      fileinfo: null,
      resize: P.choice(['Fit', 'Fill', 'Stretch', 'Original'], 0),
      r: P.bool(true), g: P.bool(true), b: P.bool(true), a: P.bool(true),
      sourceparams: null,
    } : null,
    thumbnail: { last_update: filled ? String(Date.now() - 1000 + colNo) : '0', is_default: !filled },
    _hue: (layerNo * 67 + colNo * 29) % 360,
    _pos: 0,
  };
  if (filled && (layerNo + colNo) % 4 === 0) {
    clip.audio = { volume: P.range(0, -60, 6, { suffix: 'dB', display_units: 'decibels' }), pan: P.range(0, -1, 1), effects: [], description: 'Audio', fileinfo: null };
  }
  return clip;
}

function makeLayer(no, cols) {
  return {
    id: newId(),
    name: P.str('Layer #'),
    colorid: P.choice(COLORS, 0),
    selected: P.bool(false),
    bypassed: P.bool(false),
    solo: P.bool(false),
    crossfadergroup: P.choice(['Off', 'A', 'B'], 0),
    master: P.range(1, 0, 1, pct),
    maskmode: P.choice(['Off', 'Mask', 'Mask (Inverted)'], 0),
    ignorecolumntrigger: P.bool(false),
    faderstart: P.bool(false),
    dashboard: { 'Link 1': P.range(0, 0, 1, pct) },
    audio: { volume: P.range(0, -60, 6, { suffix: 'dB' }), pan: P.range(0, -1, 1), effects: [] },
    video: {
      width: P.range(1920, 1, 16384, { suffix: 'px', step: 1 }),
      height: P.range(1080, 1, 16384, { suffix: 'px', step: 1 }),
      opacity: P.range(1, 0, 1, pct),
      mixer: { 'Blend Mode': P.choice(BLEND, 1) },
      effects: [makeEffect('Transform', false)],
      autosize: P.choice(['Off', 'Fit', 'Fill'], 0),
    },
    transition: { duration: P.range(0, 0, 10, { suffix: 's' }), blend_mode: P.choice(BLEND, 1) },
    autopilot: {
      target: P.choice(['Off', 'Previous Clip', 'Next Clip', 'Random Clip', 'First Clip', 'Last Clip'], 0),
      duration_type: P.choice(['Beats', 'Seconds', 'Loops'], 0),
      beats: P.range(16, 1, 128, { step: 1 }),
      seconds: P.range(10, 0.1, 600),
      loop_count: P.range(1, 1, 100, { step: 1 }),
      random_type: P.choice(['Random', 'Shuffle'], 0),
      loop: P.bool(true),
      compensate_transition: P.bool(false),
    },
    clips: Array.from({ length: cols }, (_, c) => makeClip(no, c + 1, ((no * 3 + c) % 5) !== 4)),
  };
}

function makeColumn() {
  return { id: newId(), name: P.str('Column #'), colorid: P.choice(COLORS, 0), connected: P.state(CONNECTED, 1), selected: P.bool(false), beatsnap: P.choice(['Composition', 'None', '1 Bar'], 0), clipconnected: P.bool(false) };
}

function makeDeck(name, selected) {
  return { id: newId(), closed: false, name: P.str(name), colorid: P.choice(COLORS, 0), selected: P.bool(selected), scrollx: P.int(0) };
}

const COLS = 8;
const comp = {
  name: P.str('Imminence Showcase'),
  description: P.str(''),
  highdetail: P.bool(false),
  framerate: P.range(60, 1, 240, { suffix: 'fps' }),
  selected: P.bool(false),
  bypassed: P.bool(false),
  master: P.range(1, 0, 1, pct),
  speed: P.range(1, 0, 10, { suffix: 'x', display_units: 'factor' }),
  cliptarget: P.choice(['Own Layer', 'Selected Layer'], 0),
  cliptriggerstyle: P.choice(['Normal', 'Toggle', 'Piano'], 0),
  clipbeatsnap: P.choice(['None', '8 Bars', '4 Bars', '2 Bars', '1 Bar', '1/2 Bar'], 0),
  dashboard: { 'Link 1': P.range(0, 0, 1, pct), 'Link 2': P.range(0, 0, 1, pct), 'Link 3': P.range(0, 0, 1, pct) },
  audio: { volume: P.range(0, -60, 6, { suffix: 'dB' }), pan: P.range(0, -1, 1), effects: [] },
  video: {
    width: P.range(1920, 1, 16384, { suffix: 'px', step: 1 }),
    height: P.range(1080, 1, 16384, { suffix: 'px', step: 1 }),
    opacity: P.range(1, 0, 1, pct),
    effects: [makeEffect('Transform', false)],
  },
  crossfader: {
    id: newId(),
    phase: P.range(0, -1, 1),
    behaviour: P.choice(['Snap', 'Crossfade'], 1),
    curve: P.choice(['Linear', 'Smooth'], 0),
    sidea: P.event(),
    sideb: P.event(),
    mixer: { 'Blend Mode': P.choice(BLEND, 1) },
  },
  decks: [makeDeck('Main Show', true), makeDeck('Walk-in', false), makeDeck('Encore', false)],
  layers: [],
  columns: Array.from({ length: COLS }, makeColumn),
  layergroups: [],
  tempocontroller: {
    tempo: P.range(128, 20, 500, { suffix: 'BPM', step: 0.01 }),
    play_state: P.choice(['Pause', 'Play'], 1),
    tempo_pull: P.event(),
    tempo_push: P.event(),
    tempo_tap: P.event(),
    resync: P.event(),
  },
};
// Per-deck layer sets: only the active deck's layers are visible, like Arena.
const deckLayers = new Map();
for (const [i, d] of comp.decks.entries()) {
  deckLayers.set(d.id, Array.from({ length: i === 0 ? 4 : 3 }, (_, n) => makeLayer(n + 1 + i, COLS)));
}
comp.layers = deckLayers.get(comp.decks[0].id);
// Layers 3 & 4 of the main deck form a group.
function makeGroup(layers) {
  return {
    id: newId(), name: P.str('Group #'), colorid: P.choice(COLORS, 0), selected: P.bool(false),
    bypassed: P.bool(false), solo: P.bool(false), crossfadergroup: P.choice(['Off', 'A', 'B'], 0),
    master: P.range(1, 0, 1, pct), speed: P.range(1, 0, 10, { suffix: 'x' }), ignorecolumntrigger: P.bool(false),
    dashboard: {}, audio: { volume: P.range(0, -60, 6, { suffix: 'dB' }), pan: P.range(0, -1, 1), effects: [] },
    video: { opacity: P.range(1, 0, 1, pct), mixer: { 'Blend Mode': P.choice(BLEND, 1) }, effects: [makeEffect('Transform', false)] },
    layers, columns: Array.from({ length: COLS }, makeColumn),
  };
}
const deckGroups = new Map([[comp.decks[0].id, [makeGroup(comp.layers.slice(2, 4))]]]);
comp.layergroups = deckGroups.get(comp.decks[0].id) || [];
// A starting effect so the effect chain isn't empty.
comp.layers[0].video.effects.push(makeEffect('Bloom'));

// ---------------------------------------------------------------------------
// Lookup helpers
// ---------------------------------------------------------------------------

function* allClips() { for (const l of comp.layers) yield* l.clips; }
const findClip = (id) => { for (const c of allClips()) if (c.id === id) return c; return null; };
const findLayer = (id) => comp.layers.find((l) => l.id === id) || null;
const findGroup = (id) => comp.layergroups.find((g) => g.id === id) || null;
const findColumn = (id) => comp.columns.find((c) => c.id === id) || null;
const findGroupColumn = (id) => { for (const g of comp.layergroups) { const i = g.columns.findIndex((c) => c.id === id); if (i >= 0) return { group: g, index: i }; } return null; };
const findDeck = (id) => comp.decks.find((d) => d.id === id) || null;
const layerOfClip = (clip) => comp.layers.find((l) => l.clips.includes(clip));

// Resolve "/composition/..." object paths (by-id, by-index, selected).
function resolveObject(p) {
  const s = p.replace(/^\/api\/v1/, '').replace(/\/$/, '').split('/').filter(Boolean);
  if (s[0] !== 'composition') return null;
  let i = 1;
  if (i >= s.length) return { kind: 'composition', obj: comp, rest: [] };
  const take = (n) => { const r = s.slice(i, i + n); i += n; return r; };
  let kind, obj;
  const [a, b] = take(1).concat(s.slice(i, i + 1));
  if (a === 'clips') {
    if (b === 'by-id') { i++; obj = findClip(Number(s[i++])); }
    else if (b === 'selected') { i++; obj = [...allClips()].find((c) => c.selected.value); }
    kind = 'clip';
  } else if (a === 'layers') {
    if (b === 'by-id') { i++; obj = findLayer(Number(s[i++])); }
    else if (b === 'selected') { i++; obj = comp.layers.find((l) => l.selected.value); }
    else if (/^\d+$/.test(b)) { i++; obj = comp.layers[Number(b) - 1]; }
    kind = 'layer';
    if (obj && s[i] === 'clips') {
      i++;
      const c = s[i++];
      if (c === 'by-id') obj = obj.clips.find((x) => x.id === Number(s[i++]));
      else obj = obj.clips[Number(c) - 1];
      kind = 'clip';
    }
  } else if (a === 'layergroups') {
    if (b === 'by-id') { i++; obj = findGroup(Number(s[i++])); }
    else if (b === 'selected') { i++; obj = comp.layergroups.find((g) => g.selected.value); }
    else if (/^\d+$/.test(b)) { i++; obj = comp.layergroups[Number(b) - 1]; }
    kind = 'layergroup';
    if (obj && s[i] === 'columns') { i++; const n = Number(s[i++]); obj = { group: obj, index: n - 1 }; kind = 'groupcolumn'; }
  } else if (a === 'columns') {
    if (b === 'by-id') { i++; const id = Number(s[i++]); obj = findColumn(id); kind = 'column'; if (!obj) { obj = findGroupColumn(id); kind = 'groupcolumn'; } }
    else if (/^\d+$/.test(b)) { i++; obj = comp.columns[Number(b) - 1]; kind = 'column'; }
  } else if (a === 'decks') {
    if (b === 'by-id') { i++; obj = findDeck(Number(s[i++])); }
    else if (/^\d+$/.test(b)) { i++; obj = comp.decks[Number(b) - 1]; }
    kind = 'deck';
  } else {
    return { kind: 'composition', obj: comp, rest: s.slice(1) };
  }
  if (!obj) return null;
  return { kind, obj, rest: s.slice(i) };
}

// Resolve a logical parameter path such as /composition/layers/1/video/opacity.
function resolveParamPath(p) {
  const m = p.match(/^\/parameter\/by-id\/(\d+)$/);
  if (m) return params.get(Number(m[1])) || null;
  const r = resolveObject(p);
  if (!r) return null;
  let cur = r.obj;
  for (const k of r.rest) { if (cur == null) return null; cur = cur[k]; }
  return cur && cur.valuetype ? cur : null;
}

// ---------------------------------------------------------------------------
// WebSocket clients & subscriptions
// ---------------------------------------------------------------------------

const clients = new Set(); // { ws, subs: Map<paramId, path> }

function strip(o) {
  return JSON.parse(JSON.stringify(o, (k, v) => (k.startsWith('_') ? undefined : v)));
}
function paramView(p) { return strip(p); }

function send(client, msg) { if (client.ws.readyState === 1) client.ws.send(JSON.stringify(msg)); }
function broadcastComposition() { const json = JSON.stringify(strip(comp)); for (const c of clients) if (c.ws.readyState === 1) c.ws.send(json); }

function notify(p) {
  for (const c of clients) {
    if (c.subs.has(p.id)) send(c, { ...paramView(p), type: 'parameter_update', path: c.subs.get(p.id) });
  }
}

function setValue(p, value) {
  if (!p) return false;
  switch (p.valuetype) {
    case 'ParamRange': {
      let v = Number(value);
      if (!Number.isFinite(v)) return false;
      p.value = Math.min(p.max, Math.max(p.min, v));
      break;
    }
    case 'ParamNumber': p.value = Math.round(Number(value)); break;
    case 'ParamBoolean': p.value = Boolean(value); break;
    case 'ParamChoice': case 'ParamState': {
      let idx = typeof value === 'number' ? value : p.options.indexOf(String(value));
      if (idx < 0 || idx >= p.options.length) return false;
      p.index = idx; p.value = p.options[idx];
      break;
    }
    case 'ParamEvent': onEvent(p, value); return true;
    default: p.value = value;
  }
  onParamChanged(p);
  notify(p);
  return true;
}

// Side effects of parameter changes.
function onParamChanged(p) {
  if (p === comp.crossfader.phase) return;
}

// Tap tempo emulation.
let taps = [];
function onEvent(p, down) {
  if (down === false) return;
  const tc = comp.tempocontroller;
  if (p === tc.tempo_tap) {
    const now = Date.now();
    taps = taps.filter((t) => now - t < 2500);
    taps.push(now);
    if (taps.length >= 2) {
      const iv = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
      setValue(tc.tempo, Math.round((60000 / iv) * 100) / 100);
    }
  } else if (p === tc.tempo_pull) setValue(tc.tempo, tc.tempo.value - 0.5);
  else if (p === tc.tempo_push) setValue(tc.tempo, tc.tempo.value + 0.5);
  else if (p === comp.crossfader.sidea) setValue(comp.crossfader.phase, -1);
  else if (p === comp.crossfader.sideb) setValue(comp.crossfader.phase, 1);
}

// Clip connect logic.
function connectClip(clip) {
  if (!clip || clip.connected.index === 0) return;
  const layer = layerOfClip(clip);
  const style = clip.triggerstyle.value;
  if (style === 'Toggle' && clip.connected.index >= 3) { disconnectClip(clip); return; }
  for (const c of layer.clips) if (c !== clip && c.connected.index >= 3) setValue(c.connected, 1);
  if (clip.transport) { clip._pos = 0; setValue(clip.transport.position, 0); }
  setValue(clip.connected, 3);
  updateColumns();
}
function disconnectClip(clip) { if (clip && clip.connected.index >= 3) setValue(clip.connected, 1); updateColumns(); }
function clearLayer(layer) { for (const c of layer.clips) disconnectClip(c); }
function updateColumns() {
  comp.columns.forEach((col, i) => {
    const any = comp.layers.some((l) => l.clips[i] && l.clips[i].connected.index >= 3);
    if (col.clipconnected.value !== any) setValue(col.clipconnected, any);
  });
}
function connectColumn(index, layers = comp.layers) {
  for (const l of layers) {
    const c = l.clips[index];
    if (!c) continue;
    if (c.connected.index === 0) { clearLayer(l); continue; }
    connectClip(c);
  }
  comp.columns.forEach((col, i) => setValue(col.connected, i === index ? 3 : 1));
}

function selectOnly(list, target) { for (const o of list) if (o.selected.value !== (o === target)) setValue(o.selected, o === target); }
function selectClip(clip) { selectOnly([...allClips()], clip); selectLayer(layerOfClip(clip), true); }
function selectLayer(layer) { selectOnly(comp.layers, layer); selectOnly(comp.layergroups, null); }

function switchDeck(deck) {
  if (!deck) return;
  selectOnly(comp.decks, deck);
  comp.layers = deckLayers.get(deck.id) || [];
  comp.layergroups = deckGroups.get(deck.id) || [];
  for (const l of comp.layers) while (l.clips.length < comp.columns.length) l.clips.push(makeClip(1, l.clips.length + 1, false));
  broadcastComposition();
}

// Triggers addressed by logical path ("/composition/clips/by-id/1/connect").
function handleTrigger(pathStr, value) {
  const p = resolveParamPath(pathStr);
  if (p) { if (p.valuetype === 'ParamEvent') onEvent(p, value); else setValue(p, value); return true; }
  if (pathStr === '/composition/disconnect-all') { if (value !== false) { for (const l of comp.layers) clearLayer(l); } return true; }
  if (pathStr === '/composition/selected') return true;
  const r = resolveObject(pathStr);
  if (!r) return false;
  const verb = r.rest[0];
  const down = value !== false;
  if (r.kind === 'clip') {
    if (verb === 'connect') {
      if (down) connectClip(r.obj);
      else if (r.obj.triggerstyle.value === 'Piano') disconnectClip(r.obj);
      return true;
    }
    if (verb === 'select') { selectClip(r.obj); return true; }
  }
  if (r.kind === 'layer') {
    if (verb === 'select') { selectLayer(r.obj); return true; }
    if (verb === 'clear') { if (down) clearLayer(r.obj); return true; }
  }
  if (r.kind === 'layergroup') {
    if (verb === 'select') { selectOnly(comp.layers, null); selectOnly(comp.layergroups, r.obj); return true; }
    if (verb === 'clear') { if (down) r.obj.layers.forEach(clearLayer); return true; }
  }
  if (r.kind === 'column') {
    const idx = comp.columns.indexOf(r.obj);
    if (verb === 'connect') { if (down) connectColumn(idx); return true; }
    if (verb === 'select') { selectOnly(comp.columns, r.obj); return true; }
  }
  if (r.kind === 'groupcolumn') {
    if (verb === 'connect') { if (down) connectColumn(r.obj.index, r.obj.group.layers); return true; }
    if (verb === 'select') return true;
  }
  if (r.kind === 'deck' && verb === 'select') { switchDeck(r.obj); return true; }
  return false;
}

// ---------------------------------------------------------------------------
// Structural actions (WS "post"/"remove" and REST POST/DELETE)
// ---------------------------------------------------------------------------

const undoStack = [];

function effectsListFor(r, group) {
  const target = r.kind === 'composition' ? comp : r.obj;
  const track = group === 'audio' ? target.audio : target.video;
  return track ? track.effects : null;
}

function parseEffectUri(body) {
  const m = String(body || '').match(/^effect:\/\/\/(video|audio)\/([^/]+)(?:\/(.+))?$/);
  if (!m) return null;
  return { group: m[1], name: decodeURIComponent(m[2]), preset: m[3] ? decodeURIComponent(m[3]) : null };
}

// Returns null on success, or an [httpStatus, message] error.
function doPost(pathStr, body) {
  const s = pathStr.replace(/^\/api\/v1/, '');
  if (s === '/composition/layers/add') {
    const l = makeLayer(comp.layers.length + 1, comp.columns.length);
    let at = comp.layers.length;
    const before = body ? resolveObject(String(body)) : null;
    if (before && before.kind === 'layer') at = comp.layers.indexOf(before.obj);
    comp.layers.splice(at, 0, l);
    return null;
  }
  if (s === '/composition/columns/add') {
    comp.columns.push(makeColumn());
    for (const l of comp.layers) l.clips.push(makeClip(1, l.clips.length + 1, false));
    for (const g of comp.layergroups) g.columns.push(makeColumn());
    return null;
  }
  if (s === '/composition/decks/add') {
    const d = makeDeck('Deck ' + (comp.decks.length + 1), false);
    comp.decks.push(d);
    deckLayers.set(d.id, [makeLayer(1, comp.columns.length)]);
    return null;
  }
  if (s === '/composition/layergroups/add') {
    const sel = comp.layers.find((l) => l.selected.value) || comp.layers[0];
    comp.layergroups.push(makeGroup(sel ? [sel] : []));
    return null;
  }
  if (s === '/composition/disconnect-all') { for (const l of comp.layers) clearLayer(l); return null; }
  if (s === '/composition/grow-to') {
    const want = typeof body === 'object' && body ? body : {};
    while (comp.columns.length < (want.column_count || 0)) doPost('/composition/columns/add');
    while (comp.layers.length < (want.layer_count || 0)) doPost('/composition/layers/add');
    return null;
  }
  const r = resolveObject(s);
  if (!r) return [404, 'not found'];
  const verb = r.rest.join('/');
  if (/^effects\/(video|audio)\/add(\/\d+)?$/.test(verb)) {
    const fx = parseEffectUri(body);
    if (!fx) return [400, 'Invalid effect or preset specification'];
    const list = effectsListFor(r, fx.group);
    if (!list) return [412, 'no track'];
    const e = makeEffect(fx.name);
    const off = verb.match(/add\/(\d+)$/);
    if (off) list.splice(Number(off[1]) - EFFECT_BASE, 0, e); else list.push(e);
    undoStack.push({ undo: () => list.splice(list.indexOf(e), 1) });
    return null;
  }
  const mv = verb.match(/^effects\/(video|audio)\/move(?:\/(\d+))?$/);
  if (mv) {
    const list = effectsListFor(r, mv[1]);
    const byId = String(body || '').match(/effects\/by-id\/(\d+)$/);
    const src = String(body || '').match(/\/effects\/(?:video|audio)\/(\d+)$/);
    if (!list || (!src && !byId)) return [400, 'Invalid effect'];
    const from = byId ? list.findIndex((e) => e.id === Number(byId[1])) : Number(src[1]) - EFFECT_BASE;
    if (from < 0 || from >= list.length) return [404, 'No effect found at the given offset'];
    const [e] = list.splice(from, 1);
    const to = mv[2] !== undefined ? Number(mv[2]) - EFFECT_BASE : list.length;
    list.splice(Math.max(0, Math.min(list.length, to)), 0, e);
    return null;
  }
  if (r.kind === 'clip' && (verb === 'open' || verb === 'openfile')) {
    const src = String(body || '');
    const name = decodeURIComponent(src.split('/').filter(Boolean).slice(-1)[0] || 'Source');
    const clip = r.obj;
    const fresh = makeClip(1, 1, true);
    Object.assign(clip, { ...fresh, id: clip.id, name: P.str(name.replace(/\.[a-z0-9]+$/i, '')), selected: clip.selected });
    clip.thumbnail = { last_update: String(Date.now()), is_default: false };
    clip._source = src; // test hook: which file was opened
    if (SELECT_ON_OPEN) selectOnly([...allClips()], clip);
    return null;
  }
  if (r.kind === 'clip' && verb === 'clear') {
    const fresh = makeClip(1, 1, false);
    Object.assign(r.obj, { ...fresh, id: r.obj.id, selected: r.obj.selected });
    return null;
  }
  if (r.kind === 'layer' && verb === 'duplicate') {
    const l = makeLayer(comp.layers.length + 1, comp.columns.length);
    comp.layers.splice(comp.layers.indexOf(r.obj) + 1, 0, l);
    return null;
  }
  if (r.kind === 'layer' && verb === 'clearclips') {
    for (const c of r.obj.clips) { const f = makeClip(1, 1, false); Object.assign(c, { ...f, id: c.id, selected: c.selected }); }
    return null;
  }
  if (r.kind === 'column' && verb === 'duplicate') {
    const i = comp.columns.indexOf(r.obj);
    comp.columns.splice(i + 1, 0, makeColumn());
    for (const l of comp.layers) l.clips.splice(i + 1, 0, makeClip(1, i + 2, false));
    return null;
  }
  if (r.kind === 'deck' && verb === 'duplicate') { doPost('/composition/decks/add'); return null; }
  if (r.kind === 'layergroup' && verb === 'add-layer') { const l = makeLayer(comp.layers.length + 1, comp.columns.length); comp.layers.push(l); r.obj.layers.push(l); return null; }
  if (r.kind === 'layergroup' && verb === 'duplicate') { comp.layergroups.push(makeGroup([])); return null; }
  return [404, 'unsupported in mock: ' + s];
}

function doRemove(pathStr) {
  const s = pathStr.replace(/^\/api\/v1/, '');
  const r = resolveObject(s);
  if (!r) return [404, 'not found'];
  const fx = r.rest.join('/').match(/^effects\/(video|audio)\/(\d+)$/);
  if (fx) {
    const list = effectsListFor(r, fx[1]);
    const i = Number(fx[2]) - EFFECT_BASE;
    if (!list || i < 0 || i >= list.length) return [404, 'No effect found at the given offset'];
    if (list[i].is_user_removable === false) return [412, 'not removable'];
    const [e] = list.splice(i, 1);
    undoStack.push({ undo: () => list.splice(i, 0, e) });
    return null;
  }
  if (r.rest.length) return [404, 'not found'];
  if (r.kind === 'layer') {
    if (comp.layers.length <= 1) return [412, 'last layer'];
    comp.layers.splice(comp.layers.indexOf(r.obj), 1);
    for (const g of comp.layergroups) g.layers = g.layers.filter((l) => l !== r.obj);
    return null;
  }
  if (r.kind === 'column') {
    const i = comp.columns.indexOf(r.obj);
    comp.columns.splice(i, 1);
    for (const l of comp.layers) l.clips.splice(i, 1);
    return null;
  }
  if (r.kind === 'deck') {
    if (comp.decks.length <= 1) return [412, 'last deck'];
    const wasSel = r.obj.selected.value;
    comp.decks.splice(comp.decks.indexOf(r.obj), 1);
    if (wasSel) switchDeck(comp.decks[0]);
    return null;
  }
  if (r.kind === 'layergroup') { comp.layergroups.splice(comp.layergroups.indexOf(r.obj), 1); return null; }
  return [404, 'not found'];
}

// ---------------------------------------------------------------------------
// Playback simulation: advance connected clips' positions.
// ---------------------------------------------------------------------------

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = now - lastTick;
  lastTick = now;
  const speed = comp.speed.value;
  for (const l of comp.layers) {
    for (const c of l.clips) {
      if (c.connected.index < 3 || !c.transport) continue;
      const pos = c.transport.position;
      const dir = c.transport.controls.playdirection.index - 1;
      c._pos = pos.value + dir * dt * c.transport.controls.speed.value * speed;
      if (c._pos > pos.max) c._pos = 0;
      if (c._pos < 0) c._pos = pos.max;
      pos.value = c._pos;
      notify(pos);
    }
  }
}, 100);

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

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.ico': 'image/x-icon' };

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
    const api = p.slice('/api/v1'.length) || '/';
    const raw = await readBody(req);
    let body = raw;
    try { if (raw && (req.headers['content-type'] || '').includes('json')) body = JSON.parse(raw); } catch { /* keep raw */ }

    if (req.method === 'GET' && api === '/product') return json(res, 200, { name: 'Arena', major: 7, minor: 23, micro: 2, revision: 51094 });
    if (req.method === 'GET' && api === '/composition') return json(res, 200, strip(comp));
    if (req.method === 'GET' && api === '/effects') return json(res, 200, effectCatalog);
    if (req.method === 'GET' && api === '/sources') return json(res, 200, sourceCatalog);
    if (req.method === 'GET' && api === '/composition/thumbnail/dummy') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(thumbPng(0, 99)); }
    if (req.method === 'GET' && api === '/composition/monitors') return json(res, 200, [{ id: 1, name: 'Composition' }, ...comp.layers.map((l, i) => ({ id: 100 + i, name: 'Layer ' + (i + 1), associated_object: '/composition/layers/by-id/' + l.id }))]);
    const snap = api.match(/^\/composition\/monitors\/(\d+)\/snapshot(\.png|\.jpg)?$/);
    if (req.method === 'GET' && snap) {
      const live = comp.layers.flatMap((l) => l.clips).filter((c) => c.connected.index >= 3);
      const hue = live.length ? live[live.length - 1]._hue : 0;
      res.writeHead(200, { 'Content-Type': snap[2] === '.jpg' ? 'image/jpeg' : 'image/png', 'Cache-Control': 'no-store' });
      return res.end(thumbPng(hue, Math.floor(Date.now() / 100) % 60 / 3));
    }
    const thumb = api.match(/^\/composition\/clips\/by-id\/(\d+)\/thumbnail(?:\/\d+)?$/);
    if (req.method === 'GET' && thumb) {
      const c = findClip(Number(thumb[1]));
      if (!c) return empty(res, 404);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=31536000' });
      return res.end(thumbPng(c._hue, c.connected.index === 0 ? 99 : 0));
    }
    const byId = api.match(/^\/parameter\/by-id\/(\d+)(\/reset|\/trigger|\/phase-source)?$/);
    if (byId) {
      const prm = params.get(Number(byId[1]));
      if (!prm) return empty(res, 404);
      if (!byId[2] && req.method === 'GET') return json(res, 200, paramView(prm));
      if (!byId[2] && req.method === 'PUT') { setValue(prm, body && typeof body === 'object' ? body.value : body); return empty(res); }
      if (byId[2] === '/reset') { resetParam(prm); return empty(res); }
      if (byId[2] === '/trigger') { onEvent(prm, true); return empty(res); }
      if (byId[2] === '/phase-source') {
        if (req.method === 'GET') return json(res, 200, { phase_source: prm._phase || 'static' });
        if (req.method === 'PUT') { prm._phase = body.phase_source; return empty(res); }
        if (req.method === 'DELETE') { prm._phase = 'static'; return empty(res); }
      }
    }
    if (req.method === 'POST' && api === '/composition/action') {
      if (raw === 'undo') {
        const u = undoStack.pop();
        if (!u) { res.writeHead(412, { 'Content-Type': 'text/plain' }); return res.end('Nothing to undo'); }
        u.undo(); broadcastComposition();
        res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('{ Undo }');
      }
      if (raw === 'redo') { res.writeHead(412, { 'Content-Type': 'text/plain' }); return res.end('Nothing to redo'); }
      return empty(res, 400);
    }
    if (req.method === 'POST' && api === '/composition/save') return empty(res);
    if (req.method === 'POST' && api === '/composition/new') return empty(res);
    if (req.method === 'POST' && api === '/composition/open') return empty(res);
    // Connect / select / clear over REST.
    if (req.method === 'POST' && /\/(connect|select|clear)$/.test(api)) {
      const v = raw === '' ? undefined : body === true || body === 'true' ? true : body === false || body === 'false' ? false : undefined;
      const ok = v === undefined ? (handleTrigger(api, true), handleTrigger(api, false)) : handleTrigger(api, v);
      return empty(res, ok ? 204 : 404);
    }
    // Object GET / PUT by path.
    const ro = resolveObject(api);
    if (ro && ro.rest.length === 0 && ro.kind !== 'groupcolumn') {
      if (req.method === 'GET') return json(res, 200, strip(ro.obj));
      if (req.method === 'DELETE') { const err = doRemove(api); if (err) return empty(res, err[0]); broadcastComposition(); return empty(res); }
      if (req.method === 'PUT') { applyPut(ro.obj, body); return empty(res); }
    }
    if (req.method === 'POST') { const err = doPost(api, body); if (err) return empty(res, err[0]); broadcastComposition(); return empty(res); }
    if (req.method === 'DELETE') { const err = doRemove(api); if (err) return empty(res, err[0]); broadcastComposition(); return empty(res); }
    return empty(res, 404);
  }

  // Test hook: drop every WebSocket connection (simulates Wi-Fi loss).
  if (p === '/__mock/drop') { for (const c of clients) c.ws.terminate(); return empty(res); }
  // Test hook: every filled clip with the file it was opened from (Drop tests).
  if (p === '/__mock/sources') {
    const out = [];
    comp.layers.forEach((l, li) => l.clips.forEach((c, ci) => { if (c._source) out.push({ id: c.id, layer: li + 1, column: ci + 1, source: c._source }); }));
    return json(res, 200, out);
  }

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

// Recursively apply a PUT body ({ video: { opacity: { value: 0.5 } } }).
function applyPut(target, body) {
  if (!body || typeof body !== 'object' || !target) return;
  for (const [k, v] of Object.entries(body)) {
    const t = target[k];
    if (t && t.valuetype && v && typeof v === 'object' && 'value' in v) setValue(t, v.index !== undefined ? v.index : v.value);
    else if (t && typeof t === 'object') applyPut(t, v);
  }
}

function resetParam(p) {
  if (!defaults.has(p.id)) return;
  setValue(p, defaults.get(p.id));
}

// ---------------------------------------------------------------------------
// WebSocket server
// ---------------------------------------------------------------------------

// The 'ws' package is only needed for the controller's live updates. Without
// it (npm install not run) the REST API still works, which is all Drop needs.
let WebSocketServer = null;
try { ({ WebSocketServer } = await import('ws')); } catch { console.error('mock: the "ws" package is not installed (run npm install in dev/); WebSocket updates are off, REST still works.'); }
const wss = WebSocketServer ? new WebSocketServer({ noServer: true }) : null;
server.on('upgrade', (req, socket, head) => {
  if (!wss || !req.url.startsWith('/api/v1')) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

if (wss) wss.on('connection', (ws) => {
  const client = { ws, subs: new Map() };
  clients.add(client);
  log('ws connected, clients:', clients.size);
  ws.send(JSON.stringify(strip(comp)));
  ws.send(JSON.stringify({ type: 'sources_update', value: sourceCatalog }));
  ws.send(JSON.stringify({ type: 'effects_update', value: effectCatalog }));

  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(String(data)); } catch { return; }
    const { action } = msg;
    if (action === 'post' || action === 'remove') {
      const err = action === 'post' ? doPost(msg.path, msg.body) : doRemove(msg.path);
      send(client, { id: msg.id, error: err ? err[1] : null });
      if (!err) broadcastComposition();
      return;
    }
    const pathStr = msg.parameter;
    if (typeof pathStr !== 'string') return;
    if (action === 'trigger') { handleTrigger(pathStr, msg.value); return; }
    const prm = resolveParamPath(pathStr);
    if (!prm) { send(client, { type: 'error', path: pathStr, error: 'Invalid parameter path' }); return; }
    if (action === 'subscribe') { client.subs.set(prm.id, pathStr); send(client, { ...paramView(prm), type: 'parameter_subscribed', path: pathStr }); }
    else if (action === 'unsubscribe') { client.subs.delete(prm.id); send(client, { ...paramView(prm), type: 'parameter_unsubscribed', path: pathStr }); }
    else if (action === 'get') send(client, { ...paramView(prm), type: 'parameter_get', path: pathStr });
    else if (action === 'set') { setValue(prm, msg.value); send(client, { ...paramView(prm), type: 'parameter_set', path: pathStr }); }
    else if (action === 'reset') resetParam(prm);
  });
  ws.on('close', () => { clients.delete(client); log('ws closed, clients:', clients.size); });
});

server.listen(PORT, () => {
  console.log(`Mock Resolume Arena 7.23 on http://localhost:${PORT}  (effect offset base ${EFFECT_BASE})`);
  console.log(`Open the controller at http://localhost:${PORT}/imminence/`);
});
