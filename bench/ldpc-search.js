// Compare LDPC column-weight profiles / rates: word error rate on an AWGN channel.
import { makeBase, LDPC, Z } from '../src/js/ldpc.js';
import { rng } from '../src/js/utils.js';
const r = rng(5); const u = () => (r() + 0.5) / 2 ** 32;
const g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
function wer(code, ebno, N) {
  const s = Math.sqrt(1 / (2 * (code.k / code.n) * 10 ** (ebno / 10)));
  let bad = 0; const bits = new Uint8Array(code.n), llr = new Int8Array(code.n);
  for (let t = 0; t < N; t++) {
    for (let i = 0; i < code.k; i++) bits[i] = r() & 1;
    code.encode(bits);
    for (let i = 0; i < code.n; i++) llr[i] = Math.max(-127, Math.min(127, Math.round(8 * 2 / (s * s) * ((bits[i] ? -1 : 1) + s * g()) / 2)));
    const it = code.decode(llr); let ok = it >= 0;
    for (let i = 0; ok && i < code.k; i++) ok = (code.L[i] < 0 ? 1 : 0) === bits[i];
    bad += !ok;
  }
  return bad / N;
}
const W = (m, k, heavy, h) => Array.from({ length: k }, (_, i) => (i < heavy ? h : 3));
const cfgs = [];
for (const [h, w] of [[0, 3], [2, 5], [4, 5], [2, 6], [4, 6], [6, 4]]) cfgs.push(['3/4', 6, W(6, 18, h, w), [2.2, 2.6, 3.0]]);
for (const [h, w] of [[0, 3], [3, 6], [4, 6], [3, 8]]) cfgs.push(['2/3', 9, W(9, 18, h, w), [1.6, 2, 2.4]]);
for (const [h, w] of [[0, 3], [4, 4], [6, 4]]) cfgs.push(['5/6(m4)', 4, W(4, 20, h, w), [3, 3.4, 3.8]]);
for (const [name, m, w, sn] of cfgs) for (const seed of [1, 2]) {
  try {
    const c = new LDPC(makeBase(m, w, seed * 1e6));
    console.log(name, 'heavy', w.filter((x) => x > 3).length, 'x', w[0], 'seed', seed, sn.map((e) => `${e}dB:${wer(c, e, 1500).toFixed(4)}`).join('  '));
  } catch (e) { console.log(name, w[0], e.message); }
}
