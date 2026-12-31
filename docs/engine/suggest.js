// suggest.js — which projection to start with. The first wrap decides whether someone
// trusts the tool, and NATIVE, the old default, usually cuts a painting to confetti.
import { modelFrame } from './project.js';
import { worldPositions } from './mesh.js';

export function suggestMode(root) {
  const parts = [];
  root.traverse(o => { if (o.isMesh) parts.push({ P: worldPositions(o, o.geometry), ix: o.geometry.index.array }); });
  const frame = modelFrame(parts.map(p => p.P)), s = [frame.size.x, frame.size.y, frame.size.z].sort((a, b) => a - b);
  if (s[0] / s[2] < 0.05) return { frame, mode: 'planar' }; // a sheet, a sign, a board
  // how much of the surface faces straight along an axis?
  let square = 0, total = 0;
  const count = parts.reduce((a, p) => a + p.ix.length / 3, 0), step = Math.max(1, Math.floor(count / 40000)) * 3;
  for (const { P, ix } of parts) for (let i = 0; i + 2 < ix.length; i += step) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const x1 = P[b] - P[a], y1 = P[b + 1] - P[a + 1], z1 = P[b + 2] - P[a + 2], x2 = P[c] - P[a], y2 = P[c + 1] - P[a + 1], z2 = P[c + 2] - P[a + 2];
    const nx = y1 * z2 - z1 * y2, ny = z1 * x2 - x1 * z2, nz = x1 * y2 - y1 * x2, L = Math.hypot(nx, ny, nz);
    total += L;
    if (Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz)) > 0.985 * L) square += L;
  }
  // flat-sided things keep crisp sides; anything rounder gets blended ones. Blending bakes
  // a texture per part, so a model in hundreds of pieces stays with BOX.
  return { frame, mode: square / (total || 1) > 0.45 || parts.length > 120 ? 'box' : 'triplanar' };
}
