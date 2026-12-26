// WASM decoder vs. JS decoder: same word error rate? how much faster?
import { innerCode, newInnerCode } from '../src/js/fec.js';
import { makeKernel, kernelError } from '../src/js/kernel.js';
import { rng } from '../src/js/utils.js';
const js = newInnerCode(), base = innerCode().base; console.log('wasm error:', kernelError(base));
const k = makeKernel(base), r = rng(5), uu = () => (r() + 0.5) / 2 ** 32, g = () => Math.sqrt(-2 * Math.log(uu())) * Math.cos(2 * Math.PI * uu());
for (const eb of [2.4, 2.8, 3.2, 6]) {
  const sg = Math.sqrt(1 / (1.5 * 10 ** (eb / 10))), N = 400; const res = {}; const set = [];
  for (let t = 0; t < N; t++) { const b = new Uint8Array(1536); for (let i = 0; i < 1152; i++) b[i] = r() & 1; js.encode(b); set.push([b, Float32Array.from(b, (x) => (x ? -1 : 1) + sg * g())]); }
  for (const [nm, dec, sc, lim] of [['js', js, 12 / sg / sg, 127], ...[2, 3, 4, 6].map((q) => [`wasm x${q}`, k, q / sg / sg, 31])]) {
    const llrs = set.map(([, y]) => Int8Array.from(y, (v) => Math.max(-lim, Math.min(lim, Math.round(v * sc))) || 1)); let bad = 0;
    const t = performance.now(); llrs.forEach((l, i) => { const it = dec.decode(l, 14); let ok = it >= 0; for (let j = 0; ok && j < 1536; j++) ok = (dec.L[j] < 0 ? 1 : 0) === set[i][0][j]; bad += !ok; });
    res[nm] = `${(bad / N).toFixed(3)} (${((performance.now() - t) * 1000 / N).toFixed(0)}us)`;
  }
  console.log(eb, 'dB', JSON.stringify(res));
}
