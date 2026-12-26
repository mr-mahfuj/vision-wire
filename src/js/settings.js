// Transfer settings both devices agree on. Speed is a single number, 1 (safest) to ~8 (fastest);
// it stands for a cell size, and sender and receiver derive the same list from the sender's screen size.
import { gridFor } from './encoder.js';
import { dataTiles, MODS } from './protocol.js';
import { PAYLOAD } from './fec.js';

export const FPS = 30;
/** Screens from this refresh rate on can send faster to a 60 fps camera. */
export const FAST_HZ = 72;
/** Refreshes a frame must stay so that a 60 fps camera always gets one clean picture of it: its 17 ms between
 *  pictures plus some exposure. Changing at every refresh would be faster on paper, but can lock into a
 *  rhythm where every picture shows two frames at once (bench/timing.js). */
export const fastHold = (hz) => Math.max(1, Math.ceil(hz * 0.02 - 0.05));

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

/* ---------- what the receiver suggests ---------- */
// Measured cell noise follows  FLOOR + blur / p^5,  p = camera pixels per cell
// (fitted over simulated cameras from sharp to very soft). `blur` is what differs between cameras.
const FLOOR = 0.014, LIMIT = 0.14;
export const TYPICAL_BLUR = 20;
export const blurFrom = (noise, p) => (p < 7 ? Math.max(12.5, Math.min(250, (noise - FLOOR) * p ** 5)) : TYPICAL_BLUR);
/** Smallest cell, in camera pixels, that such a camera reads reliably. */
export const minCell = (blur) => (blur / (LIMIT - FLOOR)) ** 0.2;

/** Fastest level whose cells are still large enough. scale: camera pixels per screen pixel. */
export function suggestLevel(levels, scale, blur = TYPICAL_BLUR) {
  return levels.filter((l) => l.cellPx * scale >= minCell(blur)).pop() ?? levels[0];
}
/** The level a received grid belongs to (custom settings may lie between two). */
export function levelOf(levels, tx, ty) {
  const d = (l) => Math.abs(Math.log((l.tx * l.ty) / (tx * ty)));
  return levels.reduce((a, b) => (d(b) < d(a) ? b : a));
}
/** Coarse grid for the still setup code: easy to read, yet fine enough to judge the camera. */
export const setupGrid = (w, h) => { const l = speedLevels(w, h); return l.find((g) => g.tx * g.ty >= 12) ?? l[0]; };
