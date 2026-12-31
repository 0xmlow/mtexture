// app.js — ~M.Texture~. State, controls and the command-line hooks. The wrap itself
// lives in engine/, shared by the browser and the desktop app.
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import * as P from './platform.js';
import * as Stage from './stage.js';
import { loadModel, disposeModel, loadArt, disposeArt } from './load.js';
import { wrapModel, WrapCache, NOTES } from './engine/wrap.js';
import { Baker } from './engine/bake.js';
import { suggestMode } from './engine/suggest.js';
import { exportGLB, outputStem, VERSION } from './engine/glb.js';

const $ = id => document.getElementById(id);
const MODEL_EXTS = new Set(['.glb', '.gltf', '.fbx']);
const ART_EXTS = new Set(['.jpg', '.jpeg', '.png', '.heic', '.heif', '.webp', '.avif', '.gif']);
const MAX_ARTS = 6, ORIGINAL = -1;

document.body.classList.add(P.desktop ? 'desk' : 'web');
if (P.desktop) $('emptySmall').textContent = 'Both at once is fine. The new file lands next to your model.';

// ---------- settings (everything the engine reads) ----------
const S = {
  mode: 'box', axis: 'auto', fit: 'true',
  tiles: 1, rotate: 0, offsetU: 0, offsetV: 0,
  treatment: 'skin', amount: 1,
  finish: 'auto', impasto: 0, keep: false,
  bake: false, blend: 'replace', mix: 1,
  size: 2048, normalize: false, autosave: true,
  view: null,
};
const state = {
  model: null,          // see load.js
  arts: [],             // see load.js
  art: null,            // id of the art every part wears unless told otherwise
  partArt: new Map(),   // part index -> art id, or ORIGINAL
  part: null,           // the selected part
  wrapped: null, rest: null, report: null, draft: false, cache: null,
  before: null, made: null, saves: {}, trouble: '', modeChosen: false, suggested: null,
};
const baker = new Baker(Stage.renderer);
const artOf = id => state.arts.find(a => a.id === id);

// ---------- status ----------
const statusEl = $('status'), statusText = $('statusText');
const errMsg = err => (err && err.message ? err.message : String(err));
function setStatus(msg, kind = '') { statusEl.className = kind; statusText.textContent = msg; }
function setSaved(prefix, res) {
  const trouble = state.trouble; state.trouble = '';
  setStatus(`${trouble ? trouble + ' ' : ''}${prefix} `, trouble ? 'err' : 'ok');
  const a = document.createElement(res.url ? 'a' : 'button');
  a.className = 'path';
  a.textContent = res.label;
  if (res.url) { a.href = res.url; a.download = res.name; a.title = 'Download again'; }
  else { a.title = `Show in Finder: ${res.path}`; a.onclick = () => P.reveal(res.path); }
  statusText.append(a);
}
function fail(err) {
  console.error(err);
  setStatus(errMsg(err), 'err');
  P.send('test-error', errMsg(err));
}

// ---------- one thing at a time ----------
// Loading, wrapping and exporting all share the model. Run in line, a drop that lands
// in the middle of an export waits its turn instead of pulling the scene out from under it.
let line = Promise.resolve();
const serial = fn => { const p = line.then(fn); line = p.catch(() => {}); return p; };
const breathe = () => new Promise(r => { const t = setTimeout(r, 60); requestAnimationFrame(() => setTimeout(() => { clearTimeout(t); r(); })); });

// draft: placement dials mid-drag (bakes at 512); full: a settled change; save: full plus
// writing the file
const RANK = { draft: 0, full: 1, save: 2 };
let wanted = null;
function requestWrap(kind = 'full') {
  if (!state.model || !state.arts.length) return;
  const queued = wanted !== null;
  if (!queued || RANK[kind] > RANK[wanted]) wanted = kind;
  if (queued) return;
  serial(async () => {
    const k = wanted; wanted = null;
    if (!state.model || !state.arts.length) return;
    await doWrap(k !== 'draft');
    if (k === 'save' || (k === 'full' && P.desktop && S.autosave)) await saveGLB();
  }).catch(fail);
}

// ---------- wrapping ----------
function engineSettings() {
  const at = id => state.arts.findIndex(a => a.id === id);
  return {
    ...S,
    place: { tiles: S.tiles, rotate: THREE.MathUtils.degToRad(S.rotate), offsetU: S.offsetU, offsetV: S.offsetV },
    partArt: new Map([...state.partArt].filter(([, id]) => id === ORIGINAL || at(id) >= 0).map(([k, id]) => [k, id === ORIGINAL ? -1 : at(id)])),
    artIndex: Math.max(0, at(state.art)),
  };
}

