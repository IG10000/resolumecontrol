// Unit tests for the cue command parser and the keyword clip search.
//   node tests/cues.cjs
const path = require('node:path');
const C = require(path.join(__dirname, '..', 'imminence', 'js', '35-cue-parse.js'));

let failures = 0, passes = 0;
function check(cond, msg, extra) {
  if (cond) { passes++; console.log('  ✓', msg); }
  else { failures++; console.log('  ✗', msg, extra !== undefined ? JSON.stringify(extra) : ''); }
}

const layers = [
  { index: 1, name: 'Background' }, { index: 2, name: 'Logos' }, { index: 3, name: 'Lyrics' }, { index: 4, name: 'FX' },
];
const columns = [
  { index: 1, name: 'Intro' }, { index: 2, name: 'Verse' }, { index: 3, name: 'Chorus' }, { index: 4, name: 'Column 4' }, { index: 5, name: 'Finale' },
];
let id = 1;
const clip = (name, layer, column, extra = {}) => ({ id: id++, name, layer, column, layerName: layers[layer - 1].name, ...extra });
const clips = [
  clip('Logo Loop', 2, 1), clip('Logo Sting', 2, 2), clip('Neon Tunnel', 1, 1), clip('Gold Particles', 1, 2),
  clip('Smoke Logo', 4, 3), clip('Strobe Hit', 4, 1), clip('City Night', 1, 3), clip('Chrome Waves', 1, 4),
  clip('Logo Loop', 4, 5), clip('Ink Drop', 3, 2), clip('One Love Lyrics', 3, 1), clip('', 3, 4, { file: 'D:/Shows/EKO/brand_reveal_v2.mov' }),
];
const ctx = { clips, layers, columns };
const P = (t) => C.parse(t, ctx);

console.log('\n=== clip cues ===');
let r = P('logo loop on layer 2, fade in');
check(r.ok && r.action === 'fire' && r.clip.name === 'Logo Loop' && r.clip.layer === 2, 'logo loop on layer 2 picks the layer-2 copy', r);
check(r.fade && r.seconds === 2, 'fade in gives a 2 s fade', r.seconds);
r = P('Logo loop on layer two fade in over 5 seconds');
check(r.ok && r.clip.layer === 2 && r.seconds === 5, 'number words and "over 5 seconds"', r);
r = P('logo loop on layer 4');
check(r.ok && r.clip.layer === 4 && !r.fade, 'same clip name, other layer', r);
r = P('logo loop');
check(r.ok && r.choices && r.choices.length === 2, 'two clips called Logo Loop: asks which', r);
r = P('bring up the tunnel slowly');
check(r.ok && r.clip.name === 'Neon Tunnel' && r.seconds === 4, 'bring up ... slowly = 4 s fade', r);
r = P('play neon tunel');
check(r.ok && r.clip.name === 'Neon Tunnel' && !r.fade, 'one typo still finds the clip', r);
r = P('hit the strobe');
check(r.ok && r.clip.name === 'Strobe Hit' && !r.fade, 'hit = cut, no fade', r);
r = P('quick fade to chrome waves');
check(r.ok && r.clip.name === 'Chrome Waves' && r.seconds === 1, 'quick fade = 1 s', r);
r = P('gold particles on 1');
check(r.ok && r.clip.name === 'Gold Particles', 'trailing "on 1"', r);
r = P('one love lyrics');
check(r.ok && r.clip.name === 'One Love Lyrics', 'number words inside a clip name', r);
r = P('brand reveal');
check(r.ok && r.clip.file && r.clip.file.includes('brand_reveal'), 'matches by file name when the clip has no name', r);
r = P('logo loop on layer 3');
check(r.ok && r.warning, 'warns when the clip is not on the asked layer', r);
r = P('dancing robots');
check(!r.ok && r.action === 'fire' && r.searchText === 'dancing robots', 'unknown clip hands words to the meaning search', r);
r = P('stop smoke logo');
check(r.ok && r.action === 'layerClear' && r.layer === 4, 'stop <clip> stops that clip\'s layer', r);
r = P('fade out the tunnel');
check(r.ok && r.action === 'fadeOut' && r.layer === 1 && r.seconds === 2, 'fade out <clip> fades its layer', r);

