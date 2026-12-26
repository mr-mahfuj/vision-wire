// Transfer settings both devices agree on. Speed is a single number, 1 (safest) to ~8 (fastest);
// it stands for a cell size, and sender and receiver derive the same list from the sender's screen size.
import { gridFor } from './encoder.js';
import { dataTiles, MODS } from './protocol.js';
import { PAYLOAD } from './fec.js';

export const FPS = 30;

/** [{ speed, cellPx, tx, ty }] for a screen of w x h device pixels, slowest first. */
export function speedLevels(w, h) {
  const out = [];
  for (let cellPx = 60; cellPx >= 2; cellPx--) {
    const g = gridFor(w, h, cellPx), tiles = g.tx * g.ty, last = out[out.length - 1];
    if (g.tx < 2 || g.ty < 2 || tiles < 8 || tiles > 420) continue;
    if (last && tiles < 1.35 * last.tx * last.ty) continue; // every step must be worth taking
    out.push({ speed: out.length + 1, ...g });
  }
  return out;
}

/** Used until someone chooses otherwise: comfortable for a 720p camera, so for nearly every phone. */
export const defaultSpeed = (levels, w, h) => (levels.filter((l) => l.cellPx * cameraScale(1280, 720, w, h) >= 2.8).pop() ?? levels[0])?.speed;

/** Camera pixels per screen pixel when the screen nearly fills the picture, both held the same way round. */
export function cameraScale(camW, camH, w, h, fill = 0.88) {
  return fill * Math.min(Math.max(camW, camH) / Math.max(w, h), Math.min(camW, camH) / Math.min(w, h));
}

/** Best case bytes per second. */
export const topRate = (grid, mod = 1, fps = FPS) => Math.max(0, dataTiles(grid.tx, grid.ty)) * MODS[mod].planes * PAYLOAD * fps;