// every clone of a rigged model carries its own bone texture
const freeBones = root => root?.traverse(o => { if (o.isSkinnedMesh) o.skeleton.dispose(); });

function dropWrapped() {
  const m = state.model;
  Stage.setMixer(null);
  if (!state.wrapped) return;
  Stage.scene.remove(state.wrapped);
  state.wrapped.traverse(o => {
    if (!o.isMesh || o.userData.mtFlash) return;
    if (!m?.geos.has(o.geometry)) o.geometry.dispose();
    if (!m?.mats.has(o.material)) o.material.dispose(); // its textures belong to the art or the cache
  });
  for (const r of new Set([state.wrapped, state.rest])) freeBones(r);
  state.wrapped = state.rest = state.report = state.made = null;
  Stage.invalidate();
}

async function doWrap(full) {
  if (full) { setStatus('Wrapping…', 'busy'); await breathe(); }
  const t0 = performance.now(), clips = state.model.animations;
  if (S.mode === 'view' && !S.view) S.view = Stage.aim();
  const { root, report } = wrapModel({
    base: state.model.root, renderer: Stage.renderer, baker, arts: state.arts, s: engineSettings(),
    cache: state.cache, preview: !full, animated: clips.length > 0,
  });
  dropWrapped();
  root.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  state.rest = clips.length ? SkeletonUtils.clone(root) : root; // the pose that gets exported
  state.wrapped = root; state.report = report; state.draft = !full;
  // What was made, written down now. By the time it is saved the controls may say something else.
  state.made = { meta: meta(), stem: stem(), item: state.model.item, clips, normalize: S.normalize, size: S.size };
  Stage.scene.add(root);
  setCompare(comparing);
  if (clips.length) { const m = new THREE.AnimationMixer(root); m.clipAction(clips[0]).play(); Stage.setMixer(m); }
  Stage.invalidate();
  $('emptyState').hidden = true;
  report.ms = Math.round(performance.now() - t0);
  showReport();
  if (full && !(P.desktop && S.autosave)) {
    const trouble = state.trouble; state.trouble = '';
    setStatus(`${trouble ? trouble + ' ' : ''}Wrapped. Spit it out to ${P.desktop ? 'save' : 'download'} the new file.`, trouble ? 'err' : 'ok');
  }
  P.debug(`wrap|mode=${S.mode}|treat=${S.treatment}|tris=${report.tris}|baked=${report.baked}|notes=${[...report.notes].join(',')}|ms=${report.ms}`);
}

function meta() {
  const name = id => artOf(id)?.name;
  return {
    tool: '~M.Texture~ by MLow', model: state.model.item.name,
    art: name(state.art), arts: state.arts.map(a => a.name),
    parts: Object.fromEntries([...state.partArt].map(([k, id]) => [k, id === ORIGINAL ? 'original' : name(id)])),
    projection: S.mode, axis: S.mode === 'planar' ? S.axis : undefined, fit: S.fit,
    tiles: S.tiles, rotate: S.rotate, offset: [S.offsetU, S.offsetV],
    treatment: S.treatment, amount: S.amount, finish: S.finish, impasto: S.impasto,
    keep: S.keep, bake: S.bake || S.mode === 'triplanar', blend: S.blend, mix: S.mix,
    made: new Date().toISOString(),
  };
}
const exportBytes = () => {
  const { clips, normalize, size, meta } = state.made;
  return exportGLB(state.rest, { animations: clips, normalize, maxTextureSize: size, meta });
};
const stem = () => outputStem(state.model.item.name, artOf(state.art).name, S.treatment);

async function saveGLB({ check = false } = {}) {
  if (!state.wrapped || state.draft) await doWrap(true);
  setStatus('Writing the file…', 'busy');
  await breathe();
  const made = state.made, rest = state.rest, { bytes, lostClips } = await exportBytes();
  if (check) P.debug('check|' + await (await import('./selfcheck.js')).selfcheck(rest, bytes, made.normalize));
  const res = keepSave('glb', P.save(made.stem, '.MTexture.glb', bytes, made.item, 'model/gltf-binary'));
  setSaved(`${P.desktop ? 'Saved' : 'Downloaded'} ${(bytes.byteLength / 1e6).toFixed(1)} MB${lostClips ? ' without its animation, which could not be converted' : ''}:`, res);
  P.send('test-done', res.path || res.label);
}

