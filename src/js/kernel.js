// WebAssembly SIMD versions of the two hot loops, assembled here at start-up so that the
// project needs no compiler or build step. Browsers without SIMD use the plain JS paths.
//   eq()          3x3x3 colour equaliser for one tile, 8 cells at a time
//   ldpc(iters)   LDPC decoder, 16 check rows at a time; returns iterations or -1
import { Z } from './ldpc.js';

const u = (n) => { const o = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; o.push(b); } while (n); return o; };
const s = (n) => { const o = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) { o.push(b); return o; } o.push(b | 128); } };
const vec = (items) => [...u(items.length), ...items.flat()];
const get = (i) => [0x20, ...u(i)], set = (i) => [0x21, ...u(i)], tee = (i) => [0x22, ...u(i)], i32 = (n) => [0x41, ...s(n)];
const op = (n, ...rest) => [0xfd, ...u(n), ...rest];
const load = (off) => op(0, 0, ...u(off)), store = (off) => op(11, 0, ...u(off));
const V = { splat16: op(16), xor: op(81), or: op(80), sel: op(82), eq8: op(35), abs8: op(0x60), mask8: op(0x64), shrS8: op(0x6c), shrU8: op(0x6d),
  addS8: op(0x6f), sub8: op(0x71), subS8: op(0x72), minU8: op(0x77), maxU8: op(0x79), q15: op(0x82), addS16: op(0x8f) };
const zero = op(12, ...Array(16).fill(0)), ones = op(12, ...Array(16).fill(127));
const ADD = 0x6a, BLOCK = [0x02, 0x40], LOOP = [0x03, 0x40], END = 0x0b, BR_IF = 0x0d;

// memory map (bytes)
export const MEM = { stride: 48, planar: 0x1000, planeBytes: 48 * 42 * 2, weights: 0x100, out: 0x5000, L: 0x8000, R: 0x10000 };

