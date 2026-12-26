// Reference implementation of the WebGL sampler in camera.js.
import { project } from '../src/js/locator.js';
export class CpuSampler {
  constructor(img) { this.img = img; }
  luma() {
    const { data, width: W, height: H } = this.img, w = Math.min(960, W), s = W / w, h = Math.round(H / s), out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 0; for (const a of [0.25, 0.75]) for (const b of [0.25, 0.75]) { const o = (Math.min(H - 1, ((y + a) * s) | 0) * W + (((x + b) * s) | 0)) * 4; v += 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2]; }
      out[y * w + x] = v / 4;
    }
    return { data: out, w, h };
  }
  sample(m, pass) {
    const { data, width: W, height: H } = this.img, { w, h, per, origin, step } = pass, out = new Uint8Array(w * h * 4), q = step * 0.22;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const u = Math.floor(i / per) * 40 + origin + (i % per) * step, v = Math.floor(j / per) * 40 + origin + (j % per) * step; let r = 0, g = 0, b = 0;
      for (let t = 0; t < 4; t++) {
        const [x, y] = project(m, u + (t & 1 ? q : -q), v + (t & 2 ? q : -q));
        const X = Math.max(0, Math.min(W - 1.001, (x + 1) * W / 2 - 0.5)), Y = Math.max(0, Math.min(H - 1.001, y * W / 2 + H / 2 - 0.5)), x0 = X | 0, y0 = Y | 0, a = X - x0, c = Y - y0;
        const o = (y0 * W + x0) * 4, p = o + W * 4, A = (1 - a) * (1 - c), B = a * (1 - c), C = (1 - a) * c, D = a * c;
        r += A * data[o] + B * data[o + 4] + C * data[p] + D * data[p + 4]; g += A * data[o + 1] + B * data[o + 5] + C * data[p + 1] + D * data[p + 5]; b += A * data[o + 2] + B * data[o + 6] + C * data[p + 2] + D * data[p + 6];
      }
      const o = (j * w + i) * 4; out[o] = r / 4 + 0.5; out[o + 1] = g / 4 + 0.5; out[o + 2] = b / 4 + 0.5; out[o + 3] = 255;
    }
    return out;
  }
}
