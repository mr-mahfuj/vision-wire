// One sampled frame (one RGBA pixel per cell) -> verified packets. Runs inside a worker.
import { solve } from './utils.js';
import { newInnerCode, innerCode } from './fec.js';
import { makeKernel, MEM } from './kernel.js';
import { T, MARK, MARK0, N_CODE, INFO, DATA_CELLS, PILOT_CELLS, MODS, knownCells, isCorner, scrambleBit, parseInfo } from './protocol.js';

/** For bit i of codeword p: which equalised value, which reliability patch, which sign. */
function bitMap(planes) {
  const cell = new Uint16Array(planes * N_CODE), rel = new Uint8Array(planes * N_CODE), sign = new Int8Array(planes * N_CODE);
  for (let p = 0, q = 0; p < planes; p++) for (let i = 0; i < N_CODE; i++, q++) {
    const c = DATA_CELLS[i], ch = planes === 1 ? 0 : (p + i) % 3, y = (c / T) | 0, x = c - y * T;
    cell[q] = ch * 1600 + c; rel[q] = ch * 25 + (y >> 3) * 5 + (x >> 3); sign[q] = scrambleBit(p, i) ? 1 : -1; // bit 1 = bright
  }
  return { cell, rel, sign };
}
const MAP1 = bitMap(1), MAP3 = bitMap(3);

const F = 28; // 3x3 neighbourhood * RGB + bias
export class TileDecoder {
  constructor(opts = {}) {
    this.code = newInnerCode(); this.kernel = opts.kernel === false ? null : makeKernel(innerCode().base);
    this.maxIter = opts.maxIter ?? (this.kernel ? 24 : 14); this.adapt = opts.adapt ?? true;
    this.reset(-1);
  }
  reset(mod) { this.mod = mod; this.A = new Float64Array(F * F); this.B = new Float64Array(F * 3); this.W = null; }

