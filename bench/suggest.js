// Is the suggested Speed right? Each camera films the setup code, gets a suggestion, then films a transfer at
// that Speed and at the next one up.
import { spawn } from 'node:child_process';
import { CAMERAS } from './channel.js'; import { simulate } from './pipeline.js';
import { speedLevels, setupGrid, suggestLevel, blurFrom, cameraScale, topRate } from '../src/js/settings.js';
if (process.argv[2]) {
  const o = JSON.parse(process.argv[2]), c = CAMERAS[o.cam], W = 1920, H = 1080, levels = speedLevels(W, H), g = setupGrid(W, H);
  const s = simulate({ ...o, cell: g.cellPx, n: 1 }), blur = blurFrom(s.noise, s.camPx), pick = suggestLevel(levels, cameraScale(c.W, c.H, W, H), blur), up = levels[pick.speed];
  const run = (l) => simulate({ ...o, cell: l.cellPx, n: 1, fill: 0.88 }).yield;
  console.log(`${o.cam.padEnd(11)} blur ${String(o.blur ?? c.blur).padEnd(4)} noise ${s.noise} at ${s.camPx} px -> Speed ${pick.speed} (${pick.tx}x${pick.ty}, up to ${Math.round(topRate(pick) / 1000)} KB/s): decodes ${run(pick)}%${up ? `, Speed ${up.speed} would decode ${run(up)}%` : ''}`);
} else {
  const jobs = [{ cam: '4K good' }, { cam: '1080p good' }, { cam: '1080p poor' }, { cam: '1080p poor', blur: 1.8 }, { cam: '720p poor' }, { cam: '720p poor', blur: 1.6 }, { cam: '480p bad' }];
  await Promise.all(jobs.map((j) => new Promise((ok) => spawn(process.execPath, [import.meta.filename, JSON.stringify(j)], { stdio: 'inherit' }).on('exit', ok))));
}
