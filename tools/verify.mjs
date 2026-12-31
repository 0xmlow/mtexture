// tools/verify.mjs — wrap a set of models every way the app can, headless, and prove each
// output is right: it is valid, carries nothing it should not, and photographs the same
// as the preview (docs/selfcheck.js). Run before every release:
//
//   node tools/verify.mjs <outDir> <art.jpg> [model.glb ...]
//
// With no models it builds the awkward ones in tools/fixtures.mjs.
// ELECTRON=/path/to/electron overrides the binary (default ./node_modules/.bin/electron),
// CASES=box,tri narrows the matrix, JOBS=3 sets how many run at once, KEEP=1 keeps the GLBs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [outDir, art, ...given] = process.argv.slice(2);
if (!outDir || !art) { console.error('usage: node tools/verify.mjs <outDir> <art> [model ...]'); process.exit(2); }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// .bin/electron is a launcher: killing it leaves the app running. Ask the package for the real binary.
const launcher = fs.realpathSync(process.env.ELECTRON || path.join(ROOT, 'node_modules/.bin/electron'));
const ELECTRON = path.basename(launcher) === 'cli.js' ? createRequire(launcher)('./index.js') : launcher;
// after a crash or a kill macOS asks whether to reopen windows, and waits for ever
const QUIET = process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : [];
fs.mkdirSync(outDir, { recursive: true });
const models = given.length ? given : await (await import('./fixtures.mjs')).build(path.join(outDir, 'fixtures'));

const ALL = {
  native:      ['native', 'skin', {}],
  box:         ['box', 'skin', {}],
  tri:         ['triplanar', 'skin', {}],
  cyl:         ['cylinder', 'skin', {}],
  sphere:      ['sphere', 'skin', {}],
  planar:      ['planar', 'skin', {}],
  view:        ['view', 'skin', {}],
  boxbake:     ['box', 'skin', { bake: true, keep: true, finish: 'original' }],
  boxkeep:     ['box', 'skin', { keep: true, finish: 'original' }],
  stain:       ['triplanar', 'skin', { blend: 'multiply', mix: 0.8, keep: true }],
  gloss:       ['cylinder', 'skin', { finish: 'gloss', impasto: 0.6, tiles: 2, rotate: 30 }],
  drape:       ['box', 'drape', {}],
  dissolve:    ['native', 'dissolve', {}],
  dissolvetri: ['triplanar', 'dissolve', {}],
  normalize:   ['planar', 'skin', { normalize: true, size: 1024 }],
};
const want = process.env.CASES?.split(',');
const cases = Object.entries(ALL).filter(([k]) => !want || want.includes(k));

const EXTENSIONS = new Set(['KHR_materials_clearcoat', 'KHR_materials_sheen', 'KHR_materials_specular', 'KHR_materials_ior', 'KHR_texture_transform', 'KHR_materials_emissive_strength', 'KHR_materials_unlit', 'KHR_mesh_quantization', 'EXT_mesh_gpu_instancing', 'EXT_texture_webp']);
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function inspect(file, treatment, opts) {
  const b = fs.readFileSync(file), len = b.readUInt32LE(12), j = JSON.parse(b.subarray(20, 20 + len)), bin = b.subarray(28 + len), bad = [];
  const floats = i => { const a = j.accessors[i], v = j.bufferViews[a.bufferView], n = a.count * SIZE[a.type], o = (v.byteOffset || 0) + (a.byteOffset || 0); return Array.from({ length: n }, (_, k) => bin.readFloatLE(o + k * 4)); };
  const verts = new Map();
  for (const m of j.meshes) for (const p of m.primitives) {
    const mat = j.materials[p.material], ours = mat?.name?.startsWith('MTexture_') && mat.name !== 'MTexture_cord', at = p.attributes;
    if (!ours) continue;
    if (at.COLOR_0 !== undefined) bad.push('vertex colours tint the painting');
    if (at.NORMAL === undefined) bad.push('no normals');
    const tex = mat.pbrMetallicRoughness, used = [tex?.baseColorTexture, tex?.metallicRoughnessTexture, mat.normalTexture, mat.occlusionTexture].filter(Boolean);
    if (!tex?.baseColorTexture) bad.push('no painting');
    for (const t of used) if (at['TEXCOORD_' + (t.texCoord || 0)] === undefined) bad.push('a map reads UVs that are not there');
    if (at.TEXCOORD_1 !== undefined && !used.some(t => t.texCoord === 1)) bad.push('unused UV set');
    if (treatment === 'dissolve' && mat.alphaMode !== 'MASK') bad.push('dissolve lost its holes');
    for (const k of ['POSITION', 'TEXCOORD_0']) if (at[k] !== undefined && !verts.has(at[k])) { verts.set(at[k], 1); if (floats(at[k]).some(x => !Number.isFinite(x))) bad.push(k + ' has bad numbers'); }
  }
  for (const e of j.extensionsUsed || []) if (!EXTENSIONS.has(e)) bad.push('unexpected extension ' + e);
  if (b.length !== b.readUInt32LE(8)) bad.push('truncated');
  const top = j.nodes[j.scenes[j.scene || 0].nodes[0]];
  if (!JSON.stringify(j.scenes) && !top) bad.push('empty scene');
  if (!j.nodes.some(n => n.extras?.mtexture)) bad.push('no record of how it was made');
  if (opts.normalize && !j.nodes.some(n => n.name === 'MTexture' && (n.scale || n.matrix))) bad.push('not normalized');
  if (/mtIndex|mtCord/.test(JSON.stringify(j.nodes))) bad.push('private notes left in the file');
  return { bad: [...new Set(bad)], note: `${(b.length / 1e6).toFixed(2)}MB meshes=${j.meshes.length} tex=${(j.textures || []).length}` };
}

