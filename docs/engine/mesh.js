// mesh.js — topology helpers shared by the projections, the treatments and the atlas.
// Typed arrays throughout: string keys and Maps of Sets made a million-triangle scan
// take seconds per dial move and hundreds of megabytes.
import * as THREE from 'three';

export const triCount = geo => Math.floor((geo.index ? geo.index.count : geo.attributes.position.count) / 3);

// Co-located vertices share a group. Adjacency is built from POSITION, never from the
// index: a mesh with split UVs or hard normals has several vertices per corner, and
// anything that moves them separately tears the surface open.
export function positionGroups(pos, tol) {
  const n = pos.count, q = 1 / Math.max(tol, 1e-12);
  let cap = 1024; while (cap < n * 2) cap *= 2;
  const table = new Int32Array(cap).fill(-1), mask = cap - 1;
  const gid = new Int32Array(n), first = new Int32Array(n), key = new Float64Array(n * 3);
  let G = 0;
  for (let i = 0; i < n; i++) {
    const x = Math.round(pos.getX(i) * q), y = Math.round(pos.getY(i) * q), z = Math.round(pos.getZ(i) * q);
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
    h = (h ^ (h >>> 15)) & mask;
    let g;
    while ((g = table[h]) !== -1 && !(key[g * 3] === x && key[g * 3 + 1] === y && key[g * 3 + 2] === z)) h = (h + 1) & mask;
    if (g === -1) { g = G++; table[h] = g; first[g] = i; key[g * 3] = x; key[g * 3 + 1] = y; key[g * 3 + 2] = z; }
    gid[i] = g;
  }
  return { gid, G, first: first.subarray(0, G) };
}

// Neighbour lists in one flat array: the neighbours of g are list[start[g] .. end[g]).
// `open` marks groups on an open edge (an edge only one triangle uses).
export function adjacency(index, gid, G) {
  const n = index.length - (index.length % 3);
  const start = new Uint32Array(G + 1), end = new Uint32Array(G), open = new Uint8Array(G);
  const each = fn => {
    for (let i = 0; i < n; i += 3) {
      const a = gid[index[i]], b = gid[index[i + 1]], c = gid[index[i + 2]];
      if (a !== b) { fn(a, b); fn(b, a); }
      if (b !== c) { fn(b, c); fn(c, b); }
      if (c !== a) { fn(c, a); fn(a, c); }
    }
  };
  each(a => { start[a + 1]++; });
  for (let g = 0; g < G; g++) start[g + 1] += start[g];
  const list = new Uint32Array(start[G]);
  for (let g = 0; g < G; g++) end[g] = start[g];
  each((a, b) => { list[end[a]++] = b; });
  for (let g = 0; g < G; g++) {
    const s = start[g], e = end[g];
    if (e === s) continue;
    const row = list.subarray(s, e);
    row.sort();
    let w = s, run = 1;
    for (let k = s + 1; k <= e; k++) {
      if (k < e && list[k] === list[k - 1]) { run++; continue; }
      if (run === 1) open[g] = 1;
      list[w++] = list[k - 1];
      run = 1;
    }
    end[g] = w;
  }
  return { start, end, list, open };
}

// Rebuild a mesh whose UVs were assigned per triangle corner. Corners that share a
// source vertex and land on the same UV stay one vertex, so the result is as compact
// as the projection allows and every other attribute is carried across untouched.
// carry: { newName: sourceName } copies e.g. the model's own uv into uv1.
export function fromCorners(geo, corners, { drop = [], carry = {} } = {}) {
  const idx = geo.index.array, n = idx.length;
  const head = new Int32Array(geo.attributes.position.count).fill(-1);
  const next = new Int32Array(n), src = new Uint32Array(n), out = new Uint32Array(n);
  const U = new Float32Array(n * 2);
  let count = 0;
  for (let c = 0; c < n; c++) {
    const s = idx[c], u = corners[c * 2], v = corners[c * 2 + 1];
    let k = head[s];
    while (k !== -1 && (Math.abs(U[k * 2] - u) > 1e-6 || Math.abs(U[k * 2 + 1] - v) > 1e-6)) k = next[k];
    if (k === -1) {
      k = count++;
      src[k] = s; U[k * 2] = u; U[k * 2 + 1] = v; next[k] = head[s]; head[s] = k;
    }
    out[c] = k;
  }
  const gather = at => {
    const m = at.itemSize, a = new at.array.constructor(count * m), from = at.array;
    for (let k = 0; k < count; k++) for (let j = 0; j < m; j++) a[k * m + j] = from[src[k] * m + j];
    return new THREE.BufferAttribute(a, m, at.normalized);
  };
  const g = new THREE.BufferGeometry();
  g.name = geo.name;
  for (const [k, at] of Object.entries(geo.attributes)) if (!/^uv\d*$/.test(k) && !drop.includes(k)) g.setAttribute(k, gather(at));
  for (const [to, from] of Object.entries(carry)) if (geo.attributes[from]) g.setAttribute(to, gather(geo.attributes[from]));
  g.setAttribute('uv', new THREE.BufferAttribute(U.slice(0, count * 2), 2));
  for (const [k, list] of Object.entries(geo.morphAttributes)) g.morphAttributes[k] = list.map(gather);
  g.morphTargetsRelative = geo.morphTargetsRelative;
  g.setIndex(new THREE.BufferAttribute(count > 65535 ? out : new Uint16Array(out), 1));
  return g;
}

