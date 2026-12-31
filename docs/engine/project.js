// project.js — how the painting maps onto the surface.
//
// Every projection works in MODEL space, not per mesh: one painting runs across all
// the parts of a model at one density, instead of being restretched to each part's
// own bounding box.
//
// Coordinates: u runs left to right across the painting, v runs top to bottom.
// Textures are flipY = false (glTF), so v = 0 is the painting's top row.
//
// A projection is computed once and kept. TILES, TURN and SHIFT are one 3x3 matrix
// applied afterwards, so dragging a dial never re-projects anything.
import * as THREE from 'three';
import { positionGroups, adjacency } from './mesh.js';

const TAU = Math.PI * 2, EDGE_ON = 0.12;

// The six ways to look at a box face: right and up vectors as seen from outside,
// so the painting reads the right way round on every side.
export const VIEWS = [
  { r: [0, 0, -1], u: [0, 1, 0] },  // +x
  { r: [0, 0, 1], u: [0, 1, 0] },   // -x
  { r: [1, 0, 0], u: [0, 0, -1] },  // +y (top, front edge at the bottom)
  { r: [1, 0, 0], u: [0, 0, 1] },   // -y
  { r: [1, 0, 0], u: [0, 1, 0] },   // +z (front)
  { r: [-1, 0, 0], u: [0, 1, 0] },  // -z
];
const dot3 = (a, x, y, z) => a[0] * x + a[1] * y + a[2] * z;

// ---------- the model frame ----------
// Measured from real vertex positions. Transforming each part's bounding box instead
// overstates rotated parts, and is plainly wrong for skinned ones.
export function modelFrame(positions) {
  const box = new THREE.Box3(), v = new THREE.Vector3();
  for (const P of positions) for (let i = 0; i < P.length; i += 3) box.expandByPoint(v.set(P[i], P[i + 1], P[i + 2]));
  if (box.isEmpty()) box.set(new THREE.Vector3(), new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  const L = Math.max(size.x, size.y, size.z) || 1;
  // a flat sheet still needs a thickness to divide by
  for (const k of ['x', 'y', 'z']) size[k] = Math.max(size[k], L * 1e-4);
  return { box, center, size, L };
}

// ---------- placement: tiles, rotation, shift ----------
// Tiles scale about the CENTRE of the painting, so turning the dial up keeps the
// middle of the art on the middle of the object. Rotation happens in physical units,
// so a landscape painting turned 90 degrees stays a painting instead of a squeezed one.
export function placement(p = {}, aspect = 1) {
  const c = Math.cos(p.rotate || 0), s = Math.sin(p.rotate || 0), k = p.tiles || 1;
  const a = k * c, b = -k * s / aspect, d = k * s * aspect, e = k * c;
  return new THREE.Matrix3().set(
    a, b, 0.5 + (p.offsetU || 0) - (a + b) / 2,
    d, e, 0.5 + (p.offsetV || 0) - (d + e) / 2,
    0, 0, 1);
}
export function placed(raw, m) {
  const e = m.elements, out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 2) {
    out[i] = e[0] * raw[i] + e[3] * raw[i + 1] + e[6];
    out[i + 1] = e[1] * raw[i] + e[4] * raw[i + 1] + e[7];
  }
  return out;
}

// Painting size in model units for a face w x h. TRUE keeps the painting's proportions
// and covers the face; STRETCH squeezes the painting to the face.
function paintSize(fit, w, h, A) {
  if (fit === 'stretch') return [w, h];
  const Pw = Math.max(w, h * A);
  return [Pw, Pw / A];
}

function viewCode(x, y, z) {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ax >= ay && ax >= az) return x >= 0 ? 0 : 1;
  if (ay >= az) return y >= 0 ? 2 : 3;
  return z >= 0 ? 4 : 5;
}

