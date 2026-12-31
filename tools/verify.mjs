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
  original:    ['box', 'skin', { original: [0] }],
};
const want = process.env.CASES?.split(',');
const cases = Object.entries(ALL).filter(([k]) => !want || want.includes(k));

const EXTENSIONS = new Set(['KHR_materials_clearcoat', 'KHR_materials_sheen', 'KHR_materials_specular', 'KHR_materials_ior', 'KHR_texture_transform', 'KHR_materials_emissive_strength', 'KHR_materials_unlit', 'KHR_mesh_quantization', 'EXT_mesh_gpu_instancing', 'EXT_texture_webp']);
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

// The share of the surface whose triangles collapse to a line in UV space: paint smeared to streaks.
function flatTriangles(p, floats, ints) {
  const P = floats(p.attributes.POSITION), U = floats(p.attributes.TEXCOORD_0), ix = p.indices === undefined ? P.map((_, i) => i).slice(0, P.length / 3) : ints(p.indices);
  let all = 0, flat = 0;
  for (let i = 0; i + 2 < ix.length; i += 3) {
    const [a, b, c] = [ix[i], ix[i + 1], ix[i + 2]], d = (k, v) => P[v * 3 + k] - P[a * 3 + k];
    const area = Math.hypot(d(1, b) * d(2, c) - d(2, b) * d(1, c), d(2, b) * d(0, c) - d(0, b) * d(2, c), d(0, b) * d(1, c) - d(1, b) * d(0, c));
    const uv = Math.abs((U[b * 2] - U[a * 2]) * (U[c * 2 + 1] - U[a * 2 + 1]) - (U[c * 2] - U[a * 2]) * (U[b * 2 + 1] - U[a * 2 + 1]));
    all += area;
    if (uv === 0) flat += area;
  }
  return all ? flat / all : 0;
}
// The box round the whole scene, from the file's own numbers. Rigged files are posed by their
// bones, so they are left to the picture check.
function extent(j) {
  if (j.skins) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const mul = (a, b) => Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((s, k) => s + a[k * 4 + i % 4] * b[(i >> 2) * 4 + k], 0));
  const local = n => {
    if (n.matrix) return n.matrix;
    const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [a, b, c] = n.scale || [1, 1, 1], [p, q, r] = n.translation || [0, 0, 0];
    return [(1 - 2 * (y * y + z * z)) * a, 2 * (x * y + z * w) * a, 2 * (x * z - y * w) * a, 0, 2 * (x * y - z * w) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + x * w) * b, 0, 2 * (x * z + y * w) * c, 2 * (y * z - x * w) * c, (1 - 2 * (x * x + y * y)) * c, 0, p, q, r, 1];
  };
  const visit = (i, up) => {
    const n = j.nodes[i], m = mul(up, local(n));
    if (n.mesh !== undefined) for (const pr of j.meshes[n.mesh].primitives) {
      const a = j.accessors[pr.attributes.POSITION], loose = m.some((v, k) => k < 12 && k % 4 < 3 && k % 5 && Math.abs(v) > 1e-6);
      if (loose) { min.loose = true; continue; } // turned: its corner box would overstate it
      for (let c = 0; c < 8; c++) { const v = [0, 1, 2].map(k => (c >> k & 1 ? a.max : a.min)[k]); for (let k = 0; k < 3; k++) { const x = m[k] * v[0] + m[4 + k] * v[1] + m[8 + k] * v[2] + m[12 + k]; min[k] = Math.min(min[k], x); max[k] = Math.max(max[k], x); } }
    }
    for (const c of n.children || []) visit(c, m);
  };
  for (const i of j.scenes[j.scene || 0].nodes) visit(i, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  return min.loose || !Number.isFinite(min[0]) ? null : { min, size: max.map((v, k) => v - min[k]) };
}