// one window per model, every case in turn: also proves nothing leaks from case to case
function run(model) {
  return new Promise(resolve => {
    const stem = path.basename(model).replace(/\.[^.]+$/, ''), dir = path.join(outDir, stem);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const copy = path.join(dir, path.basename(model)), log = path.join(dir, 'debug.txt'), t0 = Date.now();
    fs.copyFileSync(model, copy, fs.constants.COPYFILE_FICLONE); // on APFS a clone costs nothing
    const list = cases.map(([name, [mode, treatment, opts]]) => ({ name, mode, treatment, opts, out: path.join(dir, `${name}.out.glb`), shot: path.join(outDir, `${stem}__${name}.png`) }));
    const p = spawn(ELECTRON, [ROOT, '--test', copy, path.resolve(art), ...QUIET], { env: { ...process.env, MTEXTURE_CASES: JSON.stringify(list), MTEXTURE_DEBUG: log } });
    const done = new Set();
    let out = '', rest = '', timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => { p.kill('SIGKILL'); out += '\nTIMEOUT'; }, 60000); };
    const report = (c, bad, note) => {
      const dbg = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim() : '';
      fs.rmSync(log, { force: true });
      if (!process.env.KEEP) fs.rmSync(c.out, { force: true });
      done.add(c.name);
      rows.push(bad);
      console.log(`${bad.length ? 'FAIL' : 'OK  '} ${stem.padEnd(16)} ${c.name.padEnd(12)} ${note} ${/ms=\d+/.exec(dbg)?.[0] || ''} ${/diff=.*/.exec(dbg)?.[0] || ''}${bad.length ? '\n     ' + bad.join('; ') : ''}`);
    };
    const line = l => {
      const m = /^CASE (\S+) TEST_(OK|FAIL) (.*)/.exec(l), c = m && list.find(x => x.name === m[1]);
      if (!c) return;
      alive();
      if (m[2] === 'FAIL') return report(c, [m[3]], '');
      try { const { bad, note } = inspect(c.out, c.treatment, c.opts); report(c, bad, note); } catch (err) { report(c, ['unreadable: ' + err.message], ''); }
    };
    const feed = d => { out += d; rest += d; const ls = rest.split('\n'); rest = ls.pop(); ls.forEach(line); };
    p.stdout.on('data', feed); p.stderr.on('data', feed);
    alive();
    p.on('close', () => {
      clearTimeout(timer);
      for (const c of list) if (!done.has(c.name)) report(c, [(out.match(/TIMEOUT|TEST_FAIL.*/) || ['the app closed early'])[0]], '');
      if (!process.env.KEEP) fs.rmSync(dir, { recursive: true, force: true });
      console.log(`     ${stem}: ${cases.length} cases in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      resolve();
    });
  });
}

const queue = models.map(m => path.resolve(m)), rows = [];
await Promise.all(Array.from({ length: Number(process.env.JOBS) || 3 }, async () => { while (queue.length) await run(queue.shift()); }));
const failed = rows.filter(r => r.length).length;
console.log(failed ? `VERIFY FAILED: ${failed} of ${rows.length}` : `VERIFY OK: ${rows.length} wraps`);
process.exit(failed ? 1 : 0);
