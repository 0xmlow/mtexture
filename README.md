# ~M.Texture~

Wrap your 3D assets in your 2D art. An MLow tool.

Drop or pick a 3D model and a piece of art; ~M.Texture~ retextures every mesh with the art,
shows a live preview, and writes a new `.glb` next to the original model.

## What's new in 3.1

- **Works on models with no UVs.** TRI, baking and mixing used to fall back to BOX when a
  part had no UV layout. Now it gets a fresh one. Tiled and stacked layouts do too.
- **The file looks like the preview.** Mirrored parts, vertex colours, double-sided and
  cut-out materials, skinned models and the model's own roughness all survive export.
  Animated models export in their rest pose, whatever frame was on screen.
- **DRAPE is tied, not hooped.** Cords are a taut hull round the piece. DISSOLVE has
  smooth holes, and flat-colour art no longer vanishes in it.
- **CYL keeps the painting's proportions** on tall and squat models.
- **Undo and redo**, a parts bar to choose the art on a part (or leave it original), a
  backdrop switch, a first projection picked from the model's shape, and an export button
  that never scrolls away. Works on a phone and with a keyboard.
- **Plain errors.** A damaged file, or one with nothing to paint, says so and leaves the
  current model alone.
- **The desktop page is isolated.** It has no Node access. A small preload lets it read
  files you open and write `.glb` and `.png` beside them, or in Downloads.

v3.0 brought one painting across the whole model, TRI, VIEW, placement dials, UV baking,
surfaces, parts and one codebase for browser and desktop.

## Use it in the browser

**https://0xmlow.github.io/mtexture/**: the same tool, nothing to install. Drop a model and
your art; it wraps them, and **Spit it out** downloads the new `.glb`. Files never leave your
computer. For a `.gltf`, drop its `.bin` and texture files in the same drop. HEIC art works
in Safari; elsewhere, export it as JPG or PNG first.

## Run it

**From source:**

```bash
npm install
npm start
```

**As a Mac app:** build it once, then double-click the result:

```bash
npm install
npx @electron/packager . "M.Texture" --out=dist --overwrite --prune
codesign --force --deep -s - "dist/M.Texture-darwin-arm64/M.Texture.app"
```

`electron` must stay in devDependencies or `--prune` bundles the whole runtime. Packager's
`--icon` does nothing here; copy `assets/icon.icns` over `Contents/Resources/electron.icns`
and sign again.

## Use it

1. Add a 3D model (`.glb`, `.gltf`, `.fbx`) and one or more pieces of art (`.jpg`, `.png`,
   `.heic`, `.webp`). Drag them anywhere into the window, or click a slot.
2. Pick a projection and a treatment, then dress it: placement, surface, mix.
3. Click a part of the model to give it different art, or leave it original.
4. On the desktop every settled change is saved next to the model (turn that off under
   File); in the browser, **Spit it out** downloads.

Hold the space bar to see the original. ⌘Z undoes, ⇧⌘Z redoes.

Output name: `{model}__wrapped-in__{art}.MTexture.glb`, with `__drape` or `__dissolve`
appended when the treatment is not SKIN. It never overwrites a file it did not create this
session; it adds `-2`, `-3`, and so on instead.

## Projection: how the art maps onto the surface

- **NATIVE**: the model's own UV layout. Parts with no UVs use BOX.
- **BOX**: six sides, the axis chosen by region. Good for hard-surface pieces.
- **TRI**: three sides blended, baked into the model's UVs. Best on scans and organic forms.
  Parts without a clean UV layout get a fresh one.
- **CYL**: a label round the vertical axis. Bottles, vases, lanterns.
- **SPHERE**: a globe. Wide (2:1) art reads best.
- **FLAT** (`planar`): one flat projection, the whole painting once. AUTO goes down the thinnest
  axis; FRONT, SIDE and TOP choose. The most legible option when the art must stay readable.
- **VIEW**: a projector at the camera. Aim from here re-aims it.

## Treatment: what happens to the object itself

- **SKIN**: the art on the object, form untouched.
- **DRAPE**: Christo, in software. The surface is subdivided, inflated slightly, smoothed
  hard so it spans its own hollows the way cloth does, wrinkled with low-frequency noise,
  and tied with cords pulled taut round the largest part. Finishes as FABRIC by default.
- **DISSOLVE**: the painting eats the object. The form sags (the top more than the base)
  and the artwork's dark passages are clipped out of the surface: a fixed 24% of it, so a
  whole series loses the same fraction however dark each painting is.

AMOUNT scales how far the treatment goes. Treatments run *before* projection, so the art
describes the final draped or melted form.

## Notes