console.log('\n=== layer, column and show cues ===');
r = P('fade out layer 3 over 5 seconds');
check(r.ok && r.action === 'fadeOut' && r.layer === 3 && r.seconds === 5, 'fade out layer 3 over 5 seconds', r);
r = P('stop layer 1');
check(r.ok && r.action === 'layerClear' && r.layer === 1, 'stop layer 1', r);
r = P('clear layer to');
check(r.ok && r.action === 'layerClear' && r.layer === 2, 'speech "layer to" = layer 2', r);
r = P('layer 2 50%');
check(r.ok && r.action === 'level' && r.layer === 2 && r.value === 0.5 && r.target === 'master', 'layer 2 50%', r);
r = P('layer 3 opacity 20 percent');
check(r.ok && r.action === 'level' && r.target === 'opacity' && r.value === 0.2, 'layer opacity', r);
r = P('solo layer 4');
check(r.ok && r.action === 'solo' && r.value === true && r.layer === 4, 'solo', r);
r = P('unsolo layer 4');
check(r.ok && r.action === 'solo' && r.value === false, 'unsolo', r);
r = P('bypass layer 3');
check(r.ok && r.action === 'bypass' && r.value === true, 'bypass', r);
r = P('next on layer 2');
check(r.ok && r.action === 'step' && r.dir === 1 && r.layer === 2, 'next clip on a layer', r);
r = P('column 4');
check(r.ok && r.action === 'column' && r.column === 4, 'column by number', r);
r = P('fire column five');
check(r.ok && r.action === 'column' && r.column === 5, 'column by number word', r);
r = P('go chorus');
check(r.ok && r.action === 'column' && r.column === 3, 'column by name', r);
r = P('column 9');
check(!r.ok, 'no such column', r);
r = P('stop layer 7');
check(!r.ok && /no layer 7/i.test(r.explain), 'no such layer', r);
r = P('stop all');
check(r.ok && r.action === 'stopAll' && r.needsConfirm, 'stop all needs a second tap', r);
r = P('blackout');
check(r.ok && r.action === 'stopAll', 'blackout', r);
r = P('bpm 128');
check(r.ok && r.action === 'bpm' && r.value === 128, 'bpm 128', r);
r = P('set tempo to one hundred twenty');
check(r.ok && r.action === 'bpm' && r.value === 120, 'tempo in words', r);
r = P('master 80');
check(r.ok && r.action === 'compMaster' && r.value === 0.8, 'composition master', r);
r = P('stop');
check(!r.ok, 'a bare "stop" does nothing', r);
r = P('');
check(!r.ok && r.action === 'none', 'empty line', r);

console.log('\n=== keyword clip search ===');
const docs = clips.map((c) => ({ key: c.id, name: c.name, file: c.file, layerName: c.layerName, labels: c.name === 'Gold Particles' ? ['gold', 'slow', 'dark'] : [] }));
let s = C.search('slow gold particles', docs);
check(s.length && s[0].doc.name === 'Gold Particles', 'slow gold particles finds Gold Particles first', s.map((x) => x.doc.name));
s = C.search('logo', docs);
check(s.length >= 3 && s.every((x) => /logo/i.test(x.doc.name)), 'logo finds the logo clips', s.map((x) => x.doc.name));
s = C.search('lyrics', docs);
check(s.some((x) => x.doc.name === 'Ink Drop'), 'layer names count (Ink Drop is on Lyrics)', s.map((x) => x.doc.name));
s = C.search('the', docs);
check(s.length === 0, 'filler words find nothing', s.length);

// Speed: a big composition must parse instantly on a phone.
const many = [];
for (let l = 1; l <= 20; l++) for (let c = 1; c <= 60; c++) many.push({ id: l * 1000 + c, name: `Clip ${['neon', 'gold', 'smoke', 'logo', 'wave'][c % 5]} ${c}`, layer: l, column: c });
const t0 = Date.now();
for (let i = 0; i < 20; i++) C.parse('gold 37 on layer 5 fade in', { clips: many, layers, columns });
const ms = (Date.now() - t0) / 20;
check(ms < 40, `parses a 1,200-clip show in ${ms.toFixed(1)} ms`);

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
