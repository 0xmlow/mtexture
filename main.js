const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { fileURLToPath } = require('url');

const argsAfter = flag => { const i = process.argv.indexOf(flag); return i < 0 ? null : process.argv.slice(i + 1).filter(a => !a.startsWith('--')); };
const TEST = argsAfter('--test'), BATCH = argsAfter('--batch');
const PAGE = path.join(__dirname, 'docs', 'index.html');

function createWindow() {
  const win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 640,
    backgroundColor: '#0D0D0D',
    title: '~M.Texture~',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false, // the preload needs fs
      backgroundThrottling: !(TEST || BATCH),
      additionalArguments: TEST || BATCH ? ['--mt-cli'] : [],
    },
  });
  win.setMenuBarVisibility(false);
  // the window shows this one page; a link or a stray drop never replaces it
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.session.setPermissionRequestHandler((wc, permission, done) => done(false));
  guardFiles(win.webContents.session);
  // one page for the browser and the desktop: GitHub Pages serves docs/ as is
  win.loadFile(PAGE);

  const dead = tag => {
    win.webContents.on('render-process-gone', (e, d) => { console.error(`${tag} the page crashed: ${d.reason}`); app.exit(1); });
    win.webContents.on('preload-error', (e, p, err) => { console.error(`${tag} ${err.message}`); app.exit(1); });
  };
  if (BATCH) {
    // one process, many wraps: starting Electron per asset costs more than the work
    dead('BATCH_FAIL');
    ipcMain.on('batch-ready', () => win.webContents.send('batch-load', { jobFile: path.resolve(BATCH[0] || '') }));
    ipcMain.on('batch-progress', (e, line) => console.log(line));
    ipcMain.on('batch-done', (e, { summary, failed }) => { console.log('BATCH_DONE ' + summary); app.exit(failed ? 1 : 0); });
    ipcMain.on('batch-error', (e, msg) => { console.error('BATCH_FAIL ' + msg); app.exit(1); });
  }
  if (TEST) {
    dead('TEST_FAIL');
    const [modelPath, artPath, mode, treatment] = TEST;
    // MTEXTURE_OPTS: any batch-job fields as JSON, e.g. '{"bake":true,"finish":"gloss"}'
    // MTEXTURE_CASES: a list of { name, mode, treatment, opts, out, shot } to run in one
    // window, which is how tools/verify.mjs covers the matrix without 150 app launches
    const env = process.env, many = !!env.MTEXTURE_CASES;
    const cases = many ? JSON.parse(env.MTEXTURE_CASES) : [{ mode, treatment, opts: env.MTEXTURE_OPTS ? JSON.parse(env.MTEXTURE_OPTS) : {}, shot: env.MTEXTURE_SHOT }];
    let at = 0;
    const next = () => { if (at < cases.length) win.webContents.send('test-load', { modelPath, artPath, ...cases[at] }); else app.exit(0); };
    ipcMain.on('test-ready', next);
    ipcMain.on('test-done', async (e, outPath) => {
      const c = cases[at++];
      await new Promise(r => setTimeout(r, many ? 60 : 400));
      const shot = c.shot || path.join(app.getPath('temp'), 'mtexture-test.png');
      fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG());
      if (c.out) fs.renameSync(outPath, c.out);
      console.log(`${many ? `CASE ${c.name} ` : ''}TEST_OK ${c.out || outPath}`);
      if (!many) console.log('SHOT ' + shot);
      next();
    });
    ipcMain.on('test-error', (e, msg) => {
      console.error(`${many ? `CASE ${cases[at].name} ` : ''}TEST_FAIL ${msg}`);
      if (many) { at++; next(); } else app.exit(1);
    });
  }
}

// A .gltf is a list of addresses, and on file:// one of them can be ../../anything. The page
// may load the app itself, plus model parts from folders the person opened something in.
const APP = [path.join(__dirname, 'docs'), path.join(__dirname, 'node_modules', 'three')], opened = new Set();
const within = (p, dir) => p === dir || p.startsWith(dir + path.sep);
ipcMain.on('allow-folder', (e, dir) => { opened.add(dir); e.returnValue = true; });
function guardFiles(session) {
  session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, ({ url }, done) => {
    let ok = false;
    try {
      const p = path.normalize(fileURLToPath(url.split(/[?#]/)[0]));
      ok = APP.some(d => within(p, d)) || /\.(bin|glbin|png|jpe?g|webp|avif|ktx2|tga|gif|bmp)$/i.test(p) && [...opened].some(d => within(p, d));
    } catch (err) { /* not a path: refuse it */ }
    done({ cancel: !ok });
  });
}

ipcMain.on('reveal', (e, p) => shell.showItemInFolder(p));

ipcMain.handle('pick', async (e, kind) => {
  const model = kind === 'model';
  const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: model ? 'Choose a 3D model' : 'Choose your art',
    properties: model ? ['openFile'] : ['openFile', 'multiSelections'],
    filters: [model ? { name: '3D models', extensions: ['glb', 'gltf', 'fbx'] }
      : { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'avif', 'gif'] }],
  });
  return canceled ? null : filePaths;
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