- FBX in, GLB out. HEIC is converted through macOS `sips` on the desktop.
- Animations are carried through when the exporter can keep them, and play in the preview.
- Compressed GLBs (Draco, Meshopt, KTX2) load fine.
- **Everything survives export.** No custom shaders reach the file: GLTFExporter cannot
  carry one. The GPU bake writes an ordinary texture. DISSOLVE's erosion lives in the alpha
  channel of the base colour (glTF has no alpha map), exported as `alphaMode: MASK`.
- **Textures export as JPEG** (q 0.92) except where alpha matters. Projected geometry is
  re-indexed before export.
- **Baked files are bigger** when Keep the model's own relief carries the model's own
  textures along. Use the 1K or 2K cap for distribution.

## Testing

```bash
npx electron . --test <model> <art> [native|box|triplanar|cylinder|sphere|planar|view] [skin|drape|dissolve]
```

`MTEXTURE_SHOT=/path.png` saves a screenshot, `MTEXTURE_DEBUG=/path.txt` logs each wrap,
and `MTEXTURE_OPTS='{"bake":true,"finish":"gloss"}'` passes any batch job field.

`npm test` covers the engine's geometry without a window.

`node tools/verify.mjs <outDir> <art> [model ...]` runs fifteen cases per model (every
projection, bake, keep, stain, gloss and impasto, both treatments, normalize). Each written
file is inspected, reopened and photographed next to the preview; it fails if they differ.
With no models it builds seven awkward ones: mirrored, no UVs, no normals, vertex colours,
tiled, rigged and Z-up. `CASES=box,tri` narrows it, `JOBS=2` limits the windows.

## Batch

```bash
npx electron . --batch jobs.json
```

`jobs.json` is an array of jobs. Only `model`, `art` and `out` are required:

```json
[{"model": "/path/model.glb", "art": "/path/painting.jpg", "out": "/path/out.glb",
  "projection": "box", "treatment": "skin", "tiles": 1, "amount": 1,
  "fit": "true", "axis": "auto", "rotate": 0, "offsetU": 0, "offsetV": 0,
  "finish": "auto", "impasto": 0, "keep": false,
  "bake": false, "blend": "replace", "mix": 1,
  "size": 2048, "normalize": false, "name": "label for the log"}]
```

It prints `OK`/`SKIP`/`FAIL` per job and `BATCH_DONE` at the end. An output that already
exists is skipped, so a stopped run resumes. v3 defaults differ from v2 (true proportions,
one painting per model): add `"fit": "stretch"` to get closer to old batches.

## Layout

```
main.js            Electron shell: window, file dialogs, --test and --batch
preload.js         the only code with disk access; the page sees `mtDesk`
docs/index.html    the page (browser and desktop), docs/style.css its look
docs/app.js        state, the work queue, undo, parts, controls
docs/stage.js      viewport, camera, framing, snapshot
docs/load.js       opening and releasing models and art
docs/platform.js   the only file that knows browser from desktop
docs/engine/       the wrap: prepare, project, atlas, bake, surface, wraplab, wrap, glb
docs/selfcheck.js  test mode only: reopens the written file and compares it
tools/verify.mjs   the headless test matrix, tools/fixtures.mjs its awkward models
test/              engine unit tests
AUDIT.md           what each review found, what changed, what was turned down
```

## Stack and credits

Electron + [three.js](https://threejs.org/) 0.185. Display face is
[Syne](https://fonts.google.com/specimen/Syne) and text is
[Archivo](https://fonts.google.com/specimen/Archivo), both SIL Open Font License. Logo, evil eye and
blossom marks are MLow brand assets.

## Implementation notes, for whoever touches the engine next

- Deformation adjacency is built from **position**, never from the index. `mergeVertices()`
  compares every attribute, so a mesh carrying per-triangle UVs merges nothing and smoothing
  blows it into confetti.
- Read quantised attributes with `getX`..`getW`, never `getComponent` (raw ints).
- The bake encodes coverage in alpha (covered texels 0.5..1, empty 0) so dilation can tell
  them apart and the dissolve mask survives it.
- The browser pane in the Claude app can show stale frames; check state through
  `window.__mt` before trusting a screenshot.
- COLOR_0 multiplies the base colour in every glTF viewer, whatever the material says. Drop
  it from anything repainted.
- glTF's v runs down, so a tangent-space normal map without tangents needs a negative y scale.
- three's shadow pass keeps the last texture it saw. Never shrink a released picture to zero.
- After a crash macOS asks whether to reopen Electron's windows, and headless runs hang behind
  it. `tools/verify.mjs` passes `-ApplePersistenceIgnoreState YES`.
