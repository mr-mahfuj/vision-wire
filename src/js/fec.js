// Two layers of error correction:
//  inner: LDPC per codeword (ldpc.js) repairs noisy cells inside one tile
//  outer: fountain code below. The sender emits an endless stream of packets and the
//         receiver needs *any* ~K of them, so missed frames never have to be repeated.
import { rng } from './utils.js';
import { LDPC, makeBase } from './ldpc.js';

export const PAYLOAD = 136;             // file bytes per codeword
const WORDS = PAYLOAD / 4;
export const BLOCK_SYMBOLS = 12288;     // ~1.7 MB per independently decoded block

let shared;
/** Rate 3/4, n = 1536. Winner of bench/ldpc-search.js. */
export const innerCode = () => (shared ??= new LDPC(makeBase(6, [6, 6, 6, 6, ...Array(14).fill(3)], 2e6)));
export const newInnerCode = () => new LDPC(innerCode().base);

export function blockPlan(size) {
  const total = Math.max(1, Math.ceil(size / PAYLOAD));
  const blocks = Math.ceil(total / BLOCK_SYMBOLS), base = Math.floor(total / blocks), extra = total % blocks;
  return Array.from({ length: blocks }, (_, i) => ({ k: base + (i < extra ? 1 : 0), start: i * base + Math.min(i, extra) }));
}

const H = 12; // dense check rows: what turns "almost decodable" into "decodable"
function params(k) {
  const S = Math.ceil(0.01 * k + Math.sqrt(2 * k)) + 3;
  return { k, S, L: k + S + H };
}
function ldpcRows(k, S) { // for source symbol i: the three check symbols it feeds
  const out = new Int32Array(k * 3), r = rng(k * 31 + 7);
  for (let i = 0; i < k; i++) {
    const a = r() % S; let b = r() % S, c = r() % S;
    while (b === a) b = r() % S;
    while (c === a || c === b) c = r() % S;
    out[i * 3] = a; out[i * 3 + 1] = b; out[i * 3 + 2] = c;
  }
  return out;
}
const denseMask = (k, i) => { // 12 random bits: which dense rows contain symbol i
  let x = Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(k, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 15), 0xc2b2ae35); return ((x ^ (x >>> 13)) >>> 7) & 0xfff;
};
/** Intermediate symbols combined in packet `esi` (degree distribution of Raptor R10). */
function neighbours(esi, L) {
  const r = rng(Math.imul(esi + 1, 0x9e3779b1) ^ L), v = r() >>> 12;
  let d = v < 10241 ? 1 : v < 491582 ? 2 : v < 712794 ? 3 : v < 831695 ? 4 : v < 948446 ? 10 : v < 1032189 ? 11 : 40;
  d = Math.min(d, L >> 1);
  const out = [];
  while (out.length < d) { const c = r() % L; if (!out.includes(c)) out.push(c); }
  return out;
}
const xor = (D, d, S, s) => { for (let i = 0; i < WORDS; i++) D[d + i] ^= S[s + i]; };

export class FountainEncoder {
  constructor(bytes) {
    this.plan = blockPlan(bytes.length);
    this.blocks = this.plan.map(({ k, start }) => {
      const { S, L } = params(k), W = new Uint32Array(L * WORDS);
      new Uint8Array(W.buffer).set(bytes.subarray(start * PAYLOAD, (start + k) * PAYLOAD));
      const rows = ldpcRows(k, S);
      for (let i = 0; i < k; i++) for (let j = 0; j < 3; j++) xor(W, (k + rows[i * 3 + j]) * WORDS, W, i * WORDS);
      for (let i = 0; i < k + S; i++) {
        const m = denseMask(k, i);
        for (let h = 0; h < H; h++) if ((m >> h) & 1) xor(W, (k + S + h) * WORDS, W, i * WORDS);
      }
      return { W, L };
    });
  }
  packet(id) {
    const B = this.blocks.length, { W, L } = this.blocks[id % B], out = new Uint32Array(WORDS);
    for (const c of neighbours(Math.floor(id / B), L)) xor(out, 0, W, c * WORDS);
    return new Uint8Array(out.buffer);
  }
}

