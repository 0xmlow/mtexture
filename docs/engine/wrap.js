// wrap.js — one model, one or more paintings, one wrapped clone. No file I/O here: the
// desktop app, the web page and batch mode all call the same function.
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { drape, cords, dissolveGeometry, bakeDissolveTexture } from './wraplab.js';
import { modelFrame, project, placement, placed, regions } from './project.js';
import { makeAtlas, uvProblem } from './atlas.js';
import { fromCorners, worldPositions, worldNormals, restMatrix, vertexMatrix, triCount } from './mesh.js';
import { makeSurface, originalSurface, resolveFinish, impastoNormal } from './surface.js';

export const NOTES = {
  nouv: 'Some parts have no UVs of their own, so Native used Box there.',
  shards: 'This model is in thousands of loose pieces. Box keeps more detail on it than Triplanar.',
  impasto: "Impasto takes the place of the model's own bumps.",
  noview: 'View needs an aim. Turn the model to the angle you want, then press Aim from here.',
};

export function canvasTexture(canvas, { srgb = true, mime = 'image/jpeg', anisotropy = 8 } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.flipY = false;                       // glTF convention
  t.userData.mimeType = mime;            // JPEG unless alpha matters: ~15x smaller than PNG
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = anisotropy;
  return t;
}

// Per-art derived textures, made once and kept on the art record.
function dissolveTexOf(art, anisotropy) {
  return (art.dissolveTex ||= canvasTexture(bakeDissolveTexture(art.canvas, 0.24), { mime: 'image/png', anisotropy }));
}
function impastoOf(art, anisotropy) {
  return (art.impastoTex ||= canvasTexture(impastoNormal(art.canvas), { srgb: false, anisotropy }));
}

// Everything worth keeping between wraps of one model. Treatments and projections are
// the slow parts; placement and finish changes reuse both.
export class WrapCache {
  constructor(base) { this.base = base; this.key = null; this.parts = new Map(); this.frame = null; this.clones = new Map(); }
  dispose() {
    this.empty();
    for (const t of this.clones.values()) t.dispose();
    this.clones.clear();
  }
  // Only what the graphics card has seen needs releasing. The other geometry kept here is
  // copied by share() before it is ever drawn.
  empty() {
    for (const p of this.parts.values()) { p.bakes.forEach(b => b.geo.dispose()); p.paint?.map.dispose(); p.paint?.bump?.dispose(); }
    this.parts.clear();
  }
  // the same map read through another UV set (glTF allows one per texture)
  onChannel(tex, ch) {
    if (!tex || tex.channel === ch) return tex;
    const k = tex.uuid + '|' + ch;
    if (!this.clones.has(k)) { const c = tex.clone(); c.channel = ch; this.clones.set(k, c); }
    return this.clones.get(k);
  }
}

function areaOf(index, P) {
  let area = 0;
  for (let i = 0; i + 2 < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3;
    const x1 = P[b] - P[a], y1 = P[b + 1] - P[a + 1], z1 = P[b + 2] - P[a + 2], x2 = P[c] - P[a], y2 = P[c + 1] - P[a + 1], z2 = P[c + 2] - P[a + 2];
    area += Math.hypot(y1 * z2 - z1 * y2, z1 * x2 - x1 * z2, x1 * y2 - y1 * x2) / 2;
  }
  return area;
}

function makePart(obj, geo) {
  const index = geo.index.array, P = worldPositions(obj, geo), mirrored = restMatrix(obj).determinant() < 0;
  let reg = null;
  return {
    geo, index, P, uv: geo.attributes.uv ? geo.attributes.uv.array : null, area: areaOf(index, P),
    region: () => (reg ||= regions(index, P, worldNormals(obj, geo), mirrored)),
    shapes: new Map(), bakes: new Map(), own: undefined, fresh: null,
  };
}

const pow2 = v => 2 ** Math.round(Math.log2(Math.max(1, v)));
const keep2 = (map, key, make) => { // remember the last few projections, not every one ever tried
  if (map.has(key)) return map.get(key);
  if (map.size >= 2) { const [k, v] = map.entries().next().value; v.geo?.dispose(); map.delete(k); }
  const v = make();
  map.set(key, v);
  return v;
};

