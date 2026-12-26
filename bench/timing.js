// Which sender pacing survives a rolling shutter whose timing drifts against the screen?
// Counts tiles that show a single frame cleanly, over every phase between camera and screen.
// usage: node bench/timing.js            table of screens, cameras and pacings, in clean frames per second
const lcd = 0.004, THETA = 0.3; // THETA: share of a neighbouring frame that the error correction still absorbs, compared with full simulated images
const prim = (u) => (u <= 0 ? 0 : u - lcd * (1 - Math.exp(-u / lcd)));
/** holds: how many refreshes each frame stays, repeating. */
export function cleanRate({ holds, hz = 60, camFps, exposure, readout = 0.016, flip = false, rows = 9, secs = 5, phase = 0, theta = THETA, drift = 0.0011 }) {
  const starts = [0]; while (starts.at(-1) < secs + 1) starts.push(starts.at(-1) + holds[(starts.length - 1) % holds.length] / hz);
  const got = new Set(); let i0 = 0;
  for (let k = 0; k < secs * camFps; k++) {
    const t0 = 0.1 + phase + (k / camFps) * (1 + drift); while (starts[i0 + 1] < t0 - 0.06) i0++;
    for (let r = 0; r < rows; r++) for (let i = i0; starts[i] < t0 + 0.05; i++) {
      let worst = 1;
      for (const y of [r / rows, (r + 0.5) / rows, (r + 1) / rows]) {
        const u = t0 + (flip ? 1 - y : y) * readout - y / 60, on = (s) => (prim(u - s) - prim(u - s - exposure)) / exposure;
        worst = Math.min(worst, on(starts[i]) - on(starts[i + 1]));
      }
      if (worst >= 1 - theta) got.add(i * 100 + r);
    }
  }
  return got.size / rows / secs;
}
if (process.argv[1] === import.meta.filename) {
  const now = [3, 2, 2, 2, 2, 2, 2, 2], jobs = [[60, 30, now], [60, 60, now], [60, 60, [2]], [60, 60, [2, 1]], [60, 60, [1]], [75, 60, [2]], [90, 60, [2]], [120, 30, [5, 4, 4, 4, 4, 4, 4, 4]], [120, 60, [4]], [120, 60, [3]], [120, 60, [2]], [144, 60, [3]]];
  console.log(`clean frames/s, average (worst phase)${''.padEnd(12)}shutter runs with the screen${''.padEnd(5)}against it\nscreen, camera, refreshes per frame${''.padEnd(9)}${[4, 8, 14, 4, 8, 14].map((e) => `${e} ms`.padStart(10)).join('')}`);
  for (const [hz, camFps, holds] of jobs) {
    let line = `${hz} Hz, ${camFps} fps, ${holds}`.padEnd(44);
    for (const flip of [false, true]) for (const e of [4, 8, 14]) {
      const v = []; for (const readout of [0.016, 0.011]) for (let p = 0; p < 16; p++) v.push(cleanRate({ hz, holds, camFps, exposure: e / 1000, flip, readout, phase: p / 16 / 30, drift: 0.0002, secs: 3 }));
      line += `${(v.reduce((x, y) => x + y) / v.length).toFixed(0)} (${Math.min(...v).toFixed(0)})`.padStart(10);
    }
    console.log(line);
  }
}
