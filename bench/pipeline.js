// Full software chain: file -> frames -> simulated screen + camera -> locate -> decode.
// usage: node bench/pipeline.js '{"cam":"1080p good","cell":3,"mod":1,"txFps":30,"camFps":30,"n":4, ...channel options}'
import { Channel, CAMERAS } from './channel.js';
import { CpuSampler } from './sampler-cpu.js';
import { FrameEncoder, gridFor } from '../src/js/encoder.js';
import { Locator, cellPass } from '../src/js/locator.js';
import { TileDecoder } from '../src/js/decoder.js';
import { buildMeta } from '../src/js/protocol.js';
import { rng } from '../src/js/utils.js';
export function drawFrame(f, cell, W, H) {
  const d = new Uint32Array(W * H).fill(0xffffffff), s = new Uint32Array(f.px.buffer), ox = (W - f.cols * cell) >> 1, oy = (H - f.rows * cell) >> 1;
  for (let y = 0; y < f.rows * cell; y++) for (let x = 0; x < f.cols * cell; x++) d[(oy + y) * W + ox + x] = s[((y / cell) | 0) * f.cols + ((x / cell) | 0)];
  return new Uint8Array(d.buffer);
}
export function simulate(o) {
  const { cam, cell, mod = 1, txFps = 0, camFps = 30, n = 1, verbose } = o, ch = new Channel({ ...CAMERAS[cam], ...o });
  const r = rng(1), data = Uint8Array.from({ length: 300000 }, () => r());
  const enc = new FrameEncoder(data, buildMeta({ size: data.length, rawSize: data.length, crc: 1, gzip: false, name: 'x', type: '' }), 7);
  const g = gridFor(ch.dispW, ch.dispH, cell), frames = [], get = (i) => { while (frames.length <= i) frames.push(drawFrame(enc.next(g.tx, g.ty, mod), cell, ch.dispW, ch.dispH)); return frames[i]; };
  const loc = new Locator(), dec = new TileDecoder(), ids = new Set(); let locked = 0, cw = 0, iters = 0, ms = 0, lms = 0, total = 0, noise = 0;
  const jitter = o.phase ?? 0.0131;
  for (let k = 0; k < n; k++) {
    const img = ch.capture(get, 0.1 + jitter + k / camFps + (o.sweep ? (k / n) / (txFps || 30) : 0), txFps), s = new CpuSampler(img), info = {};
    let t = performance.now(); const m = loc.locate(s, info); lms += performance.now() - t;
    if (verbose) console.log(info.state, 'markers', info.markers, 'k', m?.k?.toFixed(4), m && [m.tx, m.ty], 'finders', info.finders?.length);
    if (!m) continue; locked++;
    const cells = { data: s.sample(m, cellPass(m.tx, m.ty)), cols: m.tx * 40, rows: m.ty * 40, tx: m.tx, ty: m.ty, mod: m.mod };
    t = performance.now(); const res = dec.decode(cells); ms += performance.now() - t;
    noise += res.stats.noise / n; cw += res.stats.good; total += res.stats.total; iters += res.stats.iters / Math.max(1, res.stats.tried);
    if (verbose) console.log(' good', res.stats.good, '/', res.stats.total, 'iters', (res.stats.iters / res.stats.tried).toFixed(1));
    res.packets.forEach((p) => p.id < 0xffff00 && ids.add(p.id));
  }
  return { cam, cell, camPx: +(cell * ch.scale).toFixed(2), grid: `${g.tx}x${g.ty}`, mod, txFps, camFps, locked: `${locked}/${n}`, yield: +(100 * cw / Math.max(1, total)).toFixed(0), KBps: Math.round(ids.size * 136 * camFps / n / 1000), noise: +noise.toFixed(4), it: +(iters / n).toFixed(1), decMs: Math.round(ms / n) };
}
if (process.argv[1].endsWith("pipeline.js")) console.log(JSON.stringify(simulate(JSON.parse(process.argv[2]))));