// Exact weld for unindexed meshes (every FBX): vertices whose attributes match bit for
// bit become one. Nothing moves and no tolerance is involved, so tiny models are safe.
export function indexed(geo) {
  if (geo.index) return geo;
  const n = geo.attributes.position.count;
  const ats = [...Object.values(geo.attributes), ...Object.values(geo.morphAttributes).flat()];
  // floats are compared as bits; bone numbers are whole already (and only two bytes wide)
  const bits = ats.map(a => (a.array instanceof Float32Array ? new Uint32Array(a.array.buffer, a.array.byteOffset, a.array.length) : a.array));
  let cap = 1024; while (cap < n * 2) cap *= 2;
  const table = new Int32Array(cap).fill(-1), src = new Uint32Array(n), ix = new Uint32Array(n);
  let count = 0;
  const same = (i, j) => {
    for (let k = 0; k < ats.length; k++) { const m = ats[k].itemSize, b = bits[k]; for (let q = 0; q < m; q++) if (b[i * m + q] !== b[j * m + q]) return false; }
    return true;
  };
  for (let i = 0; i < n; i++) {
    let h = 2166136261;
    for (let k = 0; k < ats.length; k++) { const m = ats[k].itemSize, b = bits[k]; for (let q = 0; q < m; q++) h = Math.imul(h ^ b[i * m + q], 16777619); }
    h = (h ^ (h >>> 13)) & (cap - 1);
    let g;
    while ((g = table[h]) !== -1 && !same(i, src[g])) h = (h + 1) & (cap - 1);
    if (g === -1) { g = count++; table[h] = g; src[g] = i; }
    ix[i] = g;
  }
  const gather = at => {
    const m = at.itemSize, a = new at.array.constructor(count * m);
    for (let k = 0; k < count; k++) for (let j = 0; j < m; j++) a[k * m + j] = at.array[src[k] * m + j];
    return new THREE.BufferAttribute(a, m);
  };
  const g = new THREE.BufferGeometry();
  g.name = geo.name;
  for (const [k, at] of Object.entries(geo.attributes)) g.setAttribute(k, gather(at));
  for (const [k, l] of Object.entries(geo.morphAttributes)) g.morphAttributes[k] = l.map(gather);
  g.morphTargetsRelative = geo.morphTargetsRelative;
  g.groups = geo.groups.map(x => ({ ...x }));
  g.setIndex(new THREE.BufferAttribute(ix, 1));
  return g;
}

// Takes one vertex from the mesh's own space to the model's. A rigged mesh has a different
// answer for every vertex: "down" for a forearm is not "down" for the hips.
export function vertexMatrix(obj, geo) {
  const fixed = restMatrix(obj);
  if (!obj.isSkinnedMesh || !geo.attributes.skinIndex || !geo.attributes.skinWeight) return () => fixed;
  const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight, get = ['getX', 'getY', 'getZ', 'getW'];
  const { bones, boneInverses } = obj.skeleton, M = new THREE.Matrix4();
  const each = bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, boneInverses[i]));
  const before = obj.matrixWorld.clone().multiply(obj.bindMatrixInverse);
  return i => {
    const e = M.elements.fill(0);
    let sum = 0;
    for (let j = 0; j < si.itemSize; j++) {
      const w = sw[get[j]](i), b = each[si[get[j]](i)];
      if (!w || !b) continue;
      sum += w;
      for (let k = 0; k < 16; k++) e[k] += b.elements[k] * w;
    }
    if (!sum) return fixed;
    M.premultiply(before).multiply(obj.bindMatrix);
    return Math.abs(M.determinant()) > 1e-30 ? M : fixed;
  };
}

// Where every vertex really stands, in the space of the exported scene: skinned and
// morphed meshes are posed, because a skinned mesh's own transform says nothing about
// where its skeleton puts it.
export function worldPositions(obj, geo) {
  const pos = geo.attributes.position, n = pos.count, out = new Float32Array(n * 3), v = new THREE.Vector3();
  const posed = obj.isSkinnedMesh || (geo.morphAttributes.position && obj.morphTargetInfluences);
  const was = obj.geometry;
  if (posed) obj.geometry = geo;
  for (let i = 0; i < n; i++) {
    if (posed) obj.getVertexPosition(i, v); else v.fromBufferAttribute(pos, i);
    v.applyMatrix4(obj.matrixWorld);
    out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z;
  }
  obj.geometry = was;
  return out;
}

// One matrix standing in for "local to world". For a skinned mesh it goes through its
// first bone, which carries the unit scale and up-axis fix most rigs hide there.
export function restMatrix(obj) {
  const M = obj.matrixWorld.clone();
  const sk = obj.isSkinnedMesh && obj.skeleton;
  if (!sk || !sk.bones.length) return M;
  return M.multiply(obj.bindMatrixInverse)
    .multiply(new THREE.Matrix4().multiplyMatrices(sk.bones[0].matrixWorld, sk.boneInverses[0]))
    .multiply(obj.bindMatrix);
}

export function worldNormals(obj, geo) {
  const at = geo.attributes.normal, m = new THREE.Matrix3().getNormalMatrix(restMatrix(obj)), v = new THREE.Vector3(), out = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i++) { v.fromBufferAttribute(at, i).applyMatrix3(m).normalize(); out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z; }
  return out;
}
