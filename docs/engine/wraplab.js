// wraplab.js — the treatments: DRAPE, its cords, and DISSOLVE.
// Everything here must survive GLTFExporter, so treatments are baked into geometry
// and into an RGBA texture, never into a custom shader.
import * as THREE from 'three';
import { positionGroups, adjacency } from './mesh.js';

// ---------- value noise (3D), enough for melt and wrinkle ----------
function hash3(x, y, z) {
  let h = x * 374761393 + y * 668265263 + z * 1274126177;
  h = (h ^ (h >> 13)) * 1274126177;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}
const fade = t => t * t * (3 - 2 * t);
export function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = fade(xf), v = fade(yf), w = fade(zf);
  let n = 0;
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
    const wx = i ? u : 1 - u, wy = j ? v : 1 - v, wz = k ? w : 1 - w;
    n += hash3(xi + i, yi + j, zi + k) * wx * wy * wz;
  }
  return n * 2 - 1;
}

// ---------- moving a surface without tearing it ----------
const scaleOf = geo => {
  geo.computeBoundingBox();
  const s = geo.boundingBox.getSize(new THREE.Vector3());
  return Math.max(s.x, s.y, s.z) || 1;
};
const groupsOf = (geo, S) => positionGroups(geo.attributes.position, S * 1e-5);

// Normals after a deformation. Vertices split by a UV seam must keep sharing one normal
// or the seam shows up as a crease. `was` holds the normals from before: vertices that
// disagreed then (a hard edge) still disagree now; pass null to smooth everything.
function renormal(geo, grp, was) {
  const pos = geo.attributes.position, ix = geo.index.array, n = pos.count;
  const face = new Float32Array(n * 3);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i + 2 < ix.length; i += 3) {
    a.fromBufferAttribute(pos, ix[i]); b.fromBufferAttribute(pos, ix[i + 1]); c.fromBufferAttribute(pos, ix[i + 2]);
    b.sub(a).cross(c.sub(a));
    for (let j = 0; j < 3; j++) { const k = ix[i + j] * 3; face[k] += b.x; face[k + 1] += b.y; face[k + 2] += b.z; }
  }
  const head = new Int32Array(grp.G).fill(-1), next = new Int32Array(n), out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { next[i] = head[grp.gid[i]]; head[grp.gid[i]] = i; }
  for (let i = 0; i < n; i++) {
    let x = 0, y = 0, z = 0;
    for (let k = head[grp.gid[i]]; k !== -1; k = next[k]) {
      if (was && was[i * 3] * was[k * 3] + was[i * 3 + 1] * was[k * 3 + 1] + was[i * 3 + 2] * was[k * 3 + 2] < 0.94) continue;
      x += face[k * 3]; y += face[k * 3 + 1]; z += face[k * 3 + 2];
    }
    const L = Math.hypot(x, y, z);
    if (L > 0) { out[i * 3] = x / L; out[i * 3 + 1] = y / L; out[i * 3 + 2] = z / L; } else out[i * 3 + 1] = 1;
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(out, 3));
}

function alongNormals(geo, grp, fn) {
  const pos = geo.attributes.position, nrm = geo.attributes.normal, N = new Float32Array(grp.G * 3), D = new Float32Array(grp.G);
  for (let i = 0; i < pos.count; i++) { const g = grp.gid[i] * 3; N[g] += nrm.getX(i); N[g + 1] += nrm.getY(i); N[g + 2] += nrm.getZ(i); }
  for (let g = 0; g < grp.G; g++) {
    const i = grp.first[g], L = Math.hypot(N[g * 3], N[g * 3 + 1], N[g * 3 + 2]) || 1;
    D[g] = fn(pos.getX(i), pos.getY(i), pos.getZ(i)) / L;
  }
  for (let i = 0; i < pos.count; i++) {
    const g = grp.gid[i], d = D[g];
    pos.setXYZ(i, pos.getX(i) + N[g * 3] * d, pos.getY(i) + N[g * 3 + 1] * d, pos.getZ(i) + N[g * 3 + 2] * d);
  }
}