// the browser holds a download in memory until its address is given up
function keepSave(kind, res) {
  const old = state.saves[kind];
  if (old?.url) setTimeout(() => URL.revokeObjectURL(old.url), 20000);
  return (state.saves[kind] = res);
}

function showReport() {
  const r = state.report;
  $('stats').textContent = `${r.parts} part${r.parts === 1 ? '' : 's'}, ${r.tris < 1000 ? r.tris : Math.round(r.tris / 1000).toLocaleString('en') + 'k'} triangles`;
  const notes = [...r.notes].map(n => NOTES[n]);
  if (state.model.missing.length) notes.push(`Missing textures: ${state.model.missing.slice(0, 3).join(', ')}${state.model.missing.length > 3 ? ' and more' : ''}.`);
  $('tip').textContent = notes.join('\n');
}

// ---------- taking files in ----------
async function takeModel(item, companions) {
  setStatus(`Opening ${item.name}…`, 'busy');
  await breathe();
  const m = await loadModel(item, companions); // throws before anything on screen changes
  dropWrapped();
  if (state.before) { Stage.scene.remove(state.before); freeBones(state.before); }
  if (state.cache) state.cache.dispose();
  if (state.model) disposeModel(state.model);
  m.geos = new Set(); m.mats = new Set();
  m.root.traverse(o => { if (o.isMesh) { m.geos.add(o.geometry); m.mats.add(o.material); } });
  state.model = m;
  state.cache = new WrapCache(m.root);
  state.partArt.clear(); state.part = null; past.length = future.length = 0; now = null;
  state.before = SkeletonUtils.clone(m.root);
  state.before.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  Stage.scene.add(state.before);
  const look = suggestMode(m.root);
  state.cache.frame = look.frame;
  Stage.frameModel(look.frame);
  S.view = S.mode === 'view' ? Stage.aim() : null;
  state.suggested = look.mode;
  if (!state.modeChosen) setChoice('mode', look.mode);
  $('emptyState').hidden = true;
  setCompare(comparing);
  $('modelSlot').classList.add('filled');
  $('modelName').textContent = item.name;
  $('modelHint').textContent = 'Drop or click to replace';
  listParts();
}

async function takeArt(item) {
  setStatus(`Opening ${item.name}…`, 'busy');
  const art = await loadArt(item);
  if (state.arts.length >= MAX_ARTS) { // make room: the oldest piece nothing is wearing
    const worn = new Set(state.partArt.values());
    const old = state.arts.find(a => a.id !== state.art && !worn.has(a.id)) || state.arts.find(a => a.id !== state.art);
    forget(old);
  }
  state.arts.push(art);
  state.art = art.id;
  renderArt();
}
function forget(a) {
  state.arts.splice(state.arts.indexOf(a), 1);
  for (const [k, id] of [...state.partArt]) if (id === a.id) state.partArt.delete(k);
  if (state.art === a.id) state.art = state.arts.length ? state.arts[state.arts.length - 1].id : null;
  disposeArt(a);
}
const removeArt = a => serial(() => {
  forget(a);
  renderArt();
  if (state.arts.length) requestWrap();
  else { dropWrapped(); setCompare(comparing); $('tip').textContent = ''; setStatus('Add a piece of art to wrap the model again.'); }
});

// images a .gltf names are its own textures, not art
// (an FBX names them too, as plain text among its numbers)
const ownImages = async (item, arts) => {
  if (P.extOf(item.name) === '.fbx') {
    const text = new TextDecoder('latin1').decode(await P.readBytes(item)).toLowerCase();
    return new Set(arts.map(a => a.name.toLowerCase()).filter(n => text.includes(n)));
  }
  try { return new Set((JSON.parse(new TextDecoder().decode(await P.readBytes(item))).images || []).map(im => decodeURIComponent((im.uri || '').split('/').pop()).toLowerCase())); }
  catch (err) { return new Set(); } // the loader will say what is wrong with it
};

