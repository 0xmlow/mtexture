// stage.js — the viewport: renderer, light, camera, and a loop that only draws when
// something changed, so an idle window costs nothing.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export const viewport = document.getElementById('viewport');
let gl;
try { gl = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
catch (err) { throw new Error('This browser has no WebGL 2, which the 3D view needs. Turn on hardware acceleration, or try another browser.'); }
export const renderer = gl;
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
// Khronos PBR Neutral: built for product shots, it keeps the painting's own colours
// where filmic curves would bend them
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.domElement.setAttribute('role', 'img');
renderer.domElement.setAttribute('aria-label', 'The wrapped model. Drag to turn it.');
viewport.prepend(renderer.domElement);

export const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
scene.environment = pmrem.fromScene(room, 0.04).texture;
scene.environmentIntensity = 0.9;
room.dispose(); pmrem.dispose();

export const camera = new THREE.PerspectiveCamera(36, 1, 0.01, 5000);
camera.position.set(2, 1.5, 3);
export const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.autoRotateSpeed = 1.2;

scene.add(new THREE.HemisphereLight(0xf0f4f8, 0x223344, 0.35));
const key = new THREE.DirectionalLight(0xffffff, 1.6);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.bias = -0.0004;
const rim = new THREE.DirectionalLight(0x9fc0ff, 0.7);
rim.position.set(-4, 2.5, -3);
scene.add(key, key.target, rim);

// a shadow catcher plus a soft contact shadow under the object
const floor = new THREE.Group();
const catcher = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.3 }));
catcher.receiveShadow = true;
const contact = (() => {
  const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
  const g = c.getContext('2d'), grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, 'rgba(0,0,0,0.5)'); grad.addColorStop(0.45, 'rgba(0,0,0,0.2)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 256, 256);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, toneMapped: false }));
  m.renderOrder = -1;
  return m;
})();
catcher.rotation.x = contact.rotation.x = -Math.PI / 2;
floor.add(catcher, contact);
floor.visible = false;
scene.add(floor);

// ---------- drawing ----------
let dirty = true, mixer = null, flash = null;
export const invalidate = () => { dirty = true; };
export const setMixer = m => { mixer = m; };
export const render = () => renderer.render(scene, camera);
controls.addEventListener('change', invalidate);
let last = 0;
renderer.setAnimationLoop(t => {
  const dt = Math.min(Math.max(0, t - last) / 1000, 0.1);
  last = t;
  if (mixer) { mixer.update(dt); dirty = true; }
  controls.update(dt);
  if (flash) {
    flash.material.opacity -= dt * 0.9; dirty = true;
    if (flash.material.opacity <= 0) { flash.removeFromParent(); flash.material.dispose(); flash = null; }
  }
  if (dirty) { dirty = false; render(); }
});
renderer.domElement.addEventListener('webglcontextrestored', invalidate);

function resize() {
  const w = viewport.clientWidth, h = Math.max(viewport.clientHeight, 1);
  if (!w) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  render(); // setSize clears the canvas; drawing at once avoids a blank frame
}
new ResizeObserver(resize).observe(viewport);
resize();

// ---------- framing ----------
export function frameModel({ box, center, size, L }) {
  floor.visible = true;
  floor.position.set(center.x, box.min.y - L * 0.0005, center.z);
  catcher.scale.setScalar(L * 6);
  contact.scale.set(Math.max(size.x * 1.35, L * 0.4), Math.max(size.z * 1.35, L * 0.4), 1);
  contact.position.y = L * 0.0002;
  const r = size.length() * 0.75, cam = key.shadow.camera;
  cam.left = cam.bottom = -r; cam.right = cam.top = r; cam.near = L * 0.05; cam.far = L * 8;
  cam.updateProjectionMatrix();
  key.shadow.normalBias = L * 0.006;
  key.position.copy(center).add(new THREE.Vector3(L * 1.2, L * 2.2, L * 1.6));
  key.target.position.copy(center);
  // far enough back that the bounding sphere fits the narrower side of the window
  const v = THREE.MathUtils.degToRad(camera.fov) / 2, h = Math.atan(Math.tan(v) * camera.aspect);
  const dist = size.length() / 2 / Math.sin(Math.min(v, h)) * 1.02;
  camera.near = dist / 200; camera.far = dist * 40;
  camera.position.copy(center).add(new THREE.Vector3(0.56, 0.36, 0.75).normalize().multiplyScalar(dist));
  controls.minDistance = dist * 0.06; controls.maxDistance = dist * 8;
  camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.update();
  invalidate();
}

// what VIEW projects through: the camera as it stands
export function aim() {
  camera.updateMatrixWorld();
  return { matrix: new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), aspect: camera.aspect };
}

// a pulse of cyan on the part that was just chosen
export function pulse(mesh) {
  if (flash) { flash.removeFromParent(); flash.material.dispose(); }
  flash = mesh.clone(false);
  flash.material = new THREE.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.6, depthTest: false, side: THREE.DoubleSide });
  flash.castShadow = flash.receiveShadow = false;
  flash.renderOrder = 10;
  flash.raycast = () => {}; flash.userData = { mtFlash: true };
  flash.matrix.identity(); flash.matrix.decompose(flash.position, flash.quaternion, flash.scale);
  mesh.add(flash);
}

export async function snapshot() {
  if (flash) { flash.removeFromParent(); flash.material.dispose(); flash = null; }
  const ratio = renderer.getPixelRatio(), c = renderer.domElement;
  renderer.setPixelRatio(Math.min(4, ratio * 2));
  render();
  const blob = new Promise(ok => c.toBlob(ok, 'image/png')); // captured now, encoded later
  renderer.setPixelRatio(ratio);
  render();
  const b = await blob;
  if (!b) throw new Error('the picture was too large for this graphics card');
  return b.arrayBuffer();
}