class BlockDecoder {
  constructor(k) {
    Object.assign(this, params(k));
    this.esis = []; this.data = new Uint32Array(Math.ceil(k * 1.1 + 40) * WORDS);
    this.next = k; this.done = null;
  }
  add(esi, payload) {
    if (this.done) return;
    const n = this.esis.length;
    if ((n + 1) * WORDS > this.data.length) { const d = new Uint32Array(this.data.length * 1.5 + WORDS | 0); d.set(this.data); this.data = d; }
    new Uint8Array(this.data.buffer).set(payload, n * PAYLOAD);
    this.esis.push(esi);
    if (n + 1 >= this.next) {
      this.done = this.solve();
      this.next = n + 1 + Math.max(1, Math.ceil(this.k * 0.002));
      if (this.done) this.data = null;
    }
  }
  /** Inactivation decoding: peel what is easy, solve the small hard core by elimination. */
  solve() {
    const { k, S, L, esis } = this, N = esis.length, M = N + S;
    const rows = esis.map((e) => neighbours(e, L));
    const lr = ldpcRows(k, S);
    for (let i = 0; i < S; i++) rows.push([k + i]);
    for (let i = 0; i < k; i++) for (let j = 0; j < 3; j++) rows[N + lr[i * 3 + j]].push(i);
    const deg = Int32Array.from(rows, (r) => r.length), colDeg = new Int32Array(L + 1);
    for (const r of rows) for (const c of r) colDeg[c + 1]++;
    for (let c = 0; c < L; c++) colDeg[c + 1] += colDeg[c];
    const colPtr = colDeg.slice(), colRows = new Int32Array(colPtr[L]), fill = colPtr.slice();
    rows.forEach((r, i) => { for (const c of r) colRows[fill[c]++] = i; });
    // state: -1 active, -2 inactive, >= 0 pivot row
    const state = new Int32Array(L).fill(-1), used = new Uint8Array(M), order = [], inact = [], queue = [];
    for (let i = 0; i < M; i++) if (deg[i] === 1) queue.push(i);
    const drop = (c) => { for (let e = colPtr[c]; e < colPtr[c + 1]; e++) if (--deg[colRows[e]] === 1) queue.push(colRows[e]); };
    const byDeg = [...Array(L).keys()].sort((a, b) => (colPtr[b + 1] - colPtr[b]) - (colPtr[a + 1] - colPtr[a]));
    let bp = 0, left = L;
    while (left) {
      if (queue.length) {
        const r = queue.pop();
        if (used[r] || deg[r] !== 1) continue;
        const c = rows[r].find((x) => state[x] === -1);
        used[r] = 1; state[c] = r; order.push(c); left--; drop(c);
      } else {
        while (state[byDeg[bp]] !== -1) bp++;
        const c = byDeg[bp]; state[c] = -2; inact.push(c); left--; drop(c);
      }
    }
    const I = inact.length, w = (I + 31) >> 5, bit = new Int32Array(L).fill(-1);
    inact.forEach((c, i) => { bit[c] = i; });
    if (N + S - order.length + H < I) return null;
    const E = new Uint32Array(L * w), V = new Uint32Array(L * WORDS); // c = E[c]*inactive + V[c]
    const reduce = (r, skip, Ed, eo, Vd, vo) => {
      if (r < N) xor(Vd, vo, this.data, r * WORDS);
      for (const c of rows[r]) {
        if (c === skip) continue;
        if (bit[c] >= 0) Ed[eo + (bit[c] >> 5)] ^= 1 << (bit[c] & 31);
        else { for (let i = 0; i < w; i++) Ed[eo + i] ^= E[c * w + i]; xor(Vd, vo, V, c * WORDS); }
      }
    };
    for (const c of order) reduce(state[c], c, E, c * w, V, c * WORDS);
    // dense system over the inactive symbols
    const free = []; for (let r = 0; r < M; r++) if (!used[r]) free.push(r);
    const R = free.length + H, A = new Uint32Array(R * w), Y = new Uint32Array(R * WORDS);
    free.forEach((r, i) => reduce(r, -1, A, i * w, Y, i * WORDS));
    for (let c = 0; c < L; c++) {
      const m = c < k + S ? denseMask(k, c) : 1 << (c - k - S);
      for (let h = 0; h < H; h++) if ((m >> h) & 1) {
        const i = free.length + h;
        if (bit[c] >= 0) A[i * w + (bit[c] >> 5)] ^= 1 << (bit[c] & 31);
        else { for (let j = 0; j < w; j++) A[i * w + j] ^= E[c * w + j]; xor(Y, i * WORDS, V, c * WORDS); }
      }
    }
    const perm = Int32Array.from({ length: R }, (_, i) => i);
    for (let c = 0; c < I; c++) {
      const cw = c >> 5, cb = 1 << (c & 31);
      let p = c; while (p < R && !(A[perm[p] * w + cw] & cb)) p++;
      if (p === R) return null;
      const t = perm[c]; perm[c] = perm[p]; perm[p] = t;
      const pr = perm[c];
      for (let i = 0; i < R; i++) {
        const r = perm[i];
        if (i !== c && A[r * w + cw] & cb) { for (let j = cw; j < w; j++) A[r * w + j] ^= A[pr * w + j]; xor(Y, r * WORDS, Y, pr * WORDS); }
      }
    }
    const X = new Uint32Array(L * WORDS);
    inact.forEach((c, i) => xor(X, c * WORDS, Y, perm[i] * WORDS));
    for (const c of order) {
      const r = state[c];
      if (r < N) xor(X, c * WORDS, this.data, r * WORDS);
      for (const x of rows[r]) if (x !== c) xor(X, c * WORDS, X, x * WORDS);
    }
    return new Uint8Array(X.buffer, 0, k * PAYLOAD);
  }
}

export class FountainDecoder {
  constructor(size) {
    this.size = size; this.plan = blockPlan(size); this.seen = new Set();
    this.blocks = this.plan.map(({ k }) => new BlockDecoder(k));
    this.total = this.plan.reduce((a, b) => a + b.k, 0);
  }
  /** Returns true when the packet was new. */
  add(id, payload) {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    const B = this.blocks.length;
    this.blocks[id % B].add(Math.floor(id / B), payload);
    return true;
  }
  get complete() { return this.blocks.every((b) => b.done); }
  get progress() {
    let have = 0;
    this.blocks.forEach((b) => { have += b.done ? b.k : Math.min(b.k * 0.995, b.esis.length); });
    return have / this.total;
  }
  result() {
    const out = new Uint8Array(this.total * PAYLOAD);
    this.plan.forEach(({ start }, i) => out.set(this.blocks[i].done, start * PAYLOAD));
    return out.subarray(0, this.size);
  }
}