// Which side of the box each triangle belongs to. Picking it from the raw face normal
// shatters a dense scan into a patchwork, so normals are averaged over co-located
// vertices, smoothed across the mesh by a number of rings that grows with density, and
// then each triangle takes a majority vote of its corners. Patches become regions.
// All of that is for dense meshes. A triangle that is large next to its part is a real
// facet, and its own shading normal says which way it faces: smoothing a crate across its
// eight corners would fold the thin sides into the wide ones.
// N: world-space shading normals. mirrored: the part's transform flips handedness, so its
// winding points inward.
export function regions(index, P, N, mirrored) {
  const tris = Math.floor(index.length / 3), box = new THREE.Box3().setFromArray(P), z = box.getSize(new THREE.Vector3());
  const { gid, G } = positionGroups(new THREE.BufferAttribute(P, 3), Math.max(z.x, z.y, z.z, 1e-9) * 1e-5);
  const { start, end, list } = adjacency(index, gid, G);
  const flip = mirrored ? -1 : 1;
  let cur = new Float32Array(G * 3), nxt = new Float32Array(G * 3);
  for (let t = 0; t < tris; t++) {
    const a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3;
    const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
    const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    const nx = (e1y * e2z - e1z * e2y) * flip, ny = (e1z * e2x - e1x * e2z) * flip, nz = (e1x * e2y - e1y * e2x) * flip;
    for (let j = 0; j < 3; j++) { const g = gid[index[t * 3 + j]] * 3; cur[g] += nx; cur[g + 1] += ny; cur[g + 2] += nz; }
  }
  const norm = arr => {
    for (let g = 0; g < G * 3; g += 3) {
      const L = Math.hypot(arr[g], arr[g + 1], arr[g + 2]) || 1;
      arr[g] /= L; arr[g + 1] /= L; arr[g + 2] /= L;
    }
  };
  norm(cur);
  const iters = Math.max(3, Math.min(40, Math.round(Math.sqrt(tris) / 40)));
  for (let it = 0; it < iters; it++) {
    for (let g = 0; g < G; g++) {
      let x = cur[g * 3], y = cur[g * 3 + 1], w = cur[g * 3 + 2];
      for (let k = start[g]; k < end[g]; k++) { const m = list[k] * 3; x += cur[m]; y += cur[m + 1]; w += cur[m + 2]; }
      nxt[g * 3] = x; nxt[g * 3 + 1] = y; nxt[g * 3 + 2] = w;
    }
    norm(nxt);
    [cur, nxt] = [nxt, cur];
  }
  // which way each triangle truly faces
  const face = new Float32Array(tris * 3);
  for (let t = 0; t < tris; t++) {
    const a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, w = ux * vy - uy * vx, L = flip / (Math.hypot(x, y, w) || 1);
    face[t * 3] = x * L; face[t * 3 + 1] = y * L; face[t * 3 + 2] = w * L;
  }
  // per triangle corner: the normal that decides sides and blends
  const code = new Uint8Array(tris), facet = new Uint8Array(tris), big = (z.length() * 0.06) ** 2;
  const normal = (t, j, out) => {
    const v = index[t * 3 + j], k = (facet[t] ? v : gid[v]) * 3, from = facet[t] ? N : cur;
    out[0] = from[k]; out[1] = from[k + 1]; out[2] = from[k + 2];
    return out;
  };
  const n3 = [0, 0, 0];
  for (let t = 0; t < tris; t++) {
    const a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3;
    const d = (i, j) => (P[i] - P[j]) ** 2 + (P[i + 1] - P[j + 1]) ** 2 + (P[i + 2] - P[j + 2]) ** 2;
    if (N && Math.max(d(a, b), d(b, c), d(c, a)) > big) facet[t] = 1;
    let x = 0, y = 0, w = 0;
    for (let j = 0; j < 3; j++) { normal(t, j, n3); x += n3[0]; y += n3[1]; w += n3[2]; }
    code[t] = viewCode(x, y, w);
  }
  // two passes of majority vote: corners elect, triangles follow two of three
  const votes = new Uint32Array(G * 6), best = new Uint8Array(G);
  for (let pass = 0; pass < 2; pass++) {
    votes.fill(0);
    for (let c = 0; c < tris * 3; c++) votes[gid[index[c]] * 6 + code[Math.floor(c / 3)]]++;
    for (let g = 0; g < G; g++) {
      let b = 0;
      for (let c = 1; c < 6; c++) if (votes[g * 6 + c] > votes[g * 6 + b]) b = c;
      best[g] = b;
    }
    for (let t = 0; t < tris; t++) {
      if (facet[t]) continue;
      const a = best[gid[index[t * 3]]], b = best[gid[index[t * 3 + 1]]], c = best[gid[index[t * 3 + 2]]];
      if (a === b || a === c) code[t] = a; else if (b === c) code[t] = b;
    }
  }
  // Along a hard edge the vote can hand a triangle to a side it stands edge-on to. Seen from
  // there it is a line, and a line holds no painting.
  for (let t = 0; t < tris; t++) {
    const x = face[t * 3], y = face[t * 3 + 1], w = face[t * 3 + 2];
    if (Math.abs(face[t * 3 + (code[t] >> 1)]) < EDGE_ON && (x || y || w)) code[t] = viewCode(x, y, w);
  }
  return { code, gid, G, normal, face };
}