// Taubin smoothing: a shrink step (lambda) and an inflate step (mu) per pass, so the
// surface loses its detail without losing its volume. Open edges are pinned, or a
// bottle with an open label band pulls apart.
function taubin(geo, grp, iterations, lambda = 0.6, mu = -0.63) {
  const pos = geo.attributes.position, { gid, G, first } = grp;
  const { start, end, list, open } = adjacency(geo.index.array, gid, G);
  let cur = new Float32Array(G * 3), nxt = new Float32Array(G * 3);
  for (let g = 0; g < G; g++) { cur[g * 3] = pos.getX(first[g]); cur[g * 3 + 1] = pos.getY(first[g]); cur[g * 3 + 2] = pos.getZ(first[g]); }
  const step = f => {
    for (let g = 0; g < G; g++) {
      const o = g * 3, n = end[g] - start[g];
      if (open[g] || !n) { nxt[o] = cur[o]; nxt[o + 1] = cur[o + 1]; nxt[o + 2] = cur[o + 2]; continue; }
      let x = 0, y = 0, z = 0;
      for (let k = start[g]; k < end[g]; k++) { const m = list[k] * 3; x += cur[m]; y += cur[m + 1]; z += cur[m + 2]; }
      nxt[o] = cur[o] + (x / n - cur[o]) * f;
      nxt[o + 1] = cur[o + 1] + (y / n - cur[o + 1]) * f;
      nxt[o + 2] = cur[o + 2] + (z / n - cur[o + 2]) * f;
    }
    [cur, nxt] = [nxt, cur];
  };
  for (let it = 0; it < iterations; it++) { step(lambda); step(mu); }
  for (let i = 0; i < pos.count; i++) { const g = gid[i] * 3; pos.setXYZ(i, cur[g], cur[g + 1], cur[g + 2]); }
}

// Split every edge longer than maxEdge until none are (or the triangle budget runs
// out). A box with eight corners cannot drape or sag: there is nothing to bend.
// Every attribute is interpolated at the midpoint, morph targets included, so UVs, normals
// and shape keys survive. Bones are matched by number: the first bone at one end is often
// not the first bone at the other.
export function subdivide(geo, maxEdge, maxTris = 250000) {
  const all = x => ({ ...x.attributes, ...Object.fromEntries(Object.entries(x.morphAttributes).flatMap(([k, l]) => l.map((a, i) => [`${k}|${i}`, a]))) });
  let g = geo;
  const names = Object.keys(all(g));
  for (let pass = 0; pass < 8; pass++) {
    const idx = g.index.array, pos = g.attributes.position;
    const tris = idx.length / 3;
    const long = (a, b) => {
      const dx = pos.getX(a) - pos.getX(b), dy = pos.getY(a) - pos.getY(b), dz = pos.getZ(a) - pos.getZ(b);
      return dx*dx + dy*dy + dz*dz > maxEdge * maxEdge;
    };
    let splits = 0;
    for (let t = 0; t < tris; t++) {
      const a = idx[t*3], b = idx[t*3+1], c = idx[t*3+2];
      splits += long(a, b) + long(b, c) + long(c, a);
    }
    if (!splits || tris + splits * 1.5 > maxTris) break;
    const data = {}, size = {}, from = all(g);
    for (const k of names) {
      const at = from[k];
      size[k] = at.itemSize;
      // getX..getW denormalise quantised attributes; getComponent would hand back raw ints
      const get = [at.getX, at.getY, at.getZ, at.getW].map(f => f.bind(at)), d = new Array(at.count * at.itemSize);
      for (let i = 0; i < at.count; i++) for (let j = 0; j < at.itemSize; j++) d[i * at.itemSize + j] = get[j](i);
      data[k] = d;
    }
    let count = pos.count;
    const mids = new Map();
    const mid = (a, b) => {
      const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      let m = mids.get(key);
      if (m !== undefined) return m;
      m = count++;
      for (const k of names) {
        const s = size[k], d = data[k];
        if (k !== 'skinIndex' && k !== 'skinWeight') for (let j = 0; j < s; j++) d.push((d[a*s+j] + d[b*s+j]) / 2);
      }
      if (data.skinIndex && data.skinWeight) {
        const s = size.skinIndex, pull = new Map();
        for (const v of [a, b]) for (let j = 0; j < s; j++) { const w = data.skinWeight[v*s+j]; if (w > 0) { const n = data.skinIndex[v*s+j]; pull.set(n, (pull.get(n) || 0) + w); } }
        const top = [...pull].sort((x, y) => y[1] - x[1]).slice(0, s), sum = top.reduce((x, y) => x + y[1], 0) || 1;
        for (let j = 0; j < s; j++) { data.skinIndex.push(top[j]?.[0] ?? 0); data.skinWeight.push(top[j] ? top[j][1] / sum : 0); }
      }
      mids.set(key, m);
      return m;
    };
    const out = [];
    for (let t = 0; t < tris; t++) {
      const a = idx[t*3], b = idx[t*3+1], c = idx[t*3+2];
      const s0 = long(a, b), s1 = long(b, c), s2 = long(c, a);
      const m0 = s0 ? mid(a, b) : -1, m1 = s1 ? mid(b, c) : -1, m2 = s2 ? mid(c, a) : -1;
      if (s0 && s1 && s2) out.push(a,m0,m2, m0,b,m1, m2,m1,c, m0,m1,m2);
      else if (s0 && s1) out.push(m0,b,m1, a,m0,m1, a,m1,c);
      else if (s1 && s2) out.push(m2,m1,c, a,b,m1, a,m1,m2);
      else if (s2 && s0) out.push(a,m0,m2, m0,b,c, m0,c,m2);
      else if (s0) out.push(a,m0,c, m0,b,c);
      else if (s1) out.push(a,b,m1, a,m1,c);
      else if (s2) out.push(a,b,m2, m2,b,c);
      else out.push(a,b,c);
    }
    const ng = new THREE.BufferGeometry();
    for (const k of names) {
      const arr = k === 'skinIndex' ? new Uint16Array(data[k]) : new Float32Array(data[k]);
      const at = new THREE.BufferAttribute(arr, size[k]), [kind, i] = k.split('|');
      if (i === undefined) ng.setAttribute(k, at); else (ng.morphAttributes[kind] ||= [])[i] = at;
    }
    ng.morphTargetsRelative = g.morphTargetsRelative;
    ng.setIndex(new THREE.BufferAttribute(count > 65535 ? new Uint32Array(out) : new Uint16Array(out), 1));
    g = ng;
  }
  return g;
}