function build(base) {
  /* ---- eq: locals 0 src, 1 dst, 2 x, 3 y, 4 acc, 5.. weights, 32 bias ---- */
  const eq = [];
  for (let p = 0; p < 3; p++) {
    for (let k = 0; k < 28; k++) eq.push(...i32(0), 0x2e, 1, ...u(MEM.weights + (p * 28 + k) * 2), ...V.splat16, ...set(5 + k));
    eq.push(...i32(MEM.planar + (MEM.stride + 1) * 2), ...set(0), ...i32(MEM.out + p * 3200), ...set(1), ...i32(40), ...set(3), ...LOOP, ...i32(5), ...set(2), ...LOOP, ...get(32));
    // neighbour offsets are relative to src - (stride + 1) * 2, so they are never negative
    for (let k = 0; k < 27; k++) {
      const c = k % 3, n = (k / 3) | 0, dx = n % 3, dy = (n / 3) | 0;
      eq.push(...get(0), ...i32(-(MEM.stride + 1) * 2), ADD, ...load(c * MEM.planeBytes + (dy * MEM.stride + dx) * 2), ...get(5 + k), ...V.q15, ...V.addS16);
    }
    eq.push(...set(4), ...get(1), ...get(4), ...store(0), ...get(0), ...i32(16), ADD, ...set(0), ...get(1), ...i32(16), ADD, ...set(1),
      ...get(2), ...i32(-1), ADD, ...tee(2), BR_IF, 0, END, ...get(0), ...i32((MEM.stride - 40) * 2), ADD, ...set(0), ...get(3), ...i32(-1), ADD, ...tee(3), BR_IF, 0, END);
  }
  eq.push(END);
  const eqBody = [...vec([[4, 0x7f], [29, 0x7b]]), ...eq];

  /* ---- ldpc: param 0 iters; locals 1 count, 2 m1, 3 m2, 4 sign, 5 q, 6 a, 7 bad ---- */
  // Every circulant column is stored 4 times in a row (256 bytes); a rotated read is then
  // one unaligned load.
  const layers = base.map((row) => [...row].map((sh, c) => [c, sh]).filter((e) => e[1] >= 0));
  const check = [...i32(0), ...set(8), ...zero, ...set(7)];
  for (const lay of layers) for (let g = 0; g < Z; g += 16) {
    check.push(...get(7));
    lay.forEach(([c, sh], i) => check.push(...i32(0), ...load(MEM.L + c * 256 + 64 + sh + g), ...(i ? V.xor : [])));
    check.push(...V.or, ...set(7));
  }
  check.push(...get(7), ...V.mask8, 0x45); // eqz -> 1 when every parity check holds
  const code = [...BLOCK, ...LOOP, ...check, 0x04, 0x40, ...get(1), 0x0f, END,
    ...get(1), ...get(0), 0x46, BR_IF, 1, ...get(1), ...i32(1), ADD, ...set(1)];
  let e0 = 0;
  for (const lay of layers) {
    for (let g = 0; g < Z; g += 16) {
      code.push(...ones, ...tee(2), ...set(3), ...zero, ...set(4));
      lay.forEach(([c, sh], i) => {
        code.push(...i32(0), ...load(MEM.L + c * 256 + 64 + sh + g), ...i32(0), ...load(MEM.R + (e0 + i) * Z + g), ...V.subS8, ...tee(9 + i),
          ...get(4), ...V.xor, ...set(4), ...get(9 + i), ...V.abs8, ...tee(6), ...get(2), ...V.maxU8, ...get(3), ...V.minU8, ...set(3), ...get(2), ...get(6), ...V.minU8, ...set(2));
      });
      // normalise: x * 13/16
      const norm = (r, d) => [...get(r), ...get(r), ...i32(3), ...V.shrU8, ...V.sub8, ...get(r), ...i32(4), ...V.shrU8, ...V.sub8, ...set(d)];
      code.push(...norm(2, 5), ...norm(3, 3));
      lay.forEach(([c, sh], i) => {
        const o = MEM.L + c * 256 + sh + g;
        code.push(...get(3), ...get(5), ...get(9 + i), ...V.abs8, ...ones, ...V.minU8, ...get(2), ...V.eq8, ...V.sel,
          ...get(9 + i), ...get(4), ...V.xor, ...i32(7), ...V.shrS8, ...tee(6), ...V.xor, ...get(6), ...V.sub8, ...set(6),
          ...i32(0), ...get(6), ...store(MEM.R + (e0 + i) * Z + g), ...get(9 + i), ...get(6), ...V.addS8, ...set(6),
          ...i32(0), ...get(6), ...store(o), ...i32(0), ...get(6), ...store(o + 64), ...i32(0), ...get(6), ...store(o + 128));
      });
    }
    e0 += lay.length;
  }
  code.push(0x0c, 0, END, END, ...i32(-1), END);
  const ldBody = [...vec([[1, 0x7f], [6, 0x7b], [1, 0x7f], [24, 0x7b]]), ...code];

  const sec = (id, b) => [id, ...u(b.length), ...b], name = (t) => [...u(t.length), ...[...t].map((c) => c.charCodeAt(0))], sized = (b) => [...u(b.length), ...b];
  return Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...sec(1, vec([[0x60, 0, 0], [0x60, 1, 0x7f, 1, 0x7f]])), ...sec(3, vec([[0], [1]])), ...sec(5, vec([[0, 2]])),
    ...sec(7, vec([[...name('m'), 2, 0], [...name('eq'), 0, 0], [...name('ldpc'), 0, 1]])), ...sec(10, vec([sized(eqBody), sized(ldBody)]))]);
}

export function makeKernel(base) {
  try {
    const { m, eq, ldpc } = new WebAssembly.Instance(new WebAssembly.Module(build(base))).exports, b = m.buffer;
    const L = new Int8Array(b, MEM.L, 24 * 256), R = new Int8Array(b, MEM.R, 0x4000);
    const bits = new Int8Array(24 * Z);
    return {
      planar: new Int16Array(b, MEM.planar, MEM.planeBytes / 2 * 3), weights: new Int16Array(b, MEM.weights, 84), out: new Int16Array(b, MEM.out, 4800), eq,
      /** llr: Int8Array(1536), |llr| <= ~31. Afterwards `L` holds the decoded values (negative = 1). */
      L: bits,
      decode(llr, iters) {
        for (let c = 0; c < 24; c++) { const v = llr.subarray(c * Z, c * Z + Z); L.set(v, c * 256 + 64); L.set(v, c * 256 + 128); }
        R.fill(0);
        const it = ldpc(iters);
        if (it >= 0) for (let c = 0; c < 24; c++) bits.set(L.subarray(c * 256 + 64, c * 256 + 128), c * Z);
        return it;
      },
    };
  } catch (e) { return null; }
}
export const kernelError = (base) => { try { new WebAssembly.Module(build(base)); return null; } catch (e) { return e.message; } };