function intake(items, kind) {
  return serial(async () => {
    const models = items.filter(i => MODEL_EXTS.has(P.extOf(i.name))), model = models[models.length - 1];
    let arts = items.filter(i => ART_EXTS.has(P.extOf(i.name)));
    const companions = new Map(items.filter(i => i !== model).map(i => [i.name.toLowerCase(), i]));
    if (model && P.extOf(model.name) !== '.glb' && arts.length) { const own = await ownImages(model, arts); arts = arts.filter(a => !own.has(a.name.toLowerCase())); }
    if (model && P.extOf(model.name) === '.fbx' && kind === 'model') arts = []; // chosen in the model picker: its maps
    if (!model && !arts.length) throw new Error(`${items[0].name} is not something this app opens. Models: .glb, .gltf, .fbx. Art: .jpg, .png, .webp, .heic.`);
    const errors = [];
    if (model) try { await takeModel(model, companions); } catch (err) { errors.push(err); }
    for (const a of arts.slice(-MAX_ARTS)) try { await takeArt(a); } catch (err) { errors.push(err); }
    updateButtons();
    if (errors.length) { fail(errors[0]); state.trouble = errMsg(errors[0]); }
    // what did open still goes on screen: the preview must never lag behind the names beside it
    if (state.model && state.arts.length) { if (errors.length < items.length) { remember(); requestWrap(); } }
    else if (errors.length) state.trouble = '';
    else setStatus(state.model ? 'Model open. Now add your art.' : 'Art open. Now add a 3D model.');
  }).catch(fail);
}

// ---------- art and parts ----------
function button(props, art) {
  const b = Object.assign(document.createElement('button'), props);
  if (art) b.style.backgroundImage = `url(${art.thumb})`;
  return b;
}
function renderArt() {
  $('artTray').replaceChildren(...state.arts.map(a => {
    const box = document.createElement('div'), on = a.id === state.art;
    box.className = 'piece';
    const main = button({ title: a.name, ariaLabel: a.name, ariaPressed: String(on) }, a);
    main.onclick = () => { if (state.art === a.id) return; state.art = a.id; renderArt(); changed(); };
    const x = button({ className: 'x', textContent: '×', ariaLabel: `Remove ${a.name}` });
    x.onclick = () => removeArt(a);
    box.append(main, x);
    return box;
  }));
  const n = state.arts.length;
  $('artSlot').classList.toggle('filled', n > 0);
  $('artName').textContent = n ? (n === 1 ? artOf(state.art).name : `${n} pieces of art`) : 'Add your art';
  $('artHint').textContent = n ? 'Drop or click to add another' : '.jpg, .png, .webp or .heic. Up to six pieces.';
  const img = $('artFillImg');
  if (n) img.setAttribute('href', artOf(state.art).thumb); else img.removeAttribute('href');
  renderParts();
  updateButtons();
}

const labelOf = (o, i) => (!o.name || /^node_\d+$/.test(o.name) ? `Part ${i + 1}` : o.name.replace(/_/g, ' '));
function listParts() {
  const names = [];
  state.model.root.traverse(o => { if (o.isMesh) names.push(labelOf(o, names.length)); });
  state.model.parts = names;
  $('partSelect').replaceChildren(new Option('Choose, or click the model', ''), ...names.map((n, i) => new Option(n, i)));
  $('partsBox').hidden = names.length < 2;
  renderParts();
}
function renderParts() {
  const i = state.part, on = i !== null && state.arts.length > 0;
  $('partSelect').value = i === null ? '' : String(i);
  $('partBar').hidden = !on;
  $('partsReset').hidden = !state.partArt.size;
  const swatches = () => {
    const cur = state.partArt.has(i) ? state.partArt.get(i) : state.art;
    const wear = id => () => { if (id === state.art) state.partArt.delete(i); else state.partArt.set(i, id); renderParts(); changed(); };
    return [
      ...state.arts.map(a => Object.assign(button({ title: a.name, ariaLabel: `Wear ${a.name}`, ariaPressed: String(cur === a.id) }, a), { onclick: wear(a.id) })),
      button({ className: 'own', textContent: 'Leave original', ariaPressed: String(cur === ORIGINAL), onclick: wear(ORIGINAL) }),
    ];
  };
  $('partArts').replaceChildren(...(on ? swatches() : []));
  $('partBar').querySelector('.partarts').replaceChildren(...(on ? swatches() : []));
  if (on) $('partName').textContent = state.model.parts[i];
}
function selectPart(i) {
  state.part = i;
  renderParts();
  if (i === null || !state.wrapped) return;
  state.wrapped.traverse(o => { if (o.isMesh && o.userData.mtIndex === i) state.found = o; });
  if (state.found) { Stage.pulse(state.found); state.found = null; }
}
$('partSelect').onchange = e => selectPart(e.target.value === '' ? null : Number(e.target.value));
$('partClose').onclick = () => selectPart(null);
$('partsReset').onclick = () => { state.partArt.clear(); renderParts(); changed(); };

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), canvas = Stage.renderer.domElement;
let downAt = null;
canvas.addEventListener('pointerdown', e => { downAt = e.isPrimary && e.button === 0 ? [e.clientX, e.clientY] : null; });
canvas.addEventListener('pointerup', e => {
  const from = downAt; downAt = null;
  if (!from || !state.wrapped || comparing || Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 5) return;
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, Stage.camera);
  const hit = ray.intersectObject(state.wrapped, true).find(h => h.object.isMesh && !h.object.userData.mtCord);
  selectPart(hit ? hit.object.userData.mtIndex : null);
});

