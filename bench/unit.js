// Codec self-tests without any camera: fountain overhead, LDPC, packet format.
import assert from 'node:assert';
import { FountainEncoder, FountainDecoder, PAYLOAD, innerCode } from '../src/js/fec.js';
import { rng, crc32, speedStats } from '../src/js/utils.js';
import { buildMeta, parseMeta, headerBits, parseHeader, buildInfo, parseInfo, encodeCodeword } from '../src/js/protocol.js';
import { speedLevels, defaultSpeed, fastHold } from '../src/js/settings.js';
const r = rng(3);
const make = (n) => Uint8Array.from({ length: n }, () => r());
for (const size of [1, 100, 1000, 20000, 200000, 1e6, 5e6]) {
  const trials = size > 5e5 ? 1 : 20; let used = 0, k = 0, worst = 0, ms = 0;
  for (let t = 0; t < trials; t++) {
    const data = make(size), e = new FountainEncoder(data), d = new FountainDecoder(size);
    let n = 0; const loss = 0.4, start = r() % 100000;
    const t0 = performance.now();
    for (let id = start; !d.complete; id++) { if (r() / 2 ** 32 < loss) continue; d.add(id, e.packet(id)); n++; assert(n < d.total * 2 + 200, 'never decodes'); }
    ms += performance.now() - t0;
    assert.equal(crc32(d.result()), crc32(data)); used += n; k += d.total; worst = Math.max(worst, n - d.total);
  }
  console.log(`fountain ${size} B: overhead ${((used / k - 1) * 100).toFixed(2)}% (avg +${((used - k) / trials).toFixed(1)}, worst +${worst} packets), ${(ms / trials).toFixed(0)} ms`);
}
const m = parseMeta(buildMeta({ size: 5, rawSize: 9, crc: 0xfffffff0, gzip: true, name: 'ছবি '.repeat(40) + '.jpeg', type: 'image/jpeg' }));
assert(m.name.endsWith('.jpeg') && m.type === 'image/jpeg' && m.crc === 0xfffffff0 && m.gzip && !m.name.includes('\ufffd'));
assert.deepEqual(parseHeader(headerBits(2, 15, 8, 1)), { corner: 2, tx: 15, ty: 8, mod: 1 });
const info = buildInfo(123456, 777, make(PAYLOAD)); assert.equal(parseInfo(info).id, 123456); info[50] ^= 1; assert.equal(parseInfo(info), null);
const code = innerCode();
for (let t = 0; t < 50; t++) { // packed and plain encoder agree, and the result is a valid codeword
  const inf = make(144), w = encodeCodeword(inf), bits = new Uint8Array(1536); for (let i = 0; i < 1152; i++) bits[i] = (inf[i >> 3] >> (i & 7)) & 1;
  code.encode(bits); assert(bits.every((b, i) => b === ((w[i >> 5] >>> (i & 31)) & 1))); assert.equal(code.decode(Int8Array.from(bits, (b) => (b ? -30 : 30))), 0);
}
for (const [w, h, name] of [[1920, 1080, 'laptop'], [1366, 768, 'small laptop'], [3840, 2160, '4K monitor'], [1080, 2340, 'phone'], [720, 1500, 'cheap phone'], [1536, 2048, 'tablet']]) {
  const l = speedLevels(w, h); assert(l.length >= 4 && l.length <= 10, `${name}: ${l.length} speeds`);
  l.forEach((x, i) => assert(x.speed === i + 1 && x.tx * x.cellPx * 40 <= w && x.ty * x.cellPx * 40 <= h));
  console.log(name, l.map((x) => `${x.speed}:${x.tx}x${x.ty}`).join(' '), '| default', defaultSpeed(l, w, h));
}
{ // 10 s: slow start, 100 B/s, 300 B/s for a second, a two second pause
  const log = []; for (let t = 50; t < 10000; t += 100) if (t < 6000 || t > 8000) log.push([5000 + t, t < 1000 ? 1 : t > 3000 && t < 4000 ? 30 : 10]);
  const s = speedStats(log, 5000, 15000); assert.deepStrictEqual([s.windows.length, s.max, s.min, s.paused], [10, 300, 100, 2]);
  const one = speedStats([[10, 500]], 0, 100); assert(one.windows.length === 1 && one.max === 5000 && one.paused === 0);
  const none = speedStats([], 5, 5); assert(none.max === 0 && none.min === 0);
}
assert.deepStrictEqual([60, 75, 90, 120, 144, 165].map(fastHold), [2, 2, 2, 3, 3, 4]);
for (const gzip of [false, true]) for (const fast of [false, true]) { const m = parseMeta(buildMeta({ size: 5, rawSize: 9, crc: 1, gzip, fast, name: 'a.txt', type: '', w: 100, h: 200 })); assert(m.gzip === gzip && m.fast === fast && m.w === 100 && m.name === 'a.txt'); }
console.log('ok');
