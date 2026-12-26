// Auto mode: the sender changes grid mid-transfer; packets from all grids must add up to one file.
import assert from 'node:assert'; import { Channel, CAMERAS } from './channel.js'; import { CpuSampler } from './sampler-cpu.js'; import { drawFrame } from './pipeline.js';
import { FrameEncoder } from '../src/js/encoder.js'; import { Locator, cellPass } from '../src/js/locator.js'; import { TileDecoder } from '../src/js/decoder.js';
import { FountainDecoder } from '../src/js/fec.js'; import { crc32, rng } from '../src/js/utils.js';
const r = rng(8), data = Uint8Array.from({ length: 60000 }, () => r()), enc = new FrameEncoder(data, new Uint8Array(136), 3), fd = new FountainDecoder(data.length), ch = new Channel(CAMERAS['720p poor']), loc = new Locator(), dec = new TileDecoder();
const seq = [[4, 2, 12, 1], [6, 3, 8, 1], [6, 3, 8, 0], [9, 5, 5, 1], [12, 6, 4, 0], [4, 2, 12, 1], [9, 5, 5, 1]];
for (const [tx, ty, cell, mod] of seq) for (let i = 0; i < 2 && !fd.complete; i++) {
  const f = drawFrame(enc.next(tx, ty, mod), cell, 1920, 1080), s = new CpuSampler(ch.capture(() => f)), m = loc.locate(s);
  const res = m && dec.decode({ data: s.sample(m, cellPass(m.tx, m.ty)), cols: m.cols, rows: m.rows, tx: m.tx, ty: m.ty, mod: m.mod });
  res?.packets.forEach((p) => p.id < 0xffff00 && fd.add(p.id, p.payload));
  console.log(`sent ${tx}x${ty} mod ${mod}, saw ${m ? `${m.tx}x${m.ty} mod ${m.mod}: ${res.stats.good}/${res.stats.total}` : 'nothing'}, file ${(fd.progress * 100).toFixed(0)}%`);
}
assert(fd.complete && crc32(fd.result()) === crc32(data)); console.log('ok');
