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