function updateButtons() {
  $('exportBtn').disabled = !(state.model && state.arts.length);
  $('shotBtn').disabled = !state.model;
  $('undoBtn').disabled = !past.length;
  $('redoBtn').disabled = !future.length;
}

// ---------- undo ----------
// A snapshot is the settings plus who wears what. Files are not undone.
const LOOK = Object.keys(S).filter(k => k !== 'autosave');
const past = [], future = [];
let now = null;
const take = () => ({ s: Object.fromEntries(LOOK.map(k => [k, S[k]])), art: state.art, parts: [...state.partArt] });
const sig = x => JSON.stringify([x.s, x.art, x.parts]);
function remember() {
  const next = take();
  if (now && sig(now) !== sig(next)) { past.push(now); if (past.length > 60) past.shift(); future.length = 0; }
  now = next;
  updateButtons();
}
function changed(kind = 'full') { remember(); requestWrap(kind); }
function travel(from, to) {
  if (!from.length) return;
  to.push(now);
  now = from.pop();
  Object.assign(S, now.s);
  if (artOf(now.art)) state.art = now.art;
  state.partArt = new Map(now.parts.filter(([, id]) => id === ORIGINAL || artOf(id)));
  syncControls(); renderArt(); updateButtons(); requestWrap();
}
const undo = () => travel(past, future), redo = () => travel(future, past);
$('undoBtn').onclick = undo;
$('redoBtn').onclick = redo;

