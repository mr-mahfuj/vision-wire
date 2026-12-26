// Runs many simulated receptions in parallel processes: which grid / colour / frame rate wins?
// usage: node bench/sweep.js fps|density
import { spawn } from 'node:child_process';
const jobs = [];
if (process.argv[2] === 'fps') {
  // average over the unknown phase between screen and camera, for three ways of holding the phone
  for (const [camFps, readout, exposure] of [[30, 0.016, 0.008], [30, 0.028, 0.016], [60, 0.012, 0.005]]) for (const txFps of [15, 20, 30, 60])
    for (const rotate of [0.02, 1.59, 3.16]) jobs.push({ cam: '720p poor', cell: rotate === 1.59 ? 9 : 6, mod: 1, camFps, readout, exposure, txFps, rotate, n: 4, sweep: 1 });
} else {
  for (const [cam, cells] of [['4K good', [2, 3]], ['1080p good', [2, 3, 4]], ['1080p poor', [3, 4, 5]], ['720p poor', [4, 5, 6]], ['480p bad', [6, 8, 9]]])
    for (const cell of cells) for (const mod of [0, 1]) jobs.push({ cam, cell, mod, txFps: 30, readout: 0.02, exposure: 0.01, n: 2, sweep: 1 });
}
const rows = []; let at = 0;
const worker = async () => { while (at < jobs.length) { const j = at++; await new Promise((ok) => { const p = spawn(process.execPath, ['bench/pipeline.js', JSON.stringify(jobs[j])]); let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; }); p.on('close', () => { rows[j] = o.trim(); ok(); }); }); } };
await Promise.all(Array.from({ length: 6 }, worker));
rows.forEach((r, i) => { try { const { cam, cell, mod, txFps, rotate, camFps, exposure } = jobs[i], x = JSON.parse(r); console.log(cam.padEnd(11), `cell ${cell}px (${x.camPx} cam px)`, mod ? 'colour' : 'mono  ', `tx ${txFps} cam ${camFps} exp ${exposure * 1000}ms rot ${rotate ?? 0}`, `| locked ${x.locked} yield ${x.yield}% ${x.KBps} KB/s`); } catch { console.log(jobs[i], r.slice(0, 300)); } });
