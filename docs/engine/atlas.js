// atlas.js — a fresh UV layout for parts that have none worth using.
//
// A third of the scans and CAD models people bring have no UVs at all, and others tile
// or stack them. None of those can hold a baked painting, so TRI used to give up and
// fall back to BOX on exactly the models it was made for.
//
// The surface is already divided into box regions; every connected region becomes one
// chart, laid flat along its own axis and packed onto shelves.
import { VIEWS } from './project.js';

const PAD = 3 / 1024; // chart margin as a fraction of the sheet

// part: { index, P, region() }. Returns UVs, two per triangle corner, inside 0..1.
export function makeAtlas(part) {
  const { index, P } = part, tris = Math.floor(index.length / 3);
  const { code, gid, G } = part.region();

  // connected triangles on the same side of the box: union-find over (group, side)
  const root = new Int32Array(G * 6).map((_, i) => i);
  const find = a => { while (root[a] !== a) { root[a] = root[root[a]]; a = root[a]; } return a; };
  for (let t = 0; t < tris; t++) {
    const k = code[t], a = find(gid[index[t * 3]] * 6 + k);
    root[find(gid[index[t * 3 + 1]] * 6 + k)] = a;
    root[find(gid[index[t * 3 + 2]] * 6 + k)] = find(a);
  }
  const ids = new Map(), chart = new Uint32Array(tris), boxes = [];
  const flat = new Float32Array(tris * 6);
  for (let t = 0; t < tris; t++) {
    const r = find(gid[index[t * 3]] * 6 + code[t]);
    let c = ids.get(r);
    if (c === undefined) { c = boxes.length; ids.set(r, c); boxes.push([Infinity, Infinity, -Infinity, -Infinity]); }
    chart[t] = c;
    const v = VIEWS[code[t]], b = boxes[c];
    for (let j = 0; j < 3; j++) {
      const k = index[t * 3 + j] * 3, o = (t * 3 + j) * 2;
      const x = v.r[0] * P[k] + v.r[1] * P[k + 1] + v.r[2] * P[k + 2];
      const y = -(v.u[0] * P[k] + v.u[1] * P[k + 1] + v.u[2] * P[k + 2]);
      flat[o] = x; flat[o + 1] = y;
      if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
    }
  }

  // shelves, tallest chart first; the largest scale that still fits, by bisection
  // (charts lie on their long side: low shelves waste less)
  const turned = boxes.map(b => b[3] - b[1] > b[2] - b[0]);
  const w = boxes.map((b, i) => (turned[i] ? b[3] - b[1] : b[2] - b[0])), h = boxes.map((b, i) => (turned[i] ? b[2] - b[0] : b[3] - b[1]));
  const order = boxes.map((_, i) => i).sort((a, b) => h[b] - h[a]);
  const pos = new Float32Array(boxes.length * 2);
  let pad = Math.min(PAD, 0.25 / Math.sqrt(boxes.length));
  const fits = s => {
    let x = pad, y = pad, row = 0;
    for (const i of order) {
      const cw = w[i] * s + pad, ch = h[i] * s + pad;
      if (x + cw > 1) { x = pad; y += row; row = 0; }
      if (x + cw > 1 || y + ch > 1) return false;
      pos[i * 2] = x; pos[i * 2 + 1] = y;
      x += cw; row = Math.max(row, ch);
    }
    return true;
  };
  let big = 1e-12;
  for (let i = 0; i < boxes.length; i++) big = Math.max(big, w[i], h[i]);
  // thousands of long splinters: the margins alone can fill the sheet
  while (!fits(1e-6 / big)) pad /= 2;
  let lo = 0, hi = 1 / big;
  for (let k = 0; k < 24; k++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
  fits(lo);
  const uv = new Float32Array(tris * 6);
  for (let t = 0; t < tris; t++) {
    const c = chart[t], b = boxes[c];
    for (let o = t * 6; o < t * 6 + 6; o += 2) {
      const x = (flat[o] - b[0]) * lo, y = (flat[o + 1] - b[1]) * lo;
      uv[o] = pos[c * 2] + (turned[c] ? y : x);
      uv[o + 1] = pos[c * 2 + 1] + (turned[c] ? x : y);
    }
  }
  return { uv, charts: boxes.length };
}

// Can the model's own UVs hold a bake? 'nouv': missing or collapsed to a point.
// 'tiled': they run past the sheet, as a brick wall repeated four times does.
export function uvProblem(part) {
  const { uv, index } = part;
  if (!uv) return 'nouv';
  let lo = Infinity, hi = -Infinity, area = 0;
  for (let i = 0; i < uv.length; i++) { if (uv[i] < lo) lo = uv[i]; if (uv[i] > hi) hi = uv[i]; }
  if (!Number.isFinite(lo + hi)) return 'nouv';
  if (lo < -0.005 || hi > 1.005) return 'tiled';
  for (let i = 0; i + 2 < index.length; i += 3) {
    const a = index[i] * 2, b = index[i + 1] * 2, c = index[i + 2] * 2;
    area += Math.abs((uv[b] - uv[a]) * (uv[c + 1] - uv[a + 1]) - (uv[c] - uv[a]) * (uv[b + 1] - uv[a + 1])) / 2;
  }
  return area < 1e-5 ? 'nouv' : null;
}
