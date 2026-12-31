// selfcheck.js — loaded by --test only. Opens the file that was just written and
// photographs it beside the preview. A vertex colour that tints the export, a normal map
// that flips, a texture that went missing: all of them parse perfectly and look wrong.
import * as THREE from 'three';
import * as Stage from './stage.js';
import { loadModel, disposeModel } from './load.js';
import { modelFrame } from './engine/project.js';
import { worldPositions } from './engine/mesh.js';

export async function selfcheck(rest, bytes, moved) {
  const back = await loadModel({ name: 'written.glb', file: new Blob([bytes]) });
  const aniso = Stage.renderer.capabilities.getMaxAnisotropy();
  back.root.traverse(o => { for (const v of Object.values(o.material || {})) if (v?.isTexture) v.anisotropy = aniso; });
  const N = 256, target = new THREE.WebGLRenderTarget(N, N, { colorSpace: THREE.SRGBColorSpace }), hidden = [];
  const cam = { p: Stage.camera.position.clone(), a: Stage.camera.aspect, n: Stage.camera.near, f: Stage.camera.far };
  Stage.scene.children.forEach(o => { if (o.visible && !o.isLight) { hidden.push(o); o.visible = false; } });
  let frame = null;
  const shots = [rest, back.root].map(root => {
    const home = root.parent, was = root.visible, px = new Uint8Array(N * N * 4);
    root.visible = true;
    Stage.scene.add(root);
    root.updateMatrixWorld(true);
    // one camera for both, or a file that came out the wrong size would look perfect;
    // only a normalized file is meant to have moved
    if (!frame || moved) {
      const P = [];
      root.traverse(o => { if (o.isMesh && !o.userData.mtFlash) P.push(worldPositions(o, o.geometry)); });
      frame = modelFrame(P);
    }
    Stage.frameModel(frame);
    Stage.scene.children.forEach(o => { if (!o.isLight) o.visible = o === root; });
    Stage.camera.aspect = 1; Stage.camera.updateProjectionMatrix();
    Stage.renderer.setRenderTarget(target);
    Stage.renderer.setClearColor(0, 0);
    Stage.renderer.render(Stage.scene, Stage.camera);
    Stage.renderer.readRenderTargetPixels(target, 0, 0, N, N, px);
    Stage.renderer.setRenderTarget(null);
    root.visible = was;
    if (home) home.add(root); else root.removeFromParent();
    return px;
  });
  hidden.forEach(o => { o.visible = true; });
  Object.assign(Stage.camera, { aspect: cam.a, near: cam.n, far: cam.f });
  Stage.camera.position.copy(cam.p); Stage.camera.updateProjectionMatrix(); Stage.controls.update(); Stage.invalidate();
  target.dispose(); disposeModel(back);

  let covered = 0, diff = 0, light = 0, edge = 0;
  const [a, b] = shots;
  for (let i = 0; i < a.length; i += 4) {
    if (!a[i + 3] && !b[i + 3]) continue;
    if (!a[i + 3] !== !b[i + 3]) { edge++; continue; }
    covered++;
    for (let j = 0; j < 3; j++) { diff += Math.abs(a[i + j] - b[i + j]); light += a[i + j]; }
  }
  const r = { diff: diff / (covered * 3 || 1), light: light / (covered * 3 || 1), edge: edge / (covered || 1), covered };
  if (!covered) throw new Error('self-check: nothing was drawn');
  if (r.light < 8) throw new Error(`self-check: the wrap is black (${r.light.toFixed(1)})`);
  if (r.diff > 7 || r.edge > 0.05) throw new Error(`self-check: the file does not look like the preview (colour off by ${r.diff.toFixed(1)}, outline by ${(r.edge * 100).toFixed(1)}%)`);
  return `diff=${r.diff.toFixed(2)}|light=${r.light.toFixed(0)}|edge=${(r.edge * 100).toFixed(2)}%`;
}
