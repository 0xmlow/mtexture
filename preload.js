// preload.js — the only code that touches the disk on the page's behalf.
//
// The page parses 3D files from strangers, so it gets no Node of its own. It can read
// what the person dropped, picked or named on the command line, and write .glb and .png
// files beside those or in Downloads. Nothing else.
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const fs = require('fs'), path = require('path'), os = require('os'), url = require('url');
const { execFile } = require('child_process');

// known: what the page may read. folders: where it may put new files. made: files this session
// wrote, the only ones it may replace. outs: what a --batch job file named as output.
// Opening a file never makes it writable.
const known = new Set(), folders = new Set([path.join(os.homedir(), 'Downloads')]), made = new Set(), outs = new Set();
const COMMAND_LINE = process.argv.includes('--mt-cli');
const allow = p => {
  p = path.resolve(p); known.add(p); folders.add(path.dirname(p));
  ipcRenderer.sendSync('allow-folder', path.dirname(p)); // a .gltf fetches its textures from there
  return p;
};
const check = p => { p = path.resolve(p); if (!known.has(p)) throw new Error('not a file you opened: ' + path.basename(p)); return p; };
const checkOut = p => {
  p = path.resolve(p);
  if (!/\.(glb|png)$/i.test(p) || !folders.has(path.dirname(p)) || known.has(p) && !made.has(p)) throw new Error('cannot write there: ' + p);
  return p;
};
const buffer = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

// Write beside the target, then swap it in: a full disk or a crash never leaves half a
// .glb where a good one was.
function put(out, bytes) {
  const tmp = `${out}.${process.pid}.part`;
  try { fs.writeFileSync(tmp, new Uint8Array(bytes)); fs.renameSync(tmp, out); }
  catch (err) { try { fs.unlinkSync(tmp); } catch (e) { /* never written */ } throw err; }
}

const on = (channel, map = x => x) => fn => ipcRenderer.on(channel, (e, x) => fn(map(x)));

contextBridge.exposeInMainWorld('mtDesk', {
  pathFor(file) { const p = webUtils.getPathForFile(file); return p ? allow(p) : null; },
  async pick(kind) { const ps = await ipcRenderer.invoke('pick', kind); return ps ? ps.map(p => ({ path: allow(p), name: path.basename(p) })) : []; },
  async read(p) { return buffer(await fs.promises.readFile(check(p))); },
  folderUrl(p) { return url.pathToFileURL(path.dirname(check(p))).href + '/'; },
  heic(p) { // macOS converts HEIC for us
    const tmp = path.join(os.tmpdir(), `mtexture-${process.pid}-${Date.now()}.png`);
    return new Promise((ok, no) => execFile('sips', ['-s', 'format', 'png', check(p), '--out', tmp], err => {
      try { if (err) throw new Error('macOS could not convert that HEIC'); ok(buffer(fs.readFileSync(tmp))); }
      catch (e) { no(e); } finally { fs.rmSync(tmp, { force: true }); }
    }));
  },
  // Next to the model, never over a file this session did not make. A read-only folder
  // (a mounted disk image, a shared drive) falls back to Downloads.
  save(stem, ext, bytes, nextTo) {
    const into = dir => {
      let out = path.join(dir, stem + ext);
      for (let n = 2; fs.existsSync(out) && !made.has(out); n++) out = path.join(dir, `${stem}-${n}${ext}`);
      put(checkOut(out), bytes);
      made.add(out);
      return out;
    };
    const down = path.join(os.homedir(), 'Downloads'), dir = nextTo ? path.dirname(check(nextTo)) : down;
    try { return into(dir); }
    catch (err) { if (dir === down || !['EACCES', 'EPERM', 'EROFS'].includes(err.code)) throw err; return into(down); }
  },
  reveal(p) { if (made.has(p)) ipcRenderer.send('reveal', p); },
  ...(COMMAND_LINE ? commandLine() : {}),
});

// --test and --batch only; an ordinary window has none of this
function commandLine() { return {
  onTest: on('test-load', x => ({ ...x, modelPath: allow(x.modelPath), artPath: allow(x.artPath) })),
  onBatch: on('batch-load', ({ jobFile }) => {
    try {
      const jobs = JSON.parse(fs.readFileSync(jobFile, 'utf8')).map(j => ({ ...j, model: allow(j.model), art: allow(j.art), out: path.resolve(j.out) }));
      const inputs = new Set(jobs.flatMap(j => [j.model, j.art]));
      for (const j of jobs) { if (!/\.glb$/i.test(j.out) || inputs.has(j.out)) throw new Error('not a place to write: ' + j.out); outs.add(j.out); }
      return { jobs };
    } catch (err) { return { error: 'cannot read job file: ' + err.message }; }
  }),
  exists(p) { return outs.has(p) && fs.existsSync(p) && fs.statSync(p).size > 1000; },
  writeOut(p, bytes) {
    if (!outs.has(p)) throw new Error('not in the job file: ' + p);
    fs.mkdirSync(path.dirname(p), { recursive: true }); put(p, bytes); return bytes.byteLength;
  },
  send(channel, msg) { if (/^(test|batch)-[a-z]+$/.test(channel)) ipcRenderer.send(channel, msg); },
  debug(line) { if (process.env.MTEXTURE_DEBUG) fs.appendFileSync(process.env.MTEXTURE_DEBUG, line + '\n'); },
}; }