// ---------- controls ----------
const ABOUT = {
  native: "Follows the model's own UV layout. Exact, but often cut into pieces.",
  box: 'Six sides, one scale all round. Good for furniture, machines, buildings.',
  triplanar: 'Three directions blended together, no hard seams. Best for scans and figures.',
  cylinder: 'Wrapped round like a label. Bottles, vases, columns. The seam is at the back.',
  sphere: 'Wrapped round like a globe. Wide art, two to one, reads best.',
  planar: 'The whole painting once, straight through. Best when the art must stay readable.',
  view: 'Thrown from where you stand, like a projector. Turn the model, then aim.',
  skin: 'Your art on the object. The form stays as it is.',
  drape: 'Wrapped in cloth and tied with cord.',
  dissolve: 'The form sags, and the darkest quarter of the painting eats holes in it.',
};
function syncControls() {
  document.querySelectorAll('button[data-k]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === String(S[b.dataset.k]))));
  $('modeAbout').textContent = ABOUT[S.mode] + (state.suggested === S.mode && !state.modeChosen ? ' Picked for this model.' : '');
  $('treatmentAbout').textContent = ABOUT[S.treatment];
  $('axisRow').hidden = S.mode !== 'planar';
  $('aimBtn').hidden = S.mode !== 'view';
  $('amountRow').hidden = S.treatment === 'skin';
  $('fitRow').hidden = ['native', 'sphere', 'view'].includes(S.mode);
  for (const [id, d] of Object.entries(DIALS)) { $(id).value = String(d.write(S[id])); $(id + 'Val').textContent = d.show(S[id]); }
  for (const id of ['keep', 'bake', 'normalize', 'autosave']) $(id).checked = S[id];
}
function setChoice(k, v) { S[k] = k === 'size' ? Number(v) : v; syncControls(); }

// MOVE ACROSS runs the way the painting goes on screen; the engine's offset runs the way
// the UVs go, which is the other way
const signed = v => (v > 0 ? '+' : '') + v;
const DIALS = {
  tiles: { read: v => v / 4, write: v => v * 4, show: v => '×' + v, live: true },
  rotate: { read: v => v, write: v => v, show: v => `${v}°`, live: true },
  offsetU: { read: v => (v ? -v / 100 : 0), write: v => -v * 100, show: v => signed(Math.round(-v * 100) || 0) + '%', live: true },
  offsetV: { read: v => v / 100, write: v => v * 100, show: v => signed(Math.round(v * 100)) + '%', live: true },
  amount: { read: v => v / 10, write: v => v * 10, show: v => Math.round(v * 100) + '%' },  // treatments are slow
  impasto: { read: v => v / 10, write: v => v * 10, show: v => Math.round(v * 100) + '%' },
  mix: { read: v => v / 10, write: v => v * 10, show: v => Math.round(v * 100) + '%' },
};
document.querySelectorAll('button[data-k]').forEach(b => b.addEventListener('click', () => {
  const { k, v } = b.dataset;
  if (k === 'mode') { state.modeChosen = true; if (v === 'view') { S.view = Stage.aim(); setSpin(false); } }
  setChoice(k, v);
  changed();
}));
$('aimBtn').onclick = () => { S.view = Stage.aim(); setSpin(false); changed(); };
for (const [id, d] of Object.entries(DIALS)) {
  const read = () => { S[id] = d.read(Number($(id).value)); $(id + 'Val').textContent = d.show(S[id]); };
  $(id).addEventListener('input', () => { read(); if (d.live) requestWrap('draft'); });
  $(id).addEventListener('change', () => { read(); changed(); });
}
$('placeReset').onclick = () => { Object.assign(S, { tiles: 1, rotate: 0, offsetU: 0, offsetV: 0, fit: 'true' }); syncControls(); changed(); };
for (const id of ['keep', 'bake', 'normalize', 'autosave']) $(id).addEventListener('change', () => { S[id] = $(id).checked; if (id !== 'autosave') changed(); });
$('exportBtn').onclick = () => { if (wanted) wanted = 'save'; else serial(() => saveGLB()).catch(fail); };
$('shotBtn').onclick = () => serial(async () => {
  const name = state.made ? state.made.stem : state.model.item.name.replace(/\.[^.]+$/, '');
  setSaved('Picture saved:', keepSave('png', P.save(name, '.png', await Stage.snapshot(), state.model.item, 'image/png')));
}).catch(fail);

for (const [id, kind] of [['modelSlot', 'model'], ['artSlot', 'art']]) {
  const el = $(id);
  el.addEventListener('dragover', () => el.classList.add('over'));
  for (const ev of ['dragleave', 'drop']) el.addEventListener(ev, () => el.classList.remove('over'));
  el.addEventListener('click', async () => { const items = await P.pick(kind); if (items.length) intake(items, kind); });
}
let depth = 0;
const dragging = on => { if (!on) depth = 0; document.body.classList.toggle('dragging', on); };
document.addEventListener('dragenter', e => { e.preventDefault(); if (e.dataTransfer?.types.includes('Files')) { depth++; dragging(true); } });
document.addEventListener('dragleave', e => { e.preventDefault(); if (--depth <= 0) dragging(false); });
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => { e.preventDefault(); dragging(false); const items = P.itemsFromDrop(e.dataTransfer); if (items.length) intake(items); });

// ---------- the stage's own buttons ----------
function setSpin(on) { Stage.controls.autoRotate = on; $('spinBtn').setAttribute('aria-pressed', String(on)); }
$('spinBtn').onclick = () => setSpin(!Stage.controls.autoRotate);
let comparing = false;
function setCompare(on) {
  comparing = on;
  $('compareBtn').setAttribute('aria-pressed', String(on));
  if (state.wrapped) state.wrapped.visible = !on;
  if (state.before) state.before.visible = on || !state.wrapped;
  Stage.invalidate();
}
$('compareBtn').onclick = () => setCompare(!comparing);
document.querySelectorAll('[data-ground]').forEach(b => {
  if (b.id !== 'viewport') b.addEventListener('click', () => {
    Stage.viewport.dataset.ground = b.dataset.ground;
    document.querySelectorAll('.grounds button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  });
});
const busyKey = e => /^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY|A)$/.test(e.target.tagName);
let held = false;
addEventListener('keydown', e => {
  if (e.code === 'Space' && !busyKey(e)) { e.preventDefault(); if (!e.repeat) { held = true; setCompare(true); } }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); (e.shiftKey ? redo : undo)(); }
  if (e.key === 'Escape') selectPart(null);
});
addEventListener('keyup', e => { if (e.code === 'Space' && held) { held = false; setCompare(false); } });
addEventListener('blur', () => { if (held) { held = false; setCompare(false); } });

