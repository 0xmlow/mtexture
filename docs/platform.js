// platform.js — the only file that knows whether it is in a browser or in the desktop
// app. Everything else works on "items": { name, file?, path? }.
const desk = window.mtDesk || null; // see preload.js
export const desktop = !!desk;

export const extOf = name => { const i = name.lastIndexOf('.'); return i < 0 ? '' : name.slice(i).toLowerCase(); };
const heicName = name => /\.hei[cf]$/i.test(name);

export const itemFromPath = p => ({ name: p.split(/[\\/]/).pop(), path: p, file: null });
export const itemsFromDrop = dt => [...dt.files].map(f => ({ name: f.name, file: f, path: desk ? desk.pathFor(f) : null }));

export const readBytes = item => (item.path && desk ? desk.read(item.path) : item.file.arrayBuffer());

// Where a .gltf's relative .bin and texture paths resolve. On the desktop that is the
// model's own folder; in a browser there is no folder, so the app serves the files
// dropped alongside it from memory through a URL modifier.
export const baseUrlFor = item => (item.path && desk ? desk.folderUrl(item.path) : location.origin + '/__m/');

export async function decodeImage(item) {
  const heic = heicName(item.name);
  if (heic && item.path && desk) return createImageBitmap(new Blob([await desk.heic(item.path)]));
  const blob = item.file || new Blob([await readBytes(item)]);
  try { return await createImageBitmap(blob); }
  catch (err) {
    // Safari decodes HEIC through <img>; other browsers give up here
    const img = new Image(), url = URL.createObjectURL(blob);
    try { img.src = url; await img.decode(); return img; }
    catch (e) { throw new Error(heic ? 'This browser cannot read HEIC. Use Safari, or export the art as JPG or PNG.' : `${item.name} is not an image this app can read.`); }
    finally { URL.revokeObjectURL(url); }
  }
}

export async function pick(kind) {
  if (desk) return (await desk.pick(kind)).map(x => ({ ...x, file: null }));
  const input = document.getElementById(kind === 'model' ? 'modelPick' : 'artPick');
  return new Promise(resolve => {
    input.onchange = () => { const list = [...input.files].map(f => ({ name: f.name, file: f, path: null })); input.value = ''; resolve(list); };
    input.oncancel = () => resolve([]);
    input.click();
  });
}

// Desktop: written next to the model. Browser: downloaded. Returns { label, url?, path? }.
export function save(stem, ext, bytes, nextTo, mime) {
  if (desk) { const path = desk.save(stem, ext, bytes, nextTo?.path || null); return { label: path.split(/[\\/]/).pop(), path }; }
  const url = URL.createObjectURL(new Blob([bytes], { type: mime })), name = stem + ext;
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  return { label: name, name, url };
}
export const reveal = p => desk?.reveal(p);

// Command-line runs only exist on the desktop; elsewhere these do nothing.
export const cli = desk?.onTest && { onTest: desk.onTest, onBatch: desk.onBatch, exists: desk.exists, writeOut: desk.writeOut };
export const send = (channel, msg) => desk?.send?.(channel, msg);
export const debug = line => desk?.debug?.(line);
