// prepare.js — runs once, when a model is loaded, so that the rest of the engine can
// assume every mesh is the same kind of thing: float attributes, an index, normals,
// one material, glTF texture orientation, and a name its animations can find.
import * as THREE from 'three';
import { indexed } from './mesh.js';

const FLOATS = new Set(['position', 'normal', 'tangent', 'color', 'uv', 'uv1', 'uv2', 'uv3', 'skinWeight']);

// Quantised attributes (KHR_mesh_quantization, meshopt) are stored as small integers.
// Inflating a surface past their range wraps it round to the far side of the model.
function plain(at, name) {
  if (at.isBufferAttribute && !at.normalized && !at.isInterleavedBufferAttribute
    && (at.array instanceof Float32Array || !FLOATS.has(name) && name !== 'morph')) return at;
  const m = at.itemSize, get = [at.getX, at.getY, at.getZ, at.getW];
  const a = name === 'skinIndex' ? new Uint16Array(at.count * m) : new Float32Array(at.count * m);
  for (let i = 0; i < at.count; i++) for (let j = 0; j < m; j++) a[i * m + j] = get[j].call(at, i);
  return new THREE.BufferAttribute(a, m);
}

function cleanGeometry(src, flipV) {
  let g = new THREE.BufferGeometry();
  g.name = src.name;
  for (const [k, at] of Object.entries(src.attributes)) {
    if (at.itemSize > 4 || at.count !== src.attributes.position.count) continue;
    if (!FLOATS.has(k) && k !== 'skinIndex') continue; // custom attributes have no meaning on a wrapped surface
    g.setAttribute(k, plain(at, k));
  }
  for (const [k, l] of Object.entries(src.morphAttributes || {})) g.morphAttributes[k] = l.map(a => plain(a, 'morph'));
  g.morphTargetsRelative = src.morphTargetsRelative;
  g.groups = src.groups.map(x => ({ ...x }));
  if (src.index) g.setIndex(new THREE.BufferAttribute(new Uint32Array(src.index.array), 1));
  // one NaN would poison the bounding box, the camera and every projection
  const p = g.attributes.position.array;
  if (p.some(v => !Number.isFinite(v))) g.setAttribute('position', new THREE.BufferAttribute(p.map(v => (Number.isFinite(v) ? v : 0)), 3));
  // glTF: a mesh without normals is flat shaded. Lit materials read missing normals as black.
  if (!g.attributes.normal) {
    if (g.index) g = g.toNonIndexed();
    g.computeVertexNormals();
  }
  if (flipV) for (const k of ['uv', 'uv1', 'uv2', 'uv3']) {
    const at = g.attributes[k];
    if (!at) continue;
    const a = Float32Array.from(at.array);
    for (let i = 1; i < a.length; i += 2) a[i] = 1 - a[i];
    g.setAttribute(k, new THREE.BufferAttribute(a, 2));
  }
  const n = g.attributes.position.count;
  if (g.index) {
    // an index that points outside the mesh would read garbage in every loop below
    const ix = g.index.array;
    for (let i = 0; i < ix.length; i++) if (ix[i] >= n) ix[i] = 0;
  }
  g = indexed(g);
  if (n <= 65535 || g.attributes.position.count <= 65535) g.setIndex(new THREE.BufferAttribute(new Uint16Array(g.index.array), 1));
  return g;
}

const MAPS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'bumpMap', 'alphaMap', 'specularMap'];

// A texture that never arrived still sits on its material, with nothing in it. It draws as
// black or nothing, and the exporter stops dead on it.
const empty = t => !t.isCompressedTexture && (!t.image || t.image.data === null || t.image.width === 0);

