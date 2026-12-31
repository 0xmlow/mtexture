// load.js — files in, a prepared model or an art record out.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as P from './platform.js';
import { renderer } from './stage.js';
import { canvasTexture } from './engine/wrap.js';
import { prepareModel } from './engine/prepare.js';

const LIBS = window.MT_THREE_BASE + 'examples/jsm/libs/';
const draco = new DRACOLoader().setDecoderPath(LIBS + 'draco/gltf/');
const ktx2 = new KTX2Loader().setTranscoderPath(LIBS + 'basis/').detectSupport(renderer);
const fileName = url => decodeURIComponent(url.split(/[\\/]/).pop().split('?')[0]);

// companions: files dropped beside the model (a .gltf's .bin and textures, an FBX's maps)
export async function loadModel(item, companions = new Map()) {
  const urls = [], missing = new Set(), manager = new THREE.LoadingManager();
  manager.addHandler(/\.tga$/i, new TGALoader(manager));
  manager.setURLModifier(url => {
    if (/^(data|blob):/.test(url)) return url;
    const it = companions.get(fileName(url).toLowerCase());
    if (!it?.file) return url;
    urls.push(URL.createObjectURL(it.file));
    return urls[urls.length - 1];
  });
  manager.onError = url => { if (!/^(data|blob):/.test(url)) missing.add(fileName(url)); };
  let idle = true, wake = null;
  manager.onStart = () => { idle = false; };
  manager.onLoad = () => { idle = true; wake?.(); };

  try {
    const ext = P.extOf(item.name), buf = await P.readBytes(item), base = P.baseUrlFor(item);
    if (!buf.byteLength) throw new Error(`${item.name} is empty.`);
    let root, animations;
    if (ext === '.fbx') {
      root = new FBXLoader(manager).parse(buf, base);
      animations = root.animations || [];
      // its textures arrive after parse() returns; a bake that ran first would mix with black
      if (!idle) await Promise.race([new Promise(ok => { wake = ok; }), new Promise(ok => setTimeout(ok, 15000))]);
    } else {
      const loader = new GLTFLoader(manager).setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
      const gltf = await loader.parseAsync(ext === '.gltf' ? new TextDecoder().decode(buf) : buf, base);
      root = gltf.scene; animations = gltf.animations || [];
    }
    const info = prepareModel(root, animations, { flipV: ext === '.fbx' });
    if (ext === '.fbx') foldAlpha(root);
    return { item, root, animations, info, missing: [...missing] };
  } catch (err) {
    const bin = [...missing].find(n => /\.bin$/i.test(n));
    if (bin) throw new Error(`${item.name} needs ${bin}. Drop both together.`);
    if (/Unexpected token|JSON|magic|Unsupported asset|Invalid typed array|offset|Unknown format|version number/i.test(err.message)) throw new Error(`${item.name} is damaged or is not really a ${P.extOf(item.name)} file.`);
    throw err;
  } finally { urls.forEach(u => URL.revokeObjectURL(u)); }
}

// FBX foliage keeps its cut-out in a picture of its own. glTF reads it from the base colour's
// alpha and nowhere else, so the two become one here.
function foldAlpha(root) {
  const done = new Set(), pixels = (img, w, h) => {
    const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), g = c.getContext('2d', { willReadFrequently: true });
    if (img?.data) { // a TGA arrives as raw numbers
      const raw = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
      raw.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
      g.drawImage(raw, 0, 0, w, h);
    } else if (img) g.drawImage(img, 0, 0, w, h); else { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }
    return [c, g, g.getImageData(0, 0, w, h)];
  };
  root.traverse(o => {
    const m = o.material, a = m?.alphaMap;
    if (!o.isMesh || !a || done.has(m)) return;
    done.add(m);
    const { width: w, height: h } = (m.map || a).image, [c, g, px] = pixels(m.map?.image, w, h), cut = pixels(a.image, w, h)[2].data;
    let soft = 0;
    for (let i = 0; i < cut.length; i += 4) { px.data[i + 3] = cut[i + 1]; if (cut[i + 1] > 32 && cut[i + 1] < 224) soft++; }
    g.putImageData(px, 0, 0);
    const t = canvasTexture(c, { mime: 'image/png' }), from = m.map || a;
    for (const k of ['wrapS', 'wrapT', 'rotation', 'channel']) t[k] = from[k];
    for (const k of ['repeat', 'offset', 'center']) t[k].copy(from[k]);
    if (m.map) release(m.map);
    release(a);
    m.map = t; m.alphaMap = null;
    if (soft < cut.length / 4 * 0.2) { m.transparent = false; m.opacity = 1; m.alphaTest = 0.5; m.side = THREE.DoubleSide; } else m.transparent = true;
    m.needsUpdate = true;
  });
}

// three's shadow pass keeps pointing at the last texture it saw. Closing that picture would
// have it upload one of no size, so a released picture is swapped for, or cut to, one pixel.
const pixel = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
function release(t) {
  t.dispose();
  if (t.image?.close) { t.image.close(); t.image = pixel; }
}

export function disposeModel(m) {
  const seen = new Set();
  const once = (x, fn) => { if (x && !seen.has(x)) { seen.add(x); fn(x); } };
  m.root.traverse(o => {
    if (!o.isMesh) return;
    once(o.geometry, g => g.dispose());
    once(o.material, mat => {
      for (const v of Object.values(mat)) if (v?.isTexture) once(v, release);
      mat.dispose();
    });
    if (o.isSkinnedMesh) once(o.skeleton, s => s.dispose());
  });
}

let nextId = 0;
export async function loadArt(item) {
  const img = await P.decodeImage(item), w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error(`${item.name} has no picture in it.`);
  const k = Math.min(1, 4096 / Math.max(w, h));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
  const g = canvas.getContext('2d');
  g.imageSmoothingQuality = 'high';
  // a transparent PNG is laid on white paper; dropped straight into a JPEG it turns black
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close?.();
  const small = Object.assign(document.createElement('canvas'), { width: 192, height: 144 }), t = small.getContext('2d');
  const s = Math.max(192 / canvas.width, 144 / canvas.height);
  t.imageSmoothingQuality = 'high';
  t.drawImage(canvas, 96 - canvas.width * s / 2, 72 - canvas.height * s / 2, canvas.width * s, canvas.height * s);
  return {
    id: nextId++, item, name: item.name, canvas, aspect: canvas.width / canvas.height, thumb: small.toDataURL('image/jpeg', 0.85),
    tex: canvasTexture(canvas, { anisotropy: renderer.capabilities.getMaxAnisotropy() }),
  };
}
export function disposeArt(a) {
  for (const t of [a.tex, a.dissolveTex, a.impastoTex]) if (t) { t.dispose(); t.image.width = t.image.height = 1; }
}