// Which layout the bake lands in: the model's own when it is clean, a fresh one otherwise.
// Stacked islands are only a problem when the painting differs between them, which under
// NATIVE it never does.
function layoutOf(part, baker, stackedOk) {
  const layout = (corners, fresh) => {
    const p = new Float32Array(part.index.length * 3);
    for (let i = 0; i < part.index.length; i++) { p[i * 3] = corners[i * 2]; p[i * 3 + 1] = corners[i * 2 + 1]; }
    return { corners, position: new THREE.BufferAttribute(p, 3), fresh };
  };
  if (part.own === undefined) {
    part.own = uvProblem(part) ? null : layout(project(part, UNIT, { mode: 'native' }).uv, false);
    if (part.own) {
      const g = new THREE.BufferGeometry().setAttribute('position', part.own.position);
      part.own.stacked = baker.overlap(g) > 0.03;
      g.dispose();
    }
  }
  if (part.own && (stackedOk || !part.own.stacked)) return part.own;
  if (!part.fresh) { const a = makeAtlas(part); part.fresh = Object.assign(layout(a.uv, true), { charts: a.charts }); }
  return part.fresh;
}
const UNIT = { center: new THREE.Vector3(), size: new THREE.Vector3(1, 1, 1), L: 1 };

function bakeGeometry(part, layout, pr, channel) {
  const g = new THREE.BufferGeometry(), n = part.index.length, set = (k, a, s) => g.setAttribute(k, new THREE.BufferAttribute(a, s));
  g.setAttribute('position', layout.position.clone());
  set('proj', pr.uv, 2);
  if (pr.tri) { set('pX', pr.tri.pX, 2); set('pY', pr.tri.pY, 2); set('pZ', pr.tri.pZ, 2); set('tw', pr.tri.w, 3); }
  const ouv = new Float32Array(n * 2), ocol = new Float32Array(n * 4).fill(1), col = part.geo.attributes.color, own = part.geo.attributes['uv' + (channel || '')]?.array;
  for (let i = 0; i < n; i++) {
    const k = part.index[i];
    if (own) { ouv[i * 2] = own[k * 2]; ouv[i * 2 + 1] = own[k * 2 + 1]; }
    if (col) for (let j = 0; j < col.itemSize; j++) ocol[i * 4 + j] = col.array[k * col.itemSize + j];
  }
  set('ouv', ouv, 2); set('ocol', ocol, 4);
  return g;
}