setSpin(false);
syncControls();
remember();

// ---------- the command line: --test and --batch ----------
// A job: { model, art, out, name, projection, treatment, tiles, amount, rotate, offsetU,
//          offsetV, fit, axis, finish, impasto, keep, bake, blend, mix, size, normalize }
const ALLOWED = {
  projection: ['native', 'box', 'triplanar', 'cylinder', 'sphere', 'planar', 'view'], treatment: ['skin', 'drape', 'dissolve'],
  fit: ['true', 'stretch'], axis: ['auto', 'x', 'y', 'z'], finish: ['auto', 'matte', 'satin', 'gloss', 'metal', 'fabric', 'original'], blend: ['replace', 'multiply', 'overlay'],
};
function applyJob(j) {
  const d = { projection: 'box', treatment: 'skin', fit: 'true', axis: 'auto', finish: 'auto', blend: 'replace' };
  for (const [k, list] of Object.entries(ALLOWED)) {
    const v = String(j[k] ?? d[k]);
    if (!list.includes(v)) throw new Error(`${k} "${v}" is not one of ${list.join(', ')}`);
    S[k === 'projection' ? 'mode' : k] = v;
  }
  const num = (k, v) => { const x = Number(j[k] ?? v); if (!Number.isFinite(x)) throw new Error(`${k} is not a number`); S[k] = x; };
  num('tiles', 1); num('rotate', 0); num('offsetU', 0); num('offsetV', 0); num('amount', 1); num('impasto', 0); num('mix', 1); num('size', 2048);
  for (const k of ['keep', 'bake', 'normalize']) S[k] = !!j[k];
  S.autosave = false; S.view = null; state.modeChosen = true;
  syncControls();
}
if (P.cli) {
  P.cli.onTest(({ modelPath, artPath, mode, treatment, opts }) => serial(async () => {
    applyJob({ projection: mode, treatment, ...opts });
    state.partArt.clear();
    if (state.model?.item.path !== modelPath) await takeModel(P.itemFromPath(modelPath));
    if (state.arts[0]?.item.path !== artPath) await takeArt(P.itemFromPath(artPath));
    for (const i of opts?.original || []) state.partArt.set(i, ORIGINAL);
    await doWrap(true);
    await saveGLB({ check: true });
  }).catch(fail));
  P.cli.onBatch(({ jobs, error }) => serial(async () => {
    if (error) return P.send('batch-error', error);
    let ok = 0, failed = 0;
    const t0 = Date.now();
    for (const [i, j] of jobs.entries()) {
      const tag = `${i + 1}/${jobs.length} ${(j.name || P.itemFromPath(j.out).name).slice(0, 46)}`;
      try {
        if (P.cli.exists(j.out)) { ok++; P.send('batch-progress', `SKIP ${tag}`); continue; }
        applyJob(j);
        if (state.model?.item.path !== j.model) await takeModel(P.itemFromPath(j.model));
        if (state.arts.length !== 1 || state.arts[0].item.path !== j.art) { while (state.arts.length) forget(state.arts[0]); await takeArt(P.itemFromPath(j.art)); }
        await doWrap(true);
        const size = P.cli.writeOut(j.out, (await exportBytes()).bytes);
        ok++;
        P.send('batch-progress', `OK   ${tag} ${(size / 1e6).toFixed(2)}MB`);
      } catch (err) {
        failed++;
        P.send('batch-progress', `FAIL ${tag} ${errMsg(err)}`);
      }
      await breathe(); // let the preview paint and memory settle
    }
    P.send('batch-done', { summary: `${ok} ok, ${failed} failed, ${((Date.now() - t0) / 1000).toFixed(0)}s`, failed });
  }).catch(err => P.send('batch-error', errMsg(err))));
  P.send('test-ready'); P.send('batch-ready');
}

// for headless checks; the browser pane suspends animation frames when hidden
window.__mt = { S, state, intake, idle: async () => { let p; do { p = line; await p; } while (p !== line || wanted); }, exportBytes, Stage, VERSION, serial };
