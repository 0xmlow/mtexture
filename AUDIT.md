# Audit log

Each round: what was found, what changed, what was turned down and why, and the evidence.

## Phase 0: own audit of v3.0.0

Accepted and fixed (all confirmed by running v3.0.0 or reading its source):

| Area | Fault | Now |
| --- | --- | --- |
| Projection | TRI, bake and mix fell back to BOX with no UVs (942 of 3,651 GLBs in the author's library have none) | fresh atlas per part |
| Projection | BOX picked sides from inverted normals on mirrored parts | winding follows the transform |
| Projection | CYL squeezed paintings on tall models | true proportions, seam at the back |
| Export | vertex colours tinted the painting in other viewers | COLOR_0 dropped where repainted |
| Export | impasto and kept normal maps lit upside down | normal scale follows glTF |
| Export | animated models saved mid-pose; the model vanished during export | rest pose from a clone |
| Export | KTX2 sources failed; private data leaked into extras | fixed |
| Surface | original side, cut-out and FBX map orientation ignored | respected |
| Treatment | DRAPE cords floated like hoops; DISSOLVE deleted flat-colour art | taut hull; noise tie-break |
| Files | FBX with no meshes said WRAPPED; autosave could write -3, -4 without end | clear error; one file per look |
| Memory | nothing released on model change | geometry and textures disposed |
| Security | page had full Node access | context isolation, narrow preload, CSP |
| Interface | export off screen, seven equal text buttons, no undo, focused buttons ignored Space | sticky export, picture tiles, undo, parts bar |
| Rendering | three's shadow pass uploaded a zero-size picture after a model change | released pictures keep one pixel |

Evidence: 17 engine tests; 12 models x 15 cases = 180 wraps, each written file reopened and
compared with the preview. By hand: undo, redo, part click, Space, light backdrop, phone and
small-window layouts, damaged files, batch with one bad job (exits 1).

## Round 1: IN PROGRESS, not complete

Both auditors reported (GPT-6.3 Astra and Gemini 4 Carbon, about $0.53). Code fixes are written.
Unit tests pass (19). **The verify matrix and the browser and desktop checks have not been run on
them: the disk fell under 1 GB free.** Design findings are not started. Nothing below counts as
verified yet.

Written: safe verify folders; write access separated from read access, batch writing only from a job
file, file:// limited to the app and opened folders; exports made from a fixed record; edge-on
triangles in Box, Triplanar and the atlas; bone weights and morph targets through subdivision;
per-vertex sag on rigged parts; maps on any UV set; vertex-alpha and FBX cut-outs; instanced copies;
splinter-heavy atlases; undo across models; multi-material morphing meshes; skeleton and download
release; paint reused when only the finish changes; blending in display colour; FBX maps no longer
taken for art; stronger verify checks and three new fixtures.

Turned down so far: "WrapCache leaks shapes, atlas and cord geometry" (they are copied before
drawing, so the graphics card never holds them); "GLTFExporter texture utils allocate on every save"
(only used for compressed sources).
