// Which way of packing bits into cells delivers the most *decoded* bytes per camera frame?
// Known geometry, still image: isolates modulation x cell size x equaliser x code rate.
import { Channel, CAMERAS } from './channel.js';
import { makeBase, LDPC } from '../src/js/ldpc.js';
import { rng, solve } from '../src/js/utils.js';
const cam = process.argv[2];
const heavy = (k) => Array.from({ length: k }, (_, i) => (i < 4 ? 6 : 3));
const codes = { '1/2': new LDPC(makeBase(12, heavy(12), 2e6)), '2/3': new LDPC(makeBase(8, heavy(16), 2e6)), '3/4': new LDPC(makeBase(6, heavy(18), 2e6)), '5/6': new LDPC(makeBase(4, Array(20).fill(3), 1e6)) };
const T = 40, DW = 1920, DH = 1080, rand = rng(42);
const PAM = [-1, -1 / 3, 1 / 3, 1];
const MODS = {
  'mono 1b': { bits: 1, lum: 1 }, 'gray4 2b': { bits: 2, pam: 1 }, 'rgb8 3b': { bits: 3, rgb: 1 },
  'luma+chroma .3 1.5b': { bits: 1.5, lc: 0.3 }, 'luma+chroma .5 1.5b': { bits: 1.5, lc: 0.5 },
};
const AX = [[1, 0, -1], [0.6, -1, 0.6]];
function run(cellPx, mod, taps) {
  const M = MODS[mod], cols = Math.floor(DW / cellPx / T) * T, rows = Math.floor(DH / cellPx / T) * T, N = cols * rows;
  const nsym = M.rgb ? 3 : M.lc ? 3 : 1;
  const sym = Array.from({ length: nsym }, () => new Float32Array(N)), img = new Uint8Array(DW * DH * 4).fill(255);
  const oX = (DW - cols * cellPx) >> 1, oY = (DH - rows * cellPx) >> 1;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const i = y * cols + x, r = rand();
    if (M.pam) sym[0][i] = PAM[r & 3]; else sym[0][i] = r & 1 ? 1 : -1;
    if (M.rgb) { sym[1][i] = r & 2 ? 1 : -1; sym[2][i] = r & 4 ? 1 : -1; }
    if (M.lc) for (const c of [1, 2]) sym[c][i] = (x & 1) || (y & 1) ? sym[c][(y & ~1) * cols + (x & ~1)] : r & (1 << c) ? 1 : -1;
    const v = [0, 1, 2].map((ch) => {
      const s = M.rgb ? sym[ch][i] : M.lc ? sym[0][i] * (1 - M.lc) + M.lc * Math.max(-1, Math.min(1, AX[0][ch] * sym[1][i] * 0.6 + AX[1][ch] * sym[2][i] * 0.6)) : sym[0][i];
      return Math.round(127.5 + 127.5 * s);
    });
    for (let a = 0; a < cellPx; a++) for (let b = 0; b < cellPx; b++) { const o = ((oY + y * cellPx + a) * DW + oX + x * cellPx + b) * 4; img[o] = v[0]; img[o + 1] = v[1]; img[o + 2] = v[2]; }
  }
  const ch = new Channel({ ...CAMERAS[cam] }), shot = ch.capture(() => img), { data, width: W, height: H } = shot;
  // sample cells (2x2 taps per cell)
  const S = [0, 1, 2].map(() => new Float32Array(N)); const q = 0.22 * cellPx;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) for (const [dx, dy] of [[-q, -q], [q, -q], [-q, q], [q, q]]) {
    const [cx, cy] = invert(ch, oX + (x + 0.5) * cellPx + dx, oY + (y + 0.5) * cellPx + dy);
    const u = Math.max(0, Math.min(W - 2, cx - 0.5)), v = Math.max(0, Math.min(H - 2, cy - 0.5)), u0 = u | 0, v0 = v | 0, a = u - u0, b = v - v0, o = (v0 * W + u0) * 4;
    for (let c = 0; c < 3; c++) S[c][y * cols + x] += ((data[o + c] * (1 - a) + data[o + 4 + c] * a) * (1 - b) + (data[o + W * 4 + c] * (1 - a) + data[o + W * 4 + 4 + c] * a) * b) / 512 - 0.125;
  }
  const est = sym.map((s, k) => {
    const half = M.lc && k > 0, step = half ? 2 : 1, R = taps >> 1;
    const F = 3 * taps * taps + 1, off = [];
    for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) off.push([i * step, j * step]);
    const feat = new Float32Array(F);
    const get = (x, y) => {
      let f = 0;
      for (const [i, j] of off) for (let c = 0; c < 3; c++) {
        let v = 0;
        for (let a = 0; a < step; a++) for (let b = 0; b < step; b++) { const xx = Math.max(0, Math.min(cols - 1, x + i + a)), yy = Math.max(0, Math.min(rows - 1, y + j + b)); v += S[c][yy * cols + xx]; }
        feat[f++] = v;
      }
      feat[f] = 1;
    };
    const A = new Float64Array(F * F), B = new Float64Array(F);
    for (let n = 0; n < 4000; n++) {
      const x = (rand() % (cols / step)) * step, y = (rand() % (rows / step)) * step; get(x, y);
      for (let a = 0; a < F; a++) { B[a] += feat[a] * s[y * cols + x]; for (let b = 0; b < F; b++) A[a * F + b] += feat[a] * feat[b]; }
    }
    for (let a = 0; a < F; a++) A[a * F + a] += 0.02;
    solve(A, B, F, 1);
    const e = new Float32Array(N);
    for (let y = 0; y < rows; y += step) for (let x = 0; x < cols; x += step) { get(x, y); let v = 0; for (let a = 0; a < F; a++) v += B[a] * feat[a]; e[y * cols + x] = v; }
    return e;
  });
  // decode: random data sent = codeword xor scrambler, so test with syndrome-free trick: llr sign-flipped by truth
  const res = {}; let gmi = 0, nb = 0;
  const streams = []; // each stream: per tile list of true-sign-corrected llr
  est.forEach((e, k) => {
    const half = M.lc && k > 0, step = half ? 2 : 1, s = sym[k], bucket = [];
    for (let ty = 0; ty < rows; ty += T) for (let tx = 0; tx < cols; tx += T) {
      let v2 = 0, a2 = 0, n = 0; const l = [];
      for (let y = ty; y < ty + T; y += step) for (let x = tx; x < tx + T; x += step) { const i = y * cols + x; a2 += e[i] * s[i]; v2 += s[i] * s[i]; n++; }
      const amp = a2 / v2; let nv = 0;
      for (let y = ty; y < ty + T; y += step) for (let x = tx; x < tx + T; x += step) { const i = y * cols + x; nv += (e[i] - amp * s[i]) ** 2; }
      nv = nv / n + 1e-4;
      for (let y = ty; y < ty + T; y += step) for (let x = tx; x < tx + T; x += step) {
        const i = y * cols + x;
        if (M.pam) {
          const d = PAM.map((p) => -((e[i] - amp * p) ** 2) / (2 * nv)), lse = (a, b) => Math.max(a, b) + Math.log1p(Math.exp(-Math.abs(a - b)));
          const hi = s[i] > 0 ? 1 : -1, inn = Math.abs(s[i]) < 0.5 ? 1 : -1;
          l.push(hi * (lse(d[2], d[3]) - lse(d[0], d[1])), inn * (lse(d[1], d[2]) - lse(d[0], d[3])));
        } else l.push(2 * amp * e[i] * s[i] / nv);
      }
      for (const v of l) { gmi += 1 - Math.log2(1 + Math.exp(-Math.max(-50, v))); nb++; }
      bucket.push(...l);
    }
    streams.push(bucket);
  });
  for (const [name, code] of Object.entries(codes)) {
    let good = 0;
    for (const l of streams) {
      const cw = Math.floor(l.length / code.n); // interleave only locally
      for (let c = 0; c < cw; c++) {
        const llr = new Int8Array(code.n);
        for (let i = 0; i < code.n; i++) llr[i] = Math.max(-127, Math.min(127, Math.round(l[c * code.n + i] * 6)));
        if (code.decode(llr, 15) >= 0) good++;
      }
    }
    res[name] = good * (code.k / 8 - 8) / 1000;
  }
  const b = Object.entries(res).sort((a, c) => c[1] - a[1])[0];
  return { cam, cell: cellPx, camPx: +(cellPx * ch.scale).toFixed(2), mod, taps, gmi: +(gmi / nb).toFixed(3), capKB: +(gmi / 8000).toFixed(1), ...Object.fromEntries(Object.entries(res).map(([k, v]) => [k, +v.toFixed(1)])), best: b[0] };
}
function invert(ch, X, Y) { // quick: homography inverse via cached local grid
  const g = 32; ch.cache ??= new Map(); const kx = Math.floor(X / g), ky = Math.floor(Y / g);
  const at = (i, j) => { const k = i * 4096 + j; let v = ch.cache.get(k); if (!v) ch.cache.set(k, v = ch.toCamera(i * g, j * g)); return v; };
  const a = X / g - kx, b = Y / g - ky, p = at(kx, ky), q = at(kx + 1, ky), r = at(kx, ky + 1), s = at(kx + 1, ky + 1);
  return [0, 1].map((i) => (p[i] * (1 - a) + q[i] * a) * (1 - b) + (r[i] * (1 - a) + s[i] * a) * b);
}
for (const cell of process.argv[3].split(',').map(Number)) for (const mod of Object.keys(MODS)) for (const taps of (process.argv[4] || '1,3').split(',').map(Number)) {
  const r = run(cell, mod, taps); console.log(Object.values(r).map((v) => String(v).padEnd(8)).join(' '));
}