  /**
   * Learned colour equaliser. It predicts the true colour of a cell from the 3x3 cells around it
   * in all three channels, trained on cells whose colour is known. One least-squares fit undoes
   * lens blur, 4:2:0 chroma smearing, white balance and screen/camera colour differences.
   */
  learn(cells, tile, list, target) {
    const { A, B } = this, { data, cols, rows } = cells, f = new Float32Array(F);
    for (let n = 0; n < list.length; n++) {
      const x = tile.x * T + (list[n] % T), y = tile.y * T + ((list[n] / T) | 0);
      let q = 0;
      for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) {
        const o = (Math.min(rows - 1, Math.max(0, y + j)) * cols + Math.min(cols - 1, Math.max(0, x + i))) * 4;
        for (let c = 0; c < 3; c++) f[q++] = (data[o + c] - tile.mean[c]) * tile.inv[c];
      }
      f[27] = 1;
      for (let a = 0; a < F; a++) {
        const v = f[a];
        for (let b = a; b < F; b++) A[a * F + b] += v * f[b];
        for (let c = 0; c < 3; c++) B[a * 3 + c] += v * target[n * 3 + c];
      }
    }
  }
  fit() {
    const M = new Float64Array(F * F), R = Float64Array.from(this.B), n = this.A[F * F - 1];
    for (let a = 0; a < F; a++) for (let b = a; b < F; b++) M[a * F + b] = M[b * F + a] = this.A[a * F + b];
    for (let a = 0; a < F; a++) M[a * F + a] += 0.004 * n + 0.5;
    if (solve(M, R, F, 3)) this.W = Float32Array.from(R);
  }

  decode(cells) { // { data, cols, rows, tx, ty, mod }
    const { tx, ty, mod, data, cols } = cells, planes = MODS[mod].planes;
    if (mod !== this.mod) this.reset(mod);
    for (let i = 0; i < this.A.length; i++) this.A[i] *= 0.6;
    for (let i = 0; i < this.B.length; i++) this.B[i] *= 0.6;
    const tiles = [];
    for (let y = 0; y < ty; y++) for (let x = 0; x < tx; x++) {
      if (isCorner(x, y, tx, ty)) continue;
      const mean = [0, 0, 0], sq = [0, 0, 0];
      for (let j = 0; j < T; j += 2) for (let i = (j >> 1) & 1; i < T; i += 2) {
        const o = ((y * T + j) * cols + x * T + i) * 4;
        for (let c = 0; c < 3; c++) { const v = data[o + c]; mean[c] += v; sq[c] += v * v; }
      }
      const n = T * T / 4, inv = [0, 0, 0]; let sd = 0;
      for (let c = 0; c < 3; c++) { mean[c] /= n; const s = Math.sqrt(Math.max(0, sq[c] / n - mean[c] ** 2)); inv[c] = 1 / Math.max(4, s); sd += s; }
      tiles.push({ x, y, mean, inv, sd, good: 0, done: 0 });
    }
    const usable = tiles.filter((t) => t.sd > 12), step = Math.max(1, Math.floor(usable.length / 45));
    usable.forEach((t, n) => { if (n % step === 0) this.learnKnown(cells, t, planes); });
    const nth = Math.max(1, Math.floor(usable.length / 24)); usable.forEach((t, n) => { t.keep = n % nth === 0; });
    this.fit();
    const packets = [], stats = { iters: 0, tried: 0, good: 0, total: tiles.length * planes, noise: 0, clean: 0 };
    let good = 0; for (const t of usable) good += this.tile(cells, t, planes, packets, stats);
    // decision feedback: decoded tiles are thousands of extra known cells; retry failures with them
    if (this.adapt && good >= 3) {
      const src = usable.filter((t) => t.truth), every = Math.max(1, Math.floor(src.length / 8));
      src.forEach((t, n) => { if (n % every === 0) this.learnTruth(cells, t, planes); });
      if (good < 0.9 * usable.length * planes) {
        this.fit();
        for (const t of usable) if (t.done !== (1 << planes) - 1) this.tile(cells, t, planes, packets, stats);
      }
    }
    stats.good = packets.length; stats.noise = stats.clean ? stats.noise / stats.clean : 1; // cell noise, 0 = perfect
    return { packets, stats };
  }
  learnKnown(cells, t, planes) {
    const { mark, pilots } = knownCells(t.x, t.y), list = [], tgt = [];
    for (let i = 0; i < mark.length; i++) { list.push((MARK0 + ((i / MARK) | 0)) * T + MARK0 + (i % MARK)); tgt.push(mark[i], mark[i], mark[i]); }
    PILOT_CELLS.forEach((p, i) => { const v = planes === 1 ? (pilots[i] & 1) * 7 : pilots[i]; list.push(p); tgt.push(v & 1 ? 1 : -1, v & 2 ? 1 : -1, v & 4 ? 1 : -1); });
    this.learn(cells, t, list, tgt);
  }
  learnTruth(cells, t, planes) {
    const N = 200, list = new Uint16Array(N), tgt = new Int8Array(N * 3);
    const at = (this.phase = ((this.phase ?? 0) + 251) % (N_CODE - N));
    for (let n = 0; n < N; n++) {
      const i = at + n; list[n] = DATA_CELLS[i];
      for (let p = 0; p < 3; p++) tgt[n * 3 + (planes === 1 ? p : (p + i) % 3)] = t.truth[(planes === 1 ? 0 : p) * N_CODE + i] ? 1 : -1;
    }
    this.learn(cells, t, list, tgt);
  }

  equaliseJs(cells, t, planes) {
    const { data, cols, rows } = cells, { W } = this, out = (this.out ??= new Float32Array(T * T * 3));
    const nb = [], w = new Float32Array(27 * 3), bias = [0, 0, 0];
    for (let c = 0; c < 3; c++) bias[c] = W[27 * 3 + c];
    let q = 0;
    for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) for (let c = 0; c < 3; c++, q++) {
      nb.push((j * cols + i) * 4 + c);
      for (let p = 0; p < 3; p++) { w[p * 27 + q] = W[q * 3 + p] * t.inv[c]; bias[p] -= W[q * 3 + p] * t.inv[c] * t.mean[c]; }
    }
    const N = Int32Array.from(nb), max = data.length;
    for (let p = 0; p < planes; p++) {
      const wo = p * 27, b = bias[p];
      for (let y = 0; y < T; y++) {
        const gy = t.y * T + y, edgeY = gy === 0 || gy === rows - 1;
        for (let x = 0; x < T; x++) {
          const o = (gy * cols + t.x * T + x) * 4; let v = b;
          if (!edgeY) for (let k = 0; k < 27; k++) v += w[wo + k] * data[Math.max(0, o + N[k])];
          else for (let k = 0; k < 27; k++) { let a = o + N[k]; if (a < 0 || a >= max) a = o + (k % 3); v += w[wo + k] * data[a]; }
          out[p * 1600 + y * T + x] = v;
        }
      }
    }
    return out;
  }

  /** Same arithmetic in 16-bit fixed point: inputs and weights Q12, result Q9. */
  equaliseSimd(cells, t) {
    const { data, cols, rows } = cells, { planar, weights, out, eq } = this.kernel, W = this.W;
    const lut = (this.lut ??= [new Int16Array(256), new Int16Array(256), new Int16Array(256)]), S = MEM.stride, P = MEM.planeBytes / 2;
    for (let c = 0; c < 3; c++) for (let v = 0; v < 256; v++) lut[c][v] = Math.max(-32767, Math.min(32767, (v - t.mean[c]) * t.inv[c] * 4096));
    const [r, g, b] = lut, x0 = t.x * T - 1, y0 = t.y * T - 1;
    for (let y = 0; y < T + 2; y++) {
      const row = Math.min(rows - 1, Math.max(0, y0 + y)) * cols;
      for (let x = 0; x < T + 2; x++) {
        const o = (row + Math.min(cols - 1, Math.max(0, x0 + x))) * 4, q = y * S + x;
        planar[q] = r[data[o]]; planar[P + q] = g[data[o + 1]]; planar[2 * P + q] = b[data[o + 2]];
      }
    }
    for (let p = 0; p < 3; p++) for (let k = 0; k < F; k++) weights[p * F + k] = Math.max(-32767, Math.min(32767, Math.round(W[k * 3 + p] * (k === 27 ? 512 : 4096))));
    eq();
    return out;
  }

  tile(cells, t, planes, packets, stats) {
    const kn = this.kernel, code = kn ?? this.code, out = kn ? this.equaliseSimd(cells, t) : this.equaliseJs(cells, t, planes);
    const one = kn ? 512 : 1, gain = (kn ? 2.5 : 6) / one, lim = kn ? 31 : 127, floor = 0.004 * one * one;
    // reliability in 8x8 cell patches: glare or a rolling-shutter seam only costs its own patch
    const rel = (this.rel ??= new Int32Array(75));
    let sum = 0, noise = 0;
    for (let p = 0; p < planes; p++) for (let g = 0; g < 25; g++) {
      let at = p * 1600 + ((g / 5) | 0) * 8 * T + (g % 5) * 8, a = 0, s = 0;
      for (let y = 0; y < 8; y++, at += T - 8) for (let x = 0; x < 8; x++, at++) { const v = out[at]; a += v < 0 ? -v : v; s += v * v; }
      a /= 64; const r = (a * one) / Math.max(floor, s / 64 - a * a);
      rel[p * 25 + g] = r * gain * 4096; sum += Math.min(r, 20); noise += (s / 64 - a * a) / (a * a);
    }
    if (sum / (25 * planes) < 2.2) return 0; // hopeless, do not waste time on it
    const llr = (this.llr ??= new Int8Array(N_CODE)), map = planes === 1 ? MAP1 : MAP3; let good = 0;
    for (let p = 0; p < planes; p++) {
      if ((t.done >> p) & 1) continue;
      for (let i = 0, q = p * N_CODE; i < N_CODE; i++, q++) {
        const v = (out[map.cell[q]] * rel[map.rel[q]] * map.sign[q]) / 4096;
        llr[i] = v > lim ? lim : v < -lim ? -lim : v;
      }
      stats.tried++;
      const it = code.decode(llr, this.maxIter); stats.iters += it < 0 ? this.maxIter : it;
      if (it < 0) continue;
      const info = new Uint8Array(INFO), L = code.L;
      for (let i = 0; i < INFO * 8; i++) if (L[i] < 0) info[i >> 3] |= 1 << (i & 7);
      const pk = parseInfo(info);
      if (!pk) continue;
      t.done |= 1 << p; t.good++; good++; packets.push(pk);
      if (!t.keep) continue;
      t.bits ??= new Uint8Array(N_CODE * 3);
      for (let i = 0; i < N_CODE; i++) t.bits[p * N_CODE + i] = (L[i] < 0 ? 1 : 0) ^ scrambleBit(p, i);
      if (t.done === (1 << planes) - 1) t.truth = t.bits;
    }
    if (good === planes) { stats.noise += noise / (25 * planes); stats.clean++; }
    return good;
  }
}
