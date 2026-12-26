// Decoder CPU cost per frame once warmed up, on a hard frame (seams) and an easy one.
import fs from 'node:fs';
import { Channel, CAMERAS } from './channel.js';
import { CpuSampler } from './sampler-cpu.js';
import { FrameEncoder, gridFor } from '../src/js/encoder.js';
import { Locator, cellPass, findFinders } from '../src/js/locator.js';
import { TileDecoder } from '../src/js/decoder.js';
import { drawFrame } from './pipeline.js';
const enc = new FrameEncoder(new Uint8Array(200000).map((_, i) => (i * i) >> 3), new Uint8Array(136), 1), g = gridFor(1920, 1080, 3);
const fr = [0, 1, 2, 3, 4, 5, 6].map(() => drawFrame(enc.next(g.tx, g.ty, 1), 3, 1920, 1080));
for (const [name, o, tx] of [['easy', {}, 0], ['seam', { rotate: 3.14 }, 30]]) {
  const s = new CpuSampler(new Channel({ ...CAMERAS['1080p good'], ...o }).capture((i) => fr[Math.min(6, i)], 0.105, tx));
  const m = new Locator().locate(s), cells = { data: s.sample(m, cellPass(m.tx, m.ty)), cols: m.tx * 40, rows: m.ty * 40, tx: m.tx, ty: m.ty, mod: m.mod };
  fs.writeFileSync(`${process.env.OUT ?? '/dev'}/${process.env.OUT ? name + '.rgba' : 'null'}`, cells.data);
  for (const kernel of [undefined, false]) {
  const d = new TileDecoder({ kernel }); let r; for (let i = 0; i < 15; i++) r = d.decode(cells);
  const t = performance.now(); for (let i = 0; i < 15; i++) r = d.decode(cells);
  const L = s.luma(); const t2 = performance.now(); for (let i = 0; i < 20; i++) findFinders(L);
  console.log(kernel === false ? 'js  ' : 'wasm', name, 'decode ms/frame', ((t2 - t) / 15).toFixed(1), 'good', r.stats.good, '/', r.stats.total, 'findFinders ms', ((performance.now() - t2) / 20).toFixed(1));
}}