// Unwrap a triangle's u across a seam of width `period`, so it does not smear the whole
// painting backwards across itself.
function unwrapTri(uv, i, period) {
  const s0 = uv[i * 2];
  for (let j = 1; j < 3; j++) {
    const k = (i + j) * 2;
    uv[k] -= period * Math.round((uv[k] - s0) / period);
  }
}

// ---------- the projections ----------
// part: { index, P (world positions), uv (native, or null), region() -> regions(...) }
// opts: { mode, axis, fit, aspect, view: { matrix, aspect } }
// Returns raw (unplaced) UVs, two per triangle corner. TRI also returns its three
// projections and blend weights, for the bake.
export function project(part, frame, opts) {
  const { index, P } = part, n = index.length - (index.length % 3), tris = n / 3;
  const A = opts.aspect || 1, c = frame.center, S = frame.size;
  const uv = new Float32Array(n * 2);
  let mode = opts.mode;
  if (mode === 'native' && !part.uv) mode = 'box';
  if (mode === 'view' && !opts.view) mode = 'planar';

  if (mode === 'native') {
    for (let i = 0; i < n; i++) { uv[i * 2] = part.uv[index[i] * 2]; uv[i * 2 + 1] = part.uv[index[i] * 2 + 1]; }
    return { mode, uv };
  }
  const flat = (v, Pw, Ph, i, out, o) => {
    const k = index[i] * 3, x = P[k] - c.x, y = P[k + 1] - c.y, z = P[k + 2] - c.z;
    out[o] = 0.5 + dot3(v.r, x, y, z) / Pw; out[o + 1] = 0.5 - dot3(v.u, x, y, z) / Ph;
  };
  const face = v => [Math.abs(dot3(v.r, S.x, S.y, S.z)), Math.abs(dot3(v.u, S.x, S.y, S.z))];

  if (mode === 'box' || mode === 'triplanar') {
    const { code, normal, face: facing } = part.region();
    // one density for every side, so the painting is the same size all round
    const whole = frame.L * Math.max(1, A);
    const sz = VIEWS.map(v => (opts.fit === 'stretch' ? face(v) : [whole, whole / A]));
    if (mode === 'box') {
      for (let i = 0; i < n; i++) { const k = code[Math.floor(i / 3)]; flat(VIEWS[k], sz[k][0], sz[k][1], i, uv, i * 2); }
      return { mode, uv };
    }
    // The sign of each axis comes from the triangle, so a triangle never straddles a
    // mirrored pair. Weights are per corner, so the blend is continuous.
    const pX = new Float32Array(n * 2), pY = new Float32Array(n * 2), pZ = new Float32Array(n * 2), w = new Float32Array(n * 3);
    const q = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let t = 0; t < tris; t++) {
      for (let j = 0; j < 3; j++) normal(t, j, q[j]);
      // a side this triangle stands edge-on to would only smear
      const see = k => Math.min(1, Math.abs(facing[t * 3 + k]) / EDGE_ON);
      const s0 = see(0), s1 = see(1), s2 = see(2);
      const side = k => (q[0][k] + q[1][k] + q[2][k] >= 0 ? k * 2 : k * 2 + 1), vx = side(0), vy = side(1), vz = side(2);
      for (let j = 0; j < 3; j++) {
        const i = t * 3 + j;
        flat(VIEWS[vx], ...sz[vx], i, pX, i * 2); flat(VIEWS[vy], ...sz[vy], i, pY, i * 2); flat(VIEWS[vz], ...sz[vz], i, pZ, i * 2);
        // sharpness 4: wide enough to hide the seams, narrow enough not to ghost
        const a = s0 * q[j][0] ** 4 + 1e-9 * s0, b = s1 * q[j][1] ** 4 + 1e-9 * s1, d = s2 * q[j][2] ** 4 + 1e-9 * s2, sum = a + b + d || 1;
        w[i * 3] = a / sum; w[i * 3 + 1] = b / sum; w[i * 3 + 2] = d / sum;
      }
    }
    return { mode, uv: pZ, tri: { pX, pY, pZ, w } };
  }

  if (mode === 'planar') {
    // auto: down the thinnest axis
    const vi = { x: 0, y: 2, z: 4 }[opts.axis] ?? (S.z <= S.x && S.z <= S.y ? 4 : (S.x <= S.y ? 0 : 2));
    const [Pw, Ph] = paintSize(opts.fit, ...face(VIEWS[vi]), A);
    for (let i = 0; i < n; i++) flat(VIEWS[vi], Pw, Ph, i, uv, i * 2);
  } else if (mode === 'cylinder') {
    // The seam goes at the back; the painting's centre faces front. TRUE wraps a whole
    // number of times, then sizes the height from that, so a square stays a square.
    const circ = Math.PI * (S.x + S.z) / 2, stretch = opts.fit === 'stretch';
    const wraps = stretch ? 1 : Math.max(1, Math.floor(circ / (S.y * A) + 0.2));
    const Ph = stretch ? S.y : circ / wraps / A;
    for (let i = 0; i < n; i++) {
      const k = index[i] * 3;
      uv[i * 2] = 0.5 + wraps * Math.atan2(P[k] - c.x, P[k + 2] - c.z) / TAU;
      uv[i * 2 + 1] = 0.5 - (P[k + 1] - c.y) / Ph;
    }
    // a vertex on the axis has no angle of its own
    const eps = frame.L * 1e-5;
    borrow(uv, tris, i => Math.hypot(P[index[i] * 3] - c.x, P[index[i] * 3 + 2] - c.z) < eps, wraps);
  } else if (mode === 'sphere') {
    const lat = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = index[i] * 3, x = P[k] - c.x, y = P[k + 1] - c.y, z = P[k + 2] - c.z;
      lat[i] = THREE.MathUtils.clamp(y / (Math.hypot(x, y, z) || 1), -1, 1);
      uv[i * 2] = 0.5 + Math.atan2(x, z) / TAU;
      uv[i * 2 + 1] = 0.5 - Math.asin(lat[i]) / Math.PI;
    }
    borrow(uv, tris, i => Math.abs(lat[i]) > 0.99999, 1);
  } else if (mode === 'view') {
    // a projector at the camera: whatever you were looking at gets the painting, whole
    // and the right way up, fitted inside the frame
    const va = opts.view.aspect, e = opts.view.matrix.elements;
    const Pw = A > va ? 2 * va : 2 * A, Ph = Pw / A;
    for (let i = 0; i < n; i++) {
      const k = index[i] * 3, x = P[k], y = P[k + 1], z = P[k + 2];
      // a corner behind the camera has no place in the picture: hold it at arm's length
      const w = Math.max(frame.L * 0.01, e[3] * x + e[7] * y + e[11] * z + e[15]);
      uv[i * 2] = 0.5 + ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w) * va / Pw;
      uv[i * 2 + 1] = 0.5 - ((e[1] * x + e[5] * y + e[9] * z + e[13]) / w) / Ph;
    }
  } else throw new Error('unknown projection ' + mode);
  return { mode, uv };
}

// Close the seam triangle by triangle. A corner with no longitude (on a pole, or on the
// cylinder's axis) borrows the middle of its neighbours'.
function borrow(uv, tris, lost, period) {
  for (let t = 0; t < tris; t++) {
    const i = t * 3, L = [lost(i), lost(i + 1), lost(i + 2)], have = [0, 1, 2].filter(j => !L[j]);
    if (have.length && have.length < 3) {
      const a = uv[(i + have[0]) * 2];
      let m = a;
      if (have.length === 2) { let b = uv[(i + have[1]) * 2]; b -= period * Math.round((b - a) / period); m = (a + b) / 2; }
      for (let j = 0; j < 3; j++) if (L[j]) uv[(i + j) * 2] = m;
    }
    unwrapTri(uv, i, period);
  }
}
