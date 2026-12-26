// Simulated screen -> lens -> sensor -> ISP -> browser channel.
import { rng, solve } from '../src/js/utils.js';
const LIN = new Float32Array(256).map((_, i) => (i / 255) ** 2.2);

export const CAMERAS = {
  // name: resolution, optical+demosaic blur (px), full-well electrons (noise), radial distortion
  '4K good':   { W: 3840, H: 2160, blur: 1.1, well: 2500, k1: 0.02 },
  '1080p good':{ W: 1920, H: 1080, blur: 0.65, well: 5000, k1: 0.02 },
  '1080p poor':{ W: 1920, H: 1080, blur: 1.0, well: 1500, k1: 0.04 },
  '720p poor': { W: 1280, H: 720, blur: 0.8, well: 1200, k1: 0.04 },
  '480p bad':  { W: 640, H: 480, blur: 0.8, well: 900, k1: 0.05 },
};

export class Channel {
  constructor(o) {
    Object.assign(this, { dispW: 1920, dispH: 1080, fill: 0.92, rotate: 0.02, tiltX: 0.04, tiltY: 0.03, seed: 1,
      gain: 1.05, wb: [1.06, 1, 0.9], xtalk: 0.08, ambient: 0.03, chroma420: true, readout: 0.016, exposure: 1 / 100,
      lcd: 0.004, scan: 1 / 60 }, o);
    const { W, H, dispW, dispH } = this;
    // screen corners in camera pixels: scaled to fill the view, rotated, with perspective
    const swap = Math.abs(Math.sin(this.rotate)) > 0.7;
    const bw = swap ? dispH : dispW, bh = swap ? dispW : dispH;
    const s = Math.min(W / bw, H / bh) * this.fill;
    const c = Math.cos(this.rotate), n = Math.sin(this.rotate);
    const P = [[0, 0], [dispW, 0], [dispW, dispH], [0, dispH]].map(([x, y]) => {
      const u = (x - dispW / 2) * s, v = (y - dispH / 2) * s;
      const X = c * u - n * v, Y = n * u + c * v;
      const w = 1 + this.tiltX * X / (W / 2) + this.tiltY * Y / (H / 2);
      return [X / w + W / 2, Y / w + H / 2];
    });
    this.corners = P; this.scale = s;
    const A = [], B = [];
    [[0, 0], [dispW, 0], [dispW, dispH], [0, dispH]].forEach(([X, Y], i) => {
      const [x, y] = P[i];
      A.push(x, y, 1, 0, 0, 0, -x * X, -y * X, 0, 0, 0, x, y, 1, -x * Y, -y * Y); B.push(X, Y);
    });
    solve(A, B, 8, 1); this.h = B;
    this.rand = rng(this.seed * 977 + 13);
    this.gauss = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) {
      const u = (this.rand() + 0.5) / 2 ** 32, v = this.rand() / 2 ** 32;
      this.gauss[i] = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }
  }
  /** camera pixel -> display pixel (true geometry, incl. lens distortion) */
  toDisplay(px, py) {
    const { W, H, h, k1 } = this;
    const nx = (px - W / 2) / (W / 2), ny = (py - H / 2) / (W / 2), f = 1 + k1 * (nx * nx + ny * ny);
    const x = (px - W / 2) * f + W / 2, y = (py - H / 2) * f + H / 2;
    const w = h[6] * x + h[7] * y + 1;
    return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
  }
  toCamera(X, Y) { // Newton-free fixed point inverse
    let x = this.W / 2, y = this.H / 2;
    for (let i = 0; i < 12; i++) {
      const [a, b] = this.toDisplay(x, y), e = 0.5;
      const [ax, bx] = this.toDisplay(x + e, y), [ay, by] = this.toDisplay(x, y + e);
      const j11 = (ax - a) / e, j21 = (bx - b) / e, j12 = (ay - a) / e, j22 = (by - b) / e;
      const d = j11 * j22 - j12 * j21, ex = X - a, ey = Y - b;
      x += (j22 * ex - j12 * ey) / d; y += (-j21 * ex + j11 * ey) / d;
    }
    return [x, y];
  }
  /**
   * frames(i) -> Uint8 RGBA display image number i (shown from i/txFps on).
   * t0 = time the first sensor row starts reading. Omit txFps for a still image.
   */
  capture(frames, t0 = 0, txFps = 0) {
    const { W, H, dispW, dispH, ambient, gain, wb, xtalk } = this;
    const lin = new Float32Array(W * H * 3);
    const { readout, exposure, lcd, scan } = this;
    // light from the "new" frame, averaged over exposure, u seconds after the switch (end of exposure)
    const prim = (u) => (u <= 0 ? 0 : u - lcd * (1 - Math.exp(-u / lcd)));
    const mix = (u) => (prim(u) - prim(u - exposure)) / exposure;
    const cache = new Map();
    const get = (i) => { if (!cache.has(i)) cache.set(i, frames(Math.max(0, i))); return cache.get(i); };
    const still = txFps ? null : get(0);
    const S = 2, off = [0.25, 0.75];
    const samp = (img, X, Y, ch) => {
      const x = X - 0.5, y = Y - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      let v = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const xx = x0 + i, yy = y0 + j;
        const w = (i ? fx : 1 - fx) * (j ? fy : 1 - fy);
        v += w * (xx < 0 || yy < 0 || xx >= dispW || yy >= dispH ? 0.02 : LIN[img[(yy * dispW + xx) * 4 + ch]]);
      }
      return v;
    };
    if (!this.map) { // geometry never changes within one channel: compute it once
      this.map = new Float32Array(W * H * 8); let q = 0;
      for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) for (const a of off) for (const b of off) { const [X, Y] = this.toDisplay(px + b, py + a); this.map[q++] = X; this.map[q++] = Y; }
    }
    let q = 0;
    for (let py = 0; py < H; py++) {
      const tr = t0 + (py / H) * readout;
      for (let px = 0; px < W; px++) {
        const o = (py * W + px) * 3;
        for (let a = 0; a < S; a++) for (let b = 0; b < S; b++) {
          const X = this.map[q++], Y = this.map[q++];
          let A = still, B = null, wB = 0;
          if (txFps) {
            const td = tr - (Y / dispH) * scan, k = this.slip ? slipIndex(td, txFps, this.slip) : Math.floor(td * txFps);
            wB = mix(td - (this.slip ? slipStart(k, txFps, this.slip) : k / txFps));
            B = get(k); A = get(k - 1);
            if (wB > 0.999) { A = B; wB = 0; }
          }
          for (let ch = 0; ch < 3; ch++) {
            const Xs = X + (1 - ch) / 3; // RGB sub-pixel stripes
            let v = samp(A, Xs, Y, ch);
            if (wB) v += wB * (samp(B, Xs, Y, ch) - v);
            lin[o + ch] += v / (S * S);
          }
        }
      }
    }
    this.blurImage(lin);
    const out = new Uint8ClampedArray(W * H * 4), { gauss, well } = this;
    let gi = this.rand() & 65535;
    for (let i = 0; i < W * H; i++) {
      const r = lin[i * 3], g = lin[i * 3 + 1], b = lin[i * 3 + 2], s = (r + g + b) * xtalk / 2;
      const q = 1 - 1.5 * xtalk;
      const v = [r * q + s, g * q + s, b * q + s];
      const e = [0, 0, 0];
      for (let ch = 0; ch < 3; ch++) {
        let x = (v[ch] + ambient) * gain * wb[ch];
        x += gauss[gi] * Math.sqrt(x * well + 40) / well; gi = (gi + 1 + (ch === 2 ? this.rand() & 7 : 0)) & 65535;
        e[ch] = x <= 0 ? 0 : 255 * Math.min(1, x) ** (1 / 2.2);
      }
      out[i * 4] = e[0]; out[i * 4 + 1] = e[1]; out[i * 4 + 2] = e[2]; out[i * 4 + 3] = 255;
    }
    if (this.chroma420) subsample(out, W, H);
    return { data: out, width: W, height: H };
  }
  blurImage(img) {
    const { W, H, blur } = this, R = Math.ceil(blur * 2.5), k = [];
    let sum = 0;
    for (let i = -R; i <= R; i++) { k.push(Math.exp(-i * i / (2 * blur * blur))); sum += k[k.length - 1]; }
    const tmp = new Float32Array(img.length);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
      let v = 0;
      for (let i = -R; i <= R; i++) v += k[i + R] * img[(y * W + Math.min(W - 1, Math.max(0, x + i))) * 3 + c];
      tmp[(y * W + x) * 3 + c] = v / sum;
    }
    img.fill(0);
    const w3 = W * 3;
    for (let y = 0; y < H; y++) for (let i = -R; i <= R; i++) {
      const src = Math.min(H - 1, Math.max(0, y + i)) * w3, f = k[i + R] / sum;
      for (let x = 0; x < w3; x++) img[y * w3 + x] += f * tmp[src + x];
    }
  }
}