// ---------- DRAPE ----------
// Christo, in software. Inflate the surface, then smooth it hard so it spans the
// hollows the way real cloth does. Done on the model's own topology rather than a
// separate shell, so its silhouette and UVs both survive.
// L: the whole model's size in this part's units; budget: triangles this part may reach.
export function drape(geo, amount = 1, L = 0, budget = 250000) {
  const g = subdivide(geo, Math.max(scaleOf(geo) / 48, L / 160), budget);
  const S = scaleOf(g), grp = groupsOf(g, S);
  alongNormals(g, grp, () => S * 0.020 * amount);
  taubin(g, grp, Math.round(10 * amount) + 6);
  renormal(g, grp, null);
  const f = 2.6 / S;
  alongNormals(g, grp, (x, y, z) => noise3(x * f, y * f, z * f) * S * 0.013 * amount);
  renormal(g, grp, null);
  return g;
}

// Cinch cords. A taut rope never dips into a hollow: at each height it follows the
// convex hull of the cross-section, pushed out by its own thickness. P holds world
// positions, so a model whose parts are stored lying down is still tied upright.
export function cords(P, { rings = [0.24, 0.52, 0.78], radius = 0.0055 } = {}) {
  const box = new THREE.Box3().setFromArray(P), size = box.getSize(new THREE.Vector3());
  const S = Math.max(size.x, size.y, size.z) || 1, out = [];
  for (const t of rings) {
    const y = box.min.y + size.y * t;
    let pts = [];
    for (let band = 0.02; band <= 0.1 && pts.length < 12; band *= 1.6) {
      pts = [];
      for (let i = 0; i < P.length; i += 3) if (Math.abs(P[i + 1] - y) <= size.y * band) pts.push([P[i], P[i + 2]]);
    }
    const hull = convexHull(pts);
    if (hull.length < 3) continue;
    const r = S * (radius + 0.003), ring = [];
    for (let k = 0; k < 180; k++) { // offset hull: its support point in each direction, plus the rope
      const a = k / 180 * Math.PI * 2, cx = Math.cos(a), cz = Math.sin(a);
      let best = hull[0], bd = -Infinity;
      for (const h of hull) { const d = h[0] * cx + h[1] * cz; if (d > bd) { bd = d; best = h; } }
      ring.push(new THREE.Vector3(best[0] + cx * r, y, best[1] + cz * r));
    }
    const line = new THREE.CurvePath();
    ring.forEach((p, k) => { const q = ring[(k + 1) % ring.length]; if (p.distanceTo(q) > S * 1e-6) line.add(new THREE.LineCurve3(p, q)); });
    const even = line.getSpacedPoints(96).slice(0, -1);
    out.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(even, true), 128, S * radius, 8, true));
  }
  return out;
}