// FBX arrives with Phong materials and textures stored upside down for its V-up UVs.
// Converted here, "before", an untouched part and the exported file all agree.
function cleanMaterial(m, flipV) {
  let out = m;
  for (const [k, t] of Object.entries(m)) if (t?.isTexture && empty(t)) m[k] = null;
  if (m.isMeshPhongMaterial || m.isMeshLambertMaterial) {
    out = new THREE.MeshStandardMaterial({ metalness: 0, roughness: m.shininess > 0 ? Math.min(1, Math.sqrt(2 / (m.shininess + 2)) + 0.15) : 0.9 });
    out.name = m.name;
    for (const k of ['map', 'normalMap', 'aoMap', 'emissiveMap', 'alphaMap']) if (m[k]) out[k] = m[k];
    out.color.copy(m.color); out.emissive.copy(m.emissive); out.emissiveIntensity = m.emissiveIntensity;
    if (m.normalScale) out.normalScale.copy(m.normalScale);
    for (const k of ['side', 'opacity', 'transparent', 'alphaTest', 'vertexColors']) out[k] = m[k];
  }
  if (flipV) {
    for (const k of MAPS) {
      const t = out[k];
      if (!t || t.flipY === false || t.isCompressedTexture) continue;
      t.flipY = false;
      t.offset.y = 1 - t.repeat.y - t.offset.y;
      t.needsUpdate = true;
    }
    if (out.normalMap) out.normalScale.y *= -1;
  }
  return out;
}

// A mesh with several materials becomes one mesh per material, each its own part.
function splitByMaterial(mesh) {
  const mats = mesh.material, geo = mesh.geometry;
  if (!Array.isArray(mats)) return [];
  const used = geo.groups.filter(g => mats[g.materialIndex] && g.count > 0);
  const ids = [...new Set(used.map(g => g.materialIndex))];
  if (ids.length < 2) { mesh.material = mats[ids[0] ?? 0] || new THREE.MeshStandardMaterial(); geo.groups = []; return []; }
  const ix = geo.index.array;
  const make = id => {
    const runs = used.filter(g => g.materialIndex === id).map(g => ix.subarray(g.start, Math.min(ix.length, g.start + g.count)));
    const all = new Uint32Array(runs.reduce((a, r) => a + r.length, 0));
    let o = 0;
    for (const r of runs) { all.set(r, o); o += r.length; }
    const g = new THREE.BufferGeometry();
    // keep only the vertices this material uses
    const map = new Map(), order = [];
    const out = all.map(v => { let k = map.get(v); if (k === undefined) { k = order.length; map.set(v, k); order.push(v); } return k; });
    const gather = at => {
      const m = at.itemSize, a = new at.array.constructor(order.length * m);
      order.forEach((v, i) => { for (let j = 0; j < m; j++) a[i * m + j] = at.array[v * m + j]; });
      return Object.assign(new THREE.BufferAttribute(a, m), { name: at.name });
    };
    for (const [k, at] of Object.entries(geo.attributes)) g.setAttribute(k, gather(at));
    for (const [k, l] of Object.entries(geo.morphAttributes)) g.morphAttributes[k] = l.map(gather);
    g.morphTargetsRelative = geo.morphTargetsRelative;
    g.setIndex(new THREE.BufferAttribute(out, 1));
    return g;
  };
  // the first material stays on the original mesh, so animations still find it
  const rest = ids.slice(1).map(id => {
    const g = make(id), m = mesh.isSkinnedMesh ? new THREE.SkinnedMesh(g, mats[id]) : new THREE.Mesh(g, mats[id]);
    m.name = THREE.PropertyBinding.sanitizeNodeName((mesh.name || 'part') + '_' + (mats[id].name || id));
    if (mesh.morphTargetInfluences) { m.morphTargetInfluences = [...mesh.morphTargetInfluences]; m.morphTargetDictionary = { ...mesh.morphTargetDictionary }; }
    if (mesh.isSkinnedMesh) { m.bindMode = mesh.bindMode; m.bind(mesh.skeleton, mesh.bindMatrix); }
    return m;
  });
  mesh.geometry = make(ids[0]);
  mesh.material = mats[ids[0]];
  rest.forEach(m => mesh.add(m));
  return rest;
}

