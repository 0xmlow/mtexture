// tools/fixtures.mjs <dir> — small models that each break one assumption. Built on the
// spot so the repo carries no binaries.
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

globalThis.FileReader ??= class { // GLTFExporter assembles its buffers with the browser's
  readAsArrayBuffer(b) { b.arrayBuffer().then(r => { this.result = r; this.onloadend?.(); }); }
  readAsDataURL(b) { b.arrayBuffer().then(r => { this.result = `data:${b.type};base64,` + Buffer.from(r).toString('base64'); this.onloadend?.(); }); }
};
const grey = (o = {}) => new THREE.MeshStandardMaterial({ color: 0x8899aa, ...o });
const strip = (g, ...k) => { k.forEach(n => g.deleteAttribute(n)); return g; };

export const FIXTURES = {
  // left-handed transform: its winding points inward, so BOX used to paint it back to front
  mirrored() { const m = new THREE.Mesh(new THREE.TorusKnotGeometry(1, 0.35, 160, 24), grey()); m.scale.x = -1; return [m]; },
  nouv() { return [new THREE.Mesh(strip(new THREE.IcosahedronGeometry(1, 24), 'uv'), grey())]; },
  nonormals() { return [new THREE.Mesh(strip(new THREE.IcosahedronGeometry(1, 2), 'normal', 'uv'), grey())]; },
  vertexcolour() {
    const g = new THREE.SphereGeometry(1, 48, 32), n = g.attributes.position.count, c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c[i * 3] = 1; // pure red: unmissable if it leaks into the export
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return [new THREE.Mesh(g, grey({ vertexColors: true }))];
  },
  tiled() { const g = new THREE.BoxGeometry(2, 1, 1, 4, 4, 4), uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 4, uv.getY(i) * 4); return [new THREE.Mesh(g, grey())]; },
  // an unnamed bone a hundred times too small under a rig, bent by an unnamed-node clip
  rig() {
    const g = new THREE.CylinderGeometry(30, 30, 200, 24, 20), pos = g.attributes.position, n = pos.count, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { const t = pos.getY(i) / 200 + 0.5; si[i * 4 + 1] = 1; sw[i * 4] = 1 - t; sw[i * 4 + 1] = t; }
    g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    const a = new THREE.Bone(), b = new THREE.Bone(), rig = new THREE.Group(), m = new THREE.SkinnedMesh(g, grey());
    a.position.y = -100; b.position.y = 100; a.add(b); rig.add(a, m); rig.scale.setScalar(0.01); rig.updateMatrixWorld(true);
    m.bind(new THREE.Skeleton([a, b]));
    const q = r => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, r)).toArray();
    return [rig, [new THREE.AnimationClip('bend', 1, [new THREE.QuaternionKeyframeTrack(b.uuid + '.quaternion', [0, 0.5, 1], [...q(0.9), ...q(1.2), ...q(0.9)])])]];
  },
  // dense AND hard-edged: smoothing its corners used to flatten a strip along every edge
  crate() { return [new THREE.Mesh(strip(new THREE.BoxGeometry(1, 1, 1, 16, 16, 16), 'uv'), grey())]; },
  // ten posts, one mesh: the painting has to run along the row
  copies() {
    const m = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.2, 0.3, 2, 24, 4), grey(), 10), M = new THREE.Matrix4();
    for (let i = 0; i < 10; i++) m.setMatrixAt(i, M.makeTranslation(i - 4.5, 0, 0).scale(new THREE.Vector3(i % 3 ? 1 : -1, 1, 1)));
    return [m];
  },
  // a round hole cut by vertex alpha alone, with no texture to carry it
  vertexalpha() {
    const g = new THREE.PlaneGeometry(2, 2, 40, 40), n = g.attributes.position.count, c = new Float32Array(n * 4).fill(1);
    for (let i = 0; i < n; i++) if (Math.hypot(g.attributes.position.getX(i), g.attributes.position.getY(i)) < 0.5) c[i * 4 + 3] = 0;
    g.setAttribute('color', new THREE.BufferAttribute(c, 4));
    return [new THREE.Mesh(g, grey({ vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide }))];
  },
  // two parts stored lying down (Z up) with paper-thin double-sided geometry
  zup() {
    const r = new THREE.Group(); r.rotation.x = -Math.PI / 2;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.7, 2, 40, 8).rotateX(Math.PI / 2), grey());
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 6, 6).rotateX(Math.PI / 2).translate(0.9, 0, 0.6), grey({ side: THREE.DoubleSide }));
    r.add(body, flag); return [r];
  },
};

export async function build(dir, names = Object.keys(FIXTURES)) {
  fs.mkdirSync(dir, { recursive: true });
  const out = [];
  for (const n of names) {
    const [root, animations = []] = FIXTURES[n](), scene = new THREE.Scene();
    scene.add(root); scene.updateMatrixWorld(true);
    const file = path.join(dir, n + '.glb');
    fs.writeFileSync(file, Buffer.from(await new GLTFExporter().parseAsync(scene, { binary: true, animations })));
    out.push(file);
  }
  return out;
}
if (process.argv[1] === new URL(import.meta.url).pathname) console.log((await build(process.argv[2] || 'fixtures')).join('\n'));