// base: a prepared model. s: the settings, plus { place, partArt, artIndex }.
export function wrapModel({ base, renderer, baker, arts, s, cache, preview = false, animated = false }) {
  const report = { notes: new Set(), baked: 0, fresh: 0, parts: 0, tris: 0 };
  const root = SkeletonUtils.clone(base);
  root.updateMatrixWorld(true);
  const aniso = renderer.capabilities.getMaxAnisotropy();
  const meshes = [];
  root.traverse(o => { if (o.isMesh) { o.userData.mtIndex = meshes.length; meshes.push(o); } });
  report.parts = meshes.length;
  if (!cache.frame) cache.frame = modelFrame(meshes.map(m => worldPositions(m, m.geometry)));
  const frame = cache.frame;

  const tkey = s.treatment === 'skin' ? 'skin' : `${s.treatment}|${s.amount}`;
  if (cache.key !== tkey) {
    cache.empty(); cache.key = tkey;
  }
  const budget = Math.max(4000, Math.min(200000, 1.2e6 / meshes.length));
  const partOf = (i, obj) => {
    if (cache.parts.has(i)) return cache.parts.get(i);
    let geo = obj.geometry;
    if (s.treatment !== 'skin') {
      const M = restMatrix(obj);
      geo = geo.clone();
      geo = s.treatment === 'drape' ? drape(geo, s.amount, frame.L / (M.getMaxScaleOnAxis() || 1), budget) : dissolveGeometry(geo, s.amount, M, frame, budget, g => vertexMatrix(obj, g));
    }
    const part = makePart(obj, geo);
    cache.parts.set(i, part);
    return part;
  };

  const jobs = meshes.map((obj, i) => {
    const ai = s.partArt?.has(i) ? s.partArt.get(i) : s.artIndex;
    return ai < 0 || !arts[ai] ? null : { obj, i, art: arts[ai], part: partOf(i, obj), orig: originalSurface(obj.material) };
  });
  const mixing = s.blend !== 'replace' || s.mix < 1;
  const total = jobs.reduce((a, j) => a + (j ? j.part.area : 0), 0) || 1;
  const sheet = preview ? Math.min(512, s.size) : s.size;
  const dissolving = s.treatment === 'dissolve', shared = new Map();
  if (s.mode === 'view' && !s.view) report.notes.add('noview');

  for (const [i, job] of jobs.entries()) {
    if (!job) { report.tris += triCount(meshes[i].geometry); continue; } // this part keeps its own material
    const { obj, art, part, orig } = job;
    const artTex = dissolving ? dissolveTexOf(art, aniso) : art.tex;
    const popts = { mode: s.mode, axis: s.axis, fit: s.fit, aspect: art.aspect, view: s.view };
    const pkey = [s.mode, s.axis, s.fit, art.aspect.toFixed(4), s.mode === 'view' && s.view ? s.view.matrix.elements.join() : ''].join('|');
    const place = placement(s.place, art.aspect), cutout = orig.cut > 0 && (!!orig.map || orig.vertexColors && part.geo.attributes.color?.itemSize === 4);
    const baking = s.bake && s.mode !== 'native' || s.mode === 'triplanar' || mixing || cutout;
    if (s.mode === 'native' && !part.uv) report.notes.add('nouv');

    // the model's own maps keep reading its own UVs, moved to a second set when the
    // painting needs the first
    const relief = s.keep ? { ...orig } : null;
    if (relief?.normalMap && s.impasto > 0) { relief.normalMap = null; report.notes.add('impasto'); } // one normal map per material
    const uvOf = t => 'uv' + (t.channel || '');
    const kept = [relief?.normalMap, relief?.aoMap, ...(s.finish === 'original' ? [orig.roughnessMap, orig.metalnessMap] : [])].filter(t => t && part.geo.attributes[uvOf(t)]);
    const from = [...new Set(kept.map(t => t.channel))].slice(0, 3);
    const moved = new Map(from.map((c, k) => [c, k + 1])), carry = Object.fromEntries(from.map((c, k) => ['uv' + (k + 1), 'uv' + (c || '')]));
    let to = moved; // which set each kept map ends up reading

    let geo, map, canvas = null, inPlace = false; // inPlace: painted into the model's own layout
    const alpha = dissolving || cutout;
    if (baking) {
      const layout = layoutOf(part, baker, s.mode === 'native');
      if (layout.fresh) report.fresh++;
      const { geo: bg, tri } = keep2(part.bakes, pkey + layout.fresh, () => { const pr = project(part, frame, popts); return { geo: bakeGeometry(part, layout, pr, orig.map?.channel), tri: !!pr.tri }; });
      const size = Math.max(64, Math.min(sheet, pow2(sheet * Math.sqrt(part.area / total) * 1.15)));
      // a new finish or relief does not change the paint, and painting is the slow part
      const key = [pkey, layout.fresh, size, art.tex.uuid, dissolving, place.elements.join(), s.blend, s.mix, alpha].join('|');
      if (part.paint?.key !== key) {
        part.paint?.map.dispose(); part.paint?.bump?.dispose();
        const sheetOf = baker.bake(bg, {
          size, art: artTex, place, triplanar: tri, alpha, blend: s.blend, mix: s.mix,
          orig: mixing || cutout ? orig : null,
        });
        const t = canvasTexture(sheetOf, { mime: alpha ? 'image/png' : 'image/jpeg', anisotropy: aniso });
        t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
        part.paint = { key, canvas: sheetOf, map: t, bump: null };
      }
      ({ canvas, map } = part.paint);
      report.baked++;
      if (layout.fresh) {
        const k = from.join();
        if (part.atlasGeo?.key !== k) part.atlasGeo = { key: k, geo: fromCorners(part.geo, layout.corners, { drop: ['color', 'tangent'], carry }) };
        geo = part.atlasGeo.geo;
        if (layout.charts > 8000) report.notes.add('shards');
      } else { geo = part.geo; inPlace = true; to = new Map(from.map(c => [c, c])); }
    } else {
      const shape = keep2(part.shapes, pkey + '|' + from.join(), () => {
        const pr = project(part, frame, popts);
        const g = fromCorners(part.geo, pr.uv, { drop: ['color', 'tangent'], carry });
        return { mesh: g, raw: g.attributes.uv.array };
      });
      geo = shape.mesh; map = artTex;
      geo = share(geo);
      geo.setAttribute('uv', new THREE.BufferAttribute(placed(shape.raw, place), 2));
    }
    if (geo === part.geo || geo === part.atlasGeo?.geo) geo = share(geo);
    // COLOR_0 multiplies the base colour in every glTF viewer whether the material asks
    // or not, so leaving it in tints the painting everywhere except this preview
    geo.deleteAttribute('color');
    const tangents = geo.attributes.tangent && s.treatment === 'skin' && inPlace && relief?.normalMap && !relief.normalMap.channel;
    const hadTangents = !!part.geo.attributes.tangent, wanted = new Set(to.values());
    if (!tangents) geo.deleteAttribute('tangent');
    for (const k of [1, 2, 3]) if (!wanted.has(k)) geo.deleteAttribute('uv' + k);

    let normalMap = null;
    if (s.impasto > 0) {
      if (canvas) normalMap = part.paint.bump ||= canvasTexture(impastoNormal(canvas), { srgb: false, anisotropy: aniso });
      else normalMap = impastoOf(art, aniso);
    }
    const at = t => (kept.includes(t) && to.has(t.channel) ? cache.onChannel(t, to.get(t.channel)) : null);
    if (relief) {
      relief.normalMap = at(orig.normalMap); relief.aoMap = at(orig.aoMap);
      // without tangents three derives them from v-down UVs, which turns green over
      if (hadTangents && !tangents && relief.normalScale) relief.normalScale.y *= -1;
    }
    const spec = {
      finish: resolveFinish(s.finish, s.treatment), map, orig, relief, alpha, normalMap, normalStrength: s.impasto * 1.6,
      wear: { roughnessMap: at(orig.roughnessMap), metalnessMap: at(orig.metalnessMap) },
    };
    // parts that would get identical materials share one: fewer programs, smaller files
    const plain = !canvas && !kept.length && spec.finish !== 'original', skey = `${art.tex.uuid}|${orig.side}`;
    obj.material = plain && shared.get(skey) || makeSurface(spec);
    if (plain) shared.set(skey, obj.material);
    obj.geometry = geo;
    report.tris += triCount(geo);
  }

  // cords go round the largest draped part only: one bundle, not one per part
  if (s.treatment === 'drape' && !animated) {
    let big = null, bv = -1;
    for (const j of jobs) if (j) {
      const z = new THREE.Box3().setFromArray(j.part.P).getSize(new THREE.Vector3()), v = Math.max(z.x, frame.L * 0.01) * Math.max(z.y, frame.L * 0.01) * Math.max(z.z, frame.L * 0.01);
      if (v > bv) { bv = v; big = j; }
    }
    if (big) {
      const mat = new THREE.MeshPhysicalMaterial({ color: 0x2d2b28, roughness: 0.9, sheen: 0.6, sheenRoughness: 0.7 });
      mat.name = 'MTexture_cord';
      const inv = root.matrixWorld.clone().invert();
      (big.part.cords ||= cords(big.part.P)).forEach((cg, k) => {
        const m = new THREE.Mesh(cg.clone().applyMatrix4(inv), mat);
        m.name = 'MTexture_cord_' + k;
        m.userData.mtCord = true;
        root.add(m);
      });
    }
  }
  if (!preview) baker.trim();
  return { root, report, frame };
}

// A new geometry over the same attribute arrays: cheap to make, safe to dispose.
function share(geo) {
  const g = new THREE.BufferGeometry();
  g.name = geo.name;
  for (const [k, a] of Object.entries(geo.attributes)) g.setAttribute(k, new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
  for (const [k, l] of Object.entries(geo.morphAttributes)) g.morphAttributes[k] = l.map(a => new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
  g.morphTargetsRelative = geo.morphTargetsRelative;
  if (geo.index) g.setIndex(new THREE.BufferAttribute(geo.index.array, 1));
  return g;
}