function subsample(d, W, H) { // RGB -> YCbCr 4:2:0 -> RGB, as every phone camera pipeline does
  const w = W >> 1, h = H >> 1, cb = new Float32Array(w * h), cr = new Float32Array(w * h);
  for (let y = 0; y < h * 2; y++) for (let x = 0; x < w * 2; x++) {
    const i = (y * W + x) * 4, j = (y >> 1) * w + (x >> 1);
    cb[j] += (-0.1687 * d[i] - 0.3313 * d[i + 1] + 0.5 * d[i + 2]) / 4;
    cr[j] += (0.5 * d[i] - 0.4187 * d[i + 1] - 0.0813 * d[i + 2]) / 4;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, Y = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    const u = Math.max(0, Math.min(w - 1.001, (x - 0.5) / 2)), v = Math.max(0, Math.min(h - 1.001, (y - 0.5) / 2));
    const u0 = u | 0, v0 = v | 0, a = u - u0, b = v - v0, j = v0 * w + u0;
    const l = (p) => (p[j] * (1 - a) + p[j + 1] * a) * (1 - b) + (p[j + w] * (1 - a) + p[j + w + 1] * a) * b;
    const B = Math.round(l(cb)), R = Math.round(l(cr));
    d[i] = Y + 1.402 * R; d[i + 1] = Y - 0.3441 * B - 0.7141 * R; d[i + 2] = Y + 1.772 * B;
  }
}

// Sender holds every `slip`-th frame for one extra 60 Hz refresh.
const slipStart = (k, fps, slip) => k / fps + Math.floor(k / slip) / 60;
function slipIndex(t, fps, slip) { let k = Math.floor(t / (1 / fps + 1 / 60 / slip)); while (slipStart(k + 1, fps, slip) <= t) k++; while (slipStart(k, fps, slip) > t) k--; return k; }