function inspect(file, treatment, opts) {
  const b = fs.readFileSync(file), len = b.readUInt32LE(12), j = JSON.parse(b.subarray(20, 20 + len)), bin = b.subarray(28 + len), bad = [];
  const floats = i => { const a = j.accessors[i], v = j.bufferViews[a.bufferView], n = a.count * SIZE[a.type], o = (v.byteOffset || 0) + (a.byteOffset || 0); return Array.from({ length: n }, (_, k) => bin.readFloatLE(o + k * 4)); };
  const ints = i => { const a = j.accessors[i], v = j.bufferViews[a.bufferView], o = (v.byteOffset || 0) + (a.byteOffset || 0), w = { 5121: 1, 5123: 2, 5125: 4 }[a.componentType]; return Array.from({ length: a.count }, (_, k) => bin.readUIntLE(o + k * w, w)); };
  const verts = new Map();
  for (const m of j.meshes) for (const p of m.primitives) {
    const mat = j.materials[p.material], ours = mat?.name?.startsWith('MTexture_') && mat.name !== 'MTexture_cord', at = p.attributes;
    if (!ours) continue;
    if (at.COLOR_0 !== undefined) bad.push('vertex colours tint the painting');
    if (at.NORMAL === undefined) bad.push('no normals');
    const tex = mat.pbrMetallicRoughness, used = [tex?.baseColorTexture, tex?.metallicRoughnessTexture, mat.normalTexture, mat.occlusionTexture].filter(Boolean);
    if (!tex?.baseColorTexture) bad.push('no painting');
    for (const t of used) if (at['TEXCOORD_' + (t.texCoord || 0)] === undefined) bad.push('a map reads UVs that are not there');
    if (treatment === 'skin' && !opts.normalize) { const n = flatTriangles(p, floats, ints); if (n > 0.02) bad.push(`${(n * 100).toFixed(0)}% of the surface has no painting to show`); }
    if (at.TEXCOORD_1 !== undefined && !used.some(t => t.texCoord === 1)) bad.push('unused UV set');
    if (treatment === 'dissolve' && mat.alphaMode !== 'MASK') bad.push('dissolve lost its holes');
    for (const k of ['POSITION', 'TEXCOORD_0']) if (at[k] !== undefined && !verts.has(at[k])) { verts.set(at[k], 1); if (floats(at[k]).some(x => !Number.isFinite(x))) bad.push(k + ' has bad numbers'); }
  }
  for (const e of j.extensionsUsed || []) if (!EXTENSIONS.has(e)) bad.push('unexpected extension ' + e);
  if (b.length !== b.readUInt32LE(8)) bad.push('truncated');
  if (!j.scenes?.[j.scene || 0]?.nodes?.length) bad.push('empty scene');
  if (!j.nodes.some(n => n.extras?.mtexture)) bad.push('no record of how it was made');
  if (opts.normalize) {
    const s = extent(j);
    if (s && (Math.abs(Math.max(...s.size) - 1) > 0.002 || Math.abs(s.min[1]) > 0.002)) bad.push(`not one metre on the floor: ${s.size.map(x => x.toFixed(3))} from ${s.min[1].toFixed(3)}`);
  }
  if (opts.original?.includes(0) && j.meshes.length && !j.materials.some(m => !m.name?.startsWith('MTexture_'))) bad.push('the part left original was painted');
  if (/mtIndex|mtCord/.test(JSON.stringify(j.nodes))) bad.push('private notes left in the file');
  return { bad: [...new Set(bad)], note: `${(b.length / 1e6).toFixed(2)}MB meshes=${j.meshes.length} tex=${(j.textures || []).length}` };
}

// one window per model, every case in turn: also proves nothing leaks from case to case
function run(model) {
  return new Promise(resolve => {
    // a folder of its own, so nothing already in outDir can be touched and two models with
    // one name cannot meet
    const stem = path.basename(model).replace(/\.[^.]+$/, ''), dir = fs.mkdtempSync(path.join(path.resolve(outDir), `${stem}-`));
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
