// glb.js — write the wrapped model out as one .glb.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import * as TextureUtils from 'three/addons/utils/WebGLTextureUtils.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

export const VERSION = '3.1.0';

// root: the wrapped model in its REST pose, never the one the preview is animating (its
// bones are mid-stride, and that stride would become the file's default pose).
// opts: { animations, normalize, maxTextureSize, meta }
// normalize: longest side 1 m, sitting on y = 0, centred. Outputs otherwise keep the
// source's own size and units, which is right for a kit and wrong for a gallery plinth
// that seats things by their bounding box.
export async function exportGLB(root, opts = {}) {
  const copy = SkeletonUtils.clone(root); // same geometry and textures; the preview is never touched
  copy.visible = true;                    // it may be hidden behind the original right now
  const extras = [];
  copy.traverse(o => { if (o.userData.mtFlash) extras.push(o); delete o.userData.mtIndex; delete o.userData.mtCord; });
  extras.forEach(o => o.removeFromParent());
  const holder = new THREE.Group();
  holder.name = 'MTexture';
  holder.userData.mtexture = { version: VERSION, ...(opts.meta || {}) };
  holder.add(copy);
  holder.updateMatrixWorld(true);
  if (opts.normalize) {
    const box = new THREE.Box3().setFromObject(copy, true);
    if (!box.isEmpty()) {
      const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
      const k = 1 / Math.max(size.x, size.y, size.z, 1e-9);
      holder.scale.setScalar(k);
      holder.position.set(-c.x * k, -box.min.y * k, -c.z * k);
    }
  }
  const run = animations => new GLTFExporter().setTextureUtils(TextureUtils)
    .parseAsync(holder, { binary: true, maxTextureSize: opts.maxTextureSize || Infinity, animations });
  const clips = opts.animations || [];
  try { return { bytes: await run(clips), lostClips: false }; }
  catch (err) {
    // some FBX clips do not survive re-export; keep the model, drop the clips, say so
    if (!clips.length) throw err;
    return { bytes: await run([]), lostClips: true };
  }
}

// {model}__wrapped-in__{art}[__treatment].MTexture.glb, as it always was
export function outputStem(modelName, artName, treatment) {
  const clean = x => x.trim().replace(/\.[^.]+$/, '').replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_').slice(0, 90) || 'untitled';
  const suffix = treatment && treatment !== 'skin' ? `__${treatment}` : '';
  return `${clean(modelName)}__wrapped-in__${clean(artName)}${suffix}`;
}
