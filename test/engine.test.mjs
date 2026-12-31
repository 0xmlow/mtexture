// npm test — the parts of the engine that need no GPU.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { modelFrame, project, placement, placed, regions } from '../docs/engine/project.js';
import { makeAtlas, uvProblem } from '../docs/engine/atlas.js';
import { fromCorners, indexed, worldPositions, worldNormals, positionGroups, adjacency, restMatrix } from '../docs/engine/mesh.js';
import { prepareModel } from '../docs/engine/prepare.js';
import { drape, dissolveGeometry, cords, subdivide } from '../docs/engine/wraplab.js';
import { suggestMode } from '../docs/engine/suggest.js';
import { outputStem } from '../docs/engine/glb.js';
import { FIXTURES } from '../tools/fixtures.mjs';

const near = (a, b, e = 1e-4) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`);
const model = (g, m = new THREE.MeshStandardMaterial()) => { const r = new THREE.Group(); r.add(new THREE.Mesh(g, m)); return prepareModel(r).root; };
const partOf = mesh => {
  const geo = mesh.geometry, index = geo.index.array, P = worldPositions(mesh, geo);
  let r; return { geo, index, P, uv: geo.attributes.uv?.array || null, region: () => (r ||= regions(index, P, worldNormals(mesh, geo), restMatrix(mesh).determinant() < 0)) };
};
const only = root => { let m; root.traverse(o => { if (o.isMesh) m ||= o; }); return m; };
const triArea = (uv, t) => ((uv[t * 6 + 2] - uv[t * 6]) * (uv[t * 6 + 5] - uv[t * 6 + 1]) - (uv[t * 6 + 4] - uv[t * 6]) * (uv[t * 6 + 3] - uv[t * 6 + 1])) / 2;

test('BOX reads the right way round on all six sides, mirrored parts included', () => {
  for (const flip of [1, -1]) {
    const root = model(new THREE.BoxGeometry(1, 1, 1)), m = only(root);
    m.scale.x = flip; root.updateMatrixWorld(true);
    const p = partOf(m), { uv } = project(p, modelFrame([p.P]), { mode: 'box', aspect: 1.5 });
    // v runs down, so a triangle that is counter-clockwise from outside is clockwise in UV
    for (let t = 0; t < p.index.length / 3; t++) assert.ok(triArea(uv, t) * flip < -1e-4, `side ${t} flip ${flip}`);
    assert.equal(new Set(p.region().code).size, 6);
  }
});

test('TRUE proportions: a square of surface gets a square of painting', () => {
  const A = 1.5;
  const cases = { box: [new THREE.BoxGeometry(2, 1, 3), 1], planar: [new THREE.PlaneGeometry(2, 1), 1] };
  for (const [mode, [g]] of Object.entries(cases)) {
    const p = partOf(only(model(g))), { uv } = project(p, modelFrame([p.P]), { mode, aspect: A, axis: 'auto', fit: 'true' });
    for (let c = 0; c + 1 < p.index.length; c++) {
      if (c % 3 === 2) continue;
      const a = p.index[c] * 3, b = p.index[c + 1] * 3, d3 = Math.hypot(p.P[a] - p.P[b], p.P[a + 1] - p.P[b + 1], p.P[a + 2] - p.P[b + 2]);
      const d2 = Math.hypot((uv[c * 2] - uv[c * 2 + 2]) * A, uv[c * 2 + 1] - uv[c * 2 + 3]);
      near(d2 / d3, Math.hypot((uv[0] - uv[2]) * A, uv[1] - uv[3]) / Math.hypot(...[0, 1, 2].map(k => p.P[p.index[0] * 3 + k] - p.P[p.index[1] * 3 + k])));
    }
  }
  // cylinder: painting width in units over painting height in units is its aspect
  const p = partOf(only(model(new THREE.CylinderGeometry(1, 1, 3, 64, 1, true)))), f = modelFrame([p.P]);
  for (const a of [0.5, 1, 1.5, 3]) {
    const { uv } = project(p, f, { mode: 'cylinder', aspect: a, fit: 'true' });
    let lo = 9, hi = -9, ul = 9, uh = -9;
    for (let i = 0; i < uv.length; i += 2) { lo = Math.min(lo, uv[i + 1]); hi = Math.max(hi, uv[i + 1]); ul = Math.min(ul, uv[i]); uh = Math.max(uh, uv[i]); }
    const wraps = Math.round(uh - ul);
    near((Math.PI * 2 / wraps) / (3 / (hi - lo)), a, 0.02);
  }
});

test('CYLINDER and SPHERE close their seams without smearing', () => {
  for (const [mode, g] of [['cylinder', new THREE.CylinderGeometry(1, 1, 2, 48, 4)], ['sphere', new THREE.SphereGeometry(1, 48, 24)]]) {
    const p = partOf(only(model(g))), { uv } = project(p, modelFrame([p.P]), { mode, aspect: 2, fit: 'stretch' });
    for (let t = 0; t < uv.length / 6; t++) {
      const u = [uv[t * 6], uv[t * 6 + 2], uv[t * 6 + 4]];
      assert.ok(Math.max(...u) - Math.min(...u) < 0.51, `${mode} triangle ${t}`);
    }
  }
});

test('placement: tiles hold the centre, a turn keeps proportions, a shift moves by its own amount', () => {
  const at = (p, u, v, A = 2) => placed(new Float32Array([u, v]), placement(p, A));
  assert.deepEqual([...at({ tiles: 3 }, 0.5, 0.5)], [0.5, 0.5]);
  const q = at({ rotate: Math.PI / 2 }, 0.75, 0.5); near(q[0], 0.5); near(q[1], 1);
  const s = at({ offsetU: 0.25, offsetV: -0.1 }, 0.5, 0.5); near(s[0], 0.75); near(s[1], 0.4);
});

test('atlas: inside the sheet, one density, nothing overlaps', () => {
  for (const g of [new THREE.TorusKnotGeometry(1, 0.3, 200, 24), new THREE.IcosahedronGeometry(1, 12), new THREE.BoxGeometry(3, 1, 0.2)]) {
    const p = partOf(only(model(g))), { uv, charts } = makeAtlas(p);
    assert.ok(charts >= 6, `${charts} charts`);
    for (const x of uv) assert.ok(x >= 0 && x <= 1);
    // rasterise coarsely: no cell centre may sit inside triangles from two charts
    const N = 256, hits = new Uint8Array(N * N);
    let twice = 0, covered = 0;
    for (let t = 0; t < uv.length / 6; t++) {
      const [ax, ay, bx, by, cx, cy] = uv.slice(t * 6, t * 6 + 6).map(v => v * N), d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(d) < 1e-9) continue;
      for (let y = Math.floor(Math.min(ay, by, cy)); y <= Math.max(ay, by, cy); y++) for (let x = Math.floor(Math.min(ax, bx, cx)); x <= Math.max(ax, bx, cx); x++) {
        const px = x + 0.5, py = y + 0.5, w1 = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / d, w2 = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / d;
        if (w1 > 1e-6 && w2 > 1e-6 && w1 + w2 < 1 - 1e-6) { if (hits[y * N + x]++) twice++; else covered++; }
      }
    }
    assert.ok(twice / covered < 0.02, `${(twice / covered * 100).toFixed(1)}% stacked`);
    assert.ok(covered / (N * N) > 0.25, `only ${(covered / N / N * 100).toFixed(0)}% of the sheet used`);
  }
});

test('uvProblem spots missing, collapsed and tiled layouts', () => {
  const p = partOf(only(model(new THREE.BoxGeometry())));
  assert.equal(uvProblem(p), null);
  assert.equal(uvProblem({ ...p, uv: null }), 'nouv');
  assert.equal(uvProblem({ ...p, uv: new Float32Array(p.uv.length) }), 'nouv');
  assert.equal(uvProblem({ ...p, uv: p.uv.map(x => x * 4) }), 'tiled');
});

test('fromCorners keeps shared corners shared and carries the old UVs along', () => {
  const g = only(model(new THREE.PlaneGeometry(1, 1, 10, 10))).geometry, c = new Float32Array(g.index.count * 2);
  for (let i = 0; i < g.index.count; i++) { c[i * 2] = g.attributes.uv.getX(g.index.getX(i)) * 2; c[i * 2 + 1] = g.attributes.uv.getY(g.index.getX(i)); }
  const r = fromCorners(g, c, { carry: { uv1: 'uv' } });
  assert.equal(r.attributes.position.count, 121);
  assert.equal(r.attributes.uv1.count, 121);
  near(r.attributes.uv.getX(5), r.attributes.uv1.getX(5) * 2);
});

test('groups and open edges', () => {
  const g = new THREE.BoxGeometry(1, 1, 1), { gid, G } = positionGroups(g.attributes.position, 1e-5);
  assert.equal(G, 8);
  assert.equal([...adjacency(g.index.array, gid, G).open].reduce((a, b) => a + b), 0, 'a closed box has no open edge');
  const s = new THREE.PlaneGeometry(1, 1, 2, 2), q = positionGroups(s.attributes.position, 1e-5);
  assert.equal([...adjacency(s.index.array, q.gid, q.G).open].reduce((a, b) => a + b), 8, 'the rim of a 3x3 sheet');
  assert.equal(indexed(new THREE.BoxGeometry().toNonIndexed()).attributes.position.count, 24);
});

test('a skinned model is measured where its skeleton puts it', () => {
  const [rig, clips] = FIXTURES.rig(), { root } = prepareModel(rig, clips), m = only(root), f = modelFrame([worldPositions(m, m.geometry)]);
  near(f.size.y, 2, 0.01); near(restMatrix(m).getMaxScaleOnAxis(), 0.01, 1e-6);
  assert.ok(root.getObjectByName(clips[0].tracks[0].name.split('.')[0]), 'the clip can find its unnamed bone after cloning');
});

test('prepareModel repairs what loaders hand over', () => {
  assert.throws(() => prepareModel(new THREE.Group()), /no surface/);
  const bad = new THREE.BoxGeometry(); bad.attributes.position.array[4] = NaN;
  assert.ok(only(model(bad)).geometry.attributes.position.array.every(Number.isFinite));
  const q = new THREE.BufferGeometry(); // quantised positions, no normals, no index
  q.setAttribute('position', new THREE.BufferAttribute(new Int16Array([0, 0, 0, 32767, 0, 0, 0, 32767, 0]), 3, true));
  const g = only(model(q)).geometry;
  assert.ok(g.attributes.position.array instanceof Float32Array); near(g.attributes.position.getX(1), 1);
  near(g.attributes.normal.getZ(0), 1);
  // two materials on one mesh become two parts, and none of the surface is lost
  const root = new THREE.Group(); root.add(new THREE.Mesh(new THREE.BoxGeometry(), Array.from({ length: 6 }, (_, i) => new THREE.MeshPhongMaterial({ name: 'm' + (i % 2) }))));
  const r = prepareModel(root); assert.equal(r.parts, 6); assert.equal(r.tris, 12);
  root.traverse(o => { if (o.isMesh) assert.ok(o.material.isMeshStandardMaterial); });
});

test('FBX textures and UVs turn over together, once per shared texture', () => {
  const t = new THREE.Texture({ width: 4, height: 4 }); t.repeat.y = 2; t.offset.y = 0.25;
  const g = new THREE.PlaneGeometry(), before = g.attributes.uv.getY(0) * 2 + 0.25, r = new THREE.Group();
  r.add(new THREE.Mesh(g, new THREE.MeshPhongMaterial({ map: t })), new THREE.Mesh(g, new THREE.MeshPhongMaterial({ map: t, name: 'other' })));
  const { root } = prepareModel(r, [], { flipV: true }), m = root.children[0], map = m.material.map;
  assert.equal(map.flipY, false);
  near(m.geometry.attributes.uv.getY(0) * map.repeat.y + map.offset.y, 1 - before);
});

test('DRAPE keeps a thin part from collapsing and stays closed', () => {
  const g = only(model(new THREE.CylinderGeometry(0.05, 0.05, 2, 12))).geometry.clone(), d = drape(g, 1);
  d.computeBoundingBox(); const s = d.boundingBox.getSize(new THREE.Vector3());
  assert.ok(s.y > 1.7 && s.x > 0.08, `${s.x} x ${s.y}`);
  const p = positionGroups(d.attributes.position, 1e-5);
  assert.ok(adjacency(d.index.array, p.gid, p.G).open.every(x => !x), 'torn open');
  assert.ok(d.attributes.normal.array.every(Number.isFinite));
});

test('DISSOLVE melts down in the world, however a part is stored', () => {
  const mk = lying => {
    const r = new THREE.Group(), m = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 2, 24, 8), new THREE.MeshStandardMaterial());
    if (lying) { m.geometry.rotateX(Math.PI / 2); m.rotation.x = -Math.PI / 2; }
    r.add(m); prepareModel(r); return m;
  };
  const tops = [false, true].map(l => {
    const m = mk(l), f = modelFrame([worldPositions(m, m.geometry)]), g = dissolveGeometry(m.geometry.clone(), 1, m.matrixWorld, f);
    return modelFrame([worldPositions(m, g)]).box;
  });
  near(tops[0].max.y, tops[1].max.y, 0.01); assert.ok(tops[0].max.y < 0.95); near(tops[0].min.y, -1, 0.01);
});

test('cords are taut: convex, level, outside the bundle', () => {
  const m = only(model(new THREE.TorusKnotGeometry(1, 0.3, 200, 24))), P = worldPositions(m, m.geometry), rings = cords(P);
  assert.equal(rings.length, 3);
  for (const r of rings) { r.computeBoundingBox(); assert.ok(r.boundingBox.max.y - r.boundingBox.min.y < 0.06); assert.ok(r.attributes.position.array.every(Number.isFinite)); }
});

test('subdivide stops at its budget', () => {
  const g = subdivide(only(model(new THREE.BoxGeometry(1, 1, 1))).geometry, 0.001, 5000);
  assert.ok(g.index.count / 3 <= 5000 && g.index.count / 3 > 100);
});

test('the suggested projection', () => {
  assert.equal(suggestMode(model(new THREE.BoxGeometry())).mode, 'box');
  assert.equal(suggestMode(model(new THREE.IcosahedronGeometry(1, 8))).mode, 'triplanar');
  assert.equal(suggestMode(model(new THREE.BoxGeometry(2, 3, 0.02))).mode, 'planar');
});

test('output names', () => {
  assert.equal(outputStem('chair.v2.glb', 'a/b:c.jpg', 'drape'), 'chair.v2__wrapped-in__a_b_c__drape');
  assert.equal(outputStem('.glb', 'x.png', 'skin'), 'untitled__wrapped-in__x');
});

test('a skinned mesh with no index (every rigged FBX) opens', () => {
  const g = new THREE.BoxGeometry(1, 1, 1).toNonIndexed(), n = g.attributes.position.count;
  g.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(n * 4), 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(n * 4).map((v, i) => (i % 4 ? 0 : 1)), 4));
  const m = new THREE.SkinnedMesh(g, new THREE.MeshStandardMaterial()), r = new THREE.Group(), b = new THREE.Bone();
  r.add(m, b); r.updateMatrixWorld(true); m.bind(new THREE.Skeleton([b]));
  prepareModel(r);
  assert.equal(m.geometry.attributes.position.count, 24);
  assert.ok(m.geometry.attributes.skinIndex.array instanceof Uint16Array);
});

test('a texture that never arrived is dropped', () => {
  const m = new THREE.MeshPhongMaterial({ map: new THREE.Texture(), normalMap: new THREE.Texture() }), made = only(model(new THREE.BoxGeometry(), m)).material;
  assert.equal(made.map, null); assert.equal(made.normalMap, null);
});
