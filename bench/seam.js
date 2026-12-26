// Frame pacing: does an occasional one-refresh hold ("slip") beat a slower or a plain 30 fps sender?
import { simulate } from './pipeline.js'; import { fork } from 'node:child_process';
if (process.argv[2]) { const j = JSON.parse(process.argv[2]); let sum = 0, min = 1e9; for (const phase of [0.004, 0.0205]) { const r = simulate({ ...j, phase }); sum += r.KBps / 2; min = Math.min(min, r.KBps); } process.send([sum, min]); }
else {
  const jobs = []; for (const exposure of [0.005, 0.01, 0.016]) for (const [txFps, slip] of [[30, 0], [30, 5], [20, 0], [15, 0]]) jobs.push({ cam: '480p bad', cell: 8, txFps, slip, exposure, readout: 0.022, n: 10 });
  const out = []; let at = 0; const run = async () => { while (at < jobs.length) { const i = at++; await new Promise((ok) => fork(import.meta.filename, [JSON.stringify(jobs[i])]).on('message', (m) => { out[i] = m; }).on('exit', ok)); } };
  await Promise.all(Array.from({ length: 6 }, run));
  const show = (j, i) => console.log(`exposure ${j.exposure * 1000} ms, sender ${j.txFps} fps${j.slip ? ' + slip' : ''}: average ${Math.round(out[i][0])} KB/s, worst phase ${out[i][1]} KB/s`);
  jobs.forEach(show);
}