function convexHull(pts) { // Andrew's monotone chain
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = list => {
    const h = [];
    for (const p of list) { while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop(); h.push(p); }
    return h.slice(0, -1);
  };
  return [...half(pts), ...half(pts.reverse())];
}

// ---------- DISSOLVE ----------
// The form melts. Every vertex of every part moves through ONE smooth field in the
// model's own space (mostly down, the top more than the base, plus a slow sideways
// drift), so a bottle cap stays on its bottle and "down" is down whichever way a part
// happens to be stored. M takes the part to model space; frame is the whole model.
// at(g) answers the same question vertex by vertex, for rigged parts.
export function dissolveGeometry(geo, amount, M, frame, budget = 150000, at = () => () => M) {
  const g = subdivide(geo, frame.L / (M.getMaxScaleOnAxis() || 1) / 48, budget);
  const grp = groupsOf(g, scaleOf(g)), was = g.attributes.normal.array.slice();
  const pos = g.attributes.position, S = frame.L, H = frame.size.y, base = frame.box.min.y;
  const to = at(g), inv = new THREE.Matrix4(), v = new THREE.Vector3(), f1 = 0.62 / S, f2 = 1.6 / S;
  for (let i = 0; i < pos.count; i++) {
    const m = to(i);
    inv.copy(m).invert();
    v.fromBufferAttribute(pos, i).applyMatrix4(m);
    const { x, y, z } = v, h = THREE.MathUtils.clamp((y - base) / H, 0, 1); // 0 at the base, 1 at the top
    const sag = (0.6 + 0.4 * noise3(x * f1, y * f1 + 7.1, z * f1)) * h * h;
    const dx = noise3(x * f1 + 3.3, y * f1, z * f1) + 0.35 * noise3(x * f2, y * f2, z * f2 + 1.7);
    const dz = noise3(x * f1, y * f1, z * f1 + 5.9) + 0.35 * noise3(x * f2 + 2.2, y * f2, z * f2);
    v.set(x + dx * S * 0.045 * amount * h, y - sag * H * 0.16 * amount, z + dz * S * 0.045 * amount * h).applyMatrix4(inv);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  renormal(g, grp, was);
  return g;
}

// Bake the erosion into the artwork's alpha channel. glTF has no alphaMap — it reads
// alpha from the base colour texture — so this is the only form the export can carry.
export function bakeDissolveTexture(artCanvas, coverage = 0.24) {
  const W = artCanvas.width, H = artCanvas.height;
  const N = 128;
  const small = document.createElement('canvas');
  small.width = small.height = N;
  const sc = small.getContext('2d', { willReadFrequently: true });
  sc.filter = 'blur(6px)';
  sc.drawImage(artCanvas, 0, 0, N, N);
  sc.filter = 'none';
  const sd = sc.getImageData(0, 0, N, N).data;

  // Dark passages go first. The whisper of noise breaks ties: a painting with one flat
  // colour would otherwise pass or fail the threshold all at once and vanish entirely.
  const lum = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    lum[i] = 0.2126 * sd[i * 4] + 0.7152 * sd[i * 4 + 1] + 0.0722 * sd[i * 4 + 2] + 6 * noise3(x / 14, y / 14, 0.5);
  }
  // a fixed share, so every object in a series loses the same amount however dark its
  // painting happens to be
  const thr = Float32Array.from(lum).sort()[Math.floor(N * N * coverage)];

  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const oc = out.getContext('2d', { willReadFrequently: true });
  oc.drawImage(artCanvas, 0, 0);
  const od = oc.getImageData(0, 0, W, H), px = od.data;
  // interpolate the field, then cut: cutting first left 32-pixel stairs along every hole
  for (let y = 0; y < H; y++) {
    const fy = Math.max(0, Math.min(N - 1, (y + 0.5) / H * N - 0.5)), y0 = Math.floor(fy), y1 = Math.min(N - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.max(0, Math.min(N - 1, (x + 0.5) / W * N - 0.5)), x0 = Math.floor(fx), x1 = Math.min(N - 1, x0 + 1), tx = fx - x0;
      const l = (lum[y0 * N + x0] * (1 - tx) + lum[y0 * N + x1] * tx) * (1 - ty) + (lum[y1 * N + x0] * (1 - tx) + lum[y1 * N + x1] * tx) * ty;
      px[(y * W + x) * 4 + 3] = l > thr ? 255 : 0;
    }
  }
  oc.putImageData(od, 0, 0);
  return out;
}