// Copies placed by EXT_mesh_gpu_instancing become one ordinary mesh. The painting has to run
// across all of them, and one shared set of UVs can only ever repeat the same patch.
function expand(mesh) {
  const src = mesh.geometry, n = src.attributes.position.count, N = mesh.count, ix = src.index.array;
  if (n * N > 4e6) throw new Error(`One part of this model repeats ${N.toLocaleString('en')} times, which is too much to paint. Export it with fewer copies.`);
  const g = new THREE.BufferGeometry(), M = new THREE.Matrix4(), R = new THREE.Matrix3(), v = new THREE.Vector3();
  for (const [k, at] of Object.entries(src.attributes)) {
    const a = new at.array.constructor(at.array.length * N);
    for (let c = 0; c < N; c++) a.set(at.array, c * at.array.length);
    g.setAttribute(k, new THREE.BufferAttribute(a, at.itemSize));
  }
  const out = new Uint32Array(ix.length * N), { position, normal, tangent } = g.attributes;
  for (let c = 0; c < N; c++) {
    mesh.getMatrixAt(c, M); R.getNormalMatrix(M);
    const flip = M.determinant() < 0;
    for (let i = c * n; i < (c + 1) * n; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(M); position.setXYZ(i, v.x, v.y, v.z);
      v.fromBufferAttribute(normal, i).applyMatrix3(R).normalize(); normal.setXYZ(i, v.x, v.y, v.z);
      if (tangent) { v.set(tangent.getX(i), tangent.getY(i), tangent.getZ(i)).transformDirection(M); tangent.setXYZ(i, v.x, v.y, v.z); }
    }
    for (let i = 0; i < ix.length; i += 3) {
      const o = c * ix.length + i;
      out[o] = ix[i] + c * n; out[o + 1] = ix[i + (flip ? 2 : 1)] + c * n; out[o + 2] = ix[i + (flip ? 1 : 2)] + c * n;
    }
    for (const x of src.groups) g.addGroup(x.start + c * ix.length, x.count, x.materialIndex);
  }
  g.setIndex(new THREE.BufferAttribute(out, 1));
  const one = new THREE.Mesh(g, mesh.material);
  one.name = mesh.name; one.userData = mesh.userData;
  mesh.updateMatrix(); mesh.matrix.decompose(one.position, one.quaternion, one.scale);
  if (mesh.children.length) one.add(...mesh.children);
  mesh.parent.add(one); mesh.removeFromParent(); mesh.dispose();
  return one;
}

// Returns { root, parts }. Throws when there is nothing to paint.
export function prepareModel(root, animations = [], { flipV = false } = {}) {
  const geos = new Map(), mats = new Map(), meshes = [];
  root.traverse(o => { if (o.isMesh && o.geometry?.attributes?.position?.count) meshes.push(o); });
  for (const o of meshes) {
    if (!geos.has(o.geometry)) geos.set(o.geometry, cleanGeometry(o.geometry, flipV));
    o.geometry = geos.get(o.geometry);
    const fix = m => { if (!m) m = new THREE.MeshStandardMaterial(); if (!mats.has(m)) mats.set(m, cleanMaterial(m, flipV)); return mats.get(m); };
    o.material = Array.isArray(o.material) ? o.material.map(fix) : fix(o.material);
  }
  const split = new Map();
  meshes.forEach((m, i) => { if (m.isInstancedMesh) m = meshes[i] = expand(m); const more = splitByMaterial(m); if (more.length) split.set(m, more); });
  let tris = 0, parts = 0;
  root.traverse(o => { if (o.isMesh && o.geometry?.index) { tris += o.geometry.index.count / 3; parts++; } });
  if (!parts || tris < 1) throw new Error('There is no surface in this file to paint, only bones, lights or empty groups.');

  // clips address nodes by name, or by uuid when a node has none; clones get new uuids
  const byId = new Map();
  let n = 0;
  root.traverse(o => { if (!o.name) { o.name = 'node_' + n++; byId.set(o.uuid, o.name); } });
  for (const clip of animations) for (const t of clip.tracks) {
    const dot = t.name.lastIndexOf('.'), id = t.name.slice(0, dot);
    if (byId.has(id)) t.name = byId.get(id) + t.name.slice(dot);
  }
  // a face split into skin, eyes and lips still has to smile all at once
  for (const [m, more] of split) for (const clip of animations) for (const t of [...clip.tracks]) {
    if (!t.name.startsWith(m.name + '.morphTargetInfluences')) continue;
    for (const o of more) { const c = t.clone(); c.name = o.name + t.name.slice(m.name.length); clip.tracks.push(c); }
  }
  root.updateMatrixWorld(true);
  return { root, parts, tris };
}
