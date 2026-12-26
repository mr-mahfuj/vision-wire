// Quasi-cyclic LDPC code with a dual-diagonal parity part (same family as Wi-Fi 802.11n).
// Unlike Reed-Solomon it uses *soft* information: "this cell looked greyish, so probably
// a 1 but do not trust it much", which is what a camera actually delivers.
import { rng } from './utils.js';

export const Z = 64;

/** base[r][c] = circulant shift or -1. infoW = column weights of the information part. */
export function makeBase(m, infoW, seed) {
  const n = infoW.length + m, k = infoW.length;
  for (let attempt = 0; attempt < 400; attempt++) {
    const rand = rng(seed + attempt * 7919);
    const H = Array.from({ length: m }, () => new Int16Array(n).fill(-1));
    H[0][k] = 1; H[m >> 1][k] = 0; H[m - 1][k] = 1;
    for (let j = 1; j < m; j++) { H[j - 1][k + j] = 0; H[j][k + j] = 0; }
    const rowDeg = H.map((r) => r.reduce((a, v) => a + (v >= 0), 0));
    // diffs[r1][r2] = set of used shift differences: a repeat would be a 4-cycle.
    const diffs = new Map();
    const key = (a, b, d) => (a * m + b) * Z + d;
    const addCol = (c) => {
      const add = [];
      for (let a = 0; a < m; a++) for (let b = a + 1; b < m; b++) {
        if (H[a][c] < 0 || H[b][c] < 0) continue;
        const d = key(a, b, (H[a][c] - H[b][c] + Z) % Z);
        if (diffs.has(d) || add.includes(d)) return false;
        add.push(d);
      }
      add.forEach((d) => diffs.set(d, 1));
      return true;
    };
    for (let c = k; c < n; c++) addCol(c);
    let ok = true;
    for (let c = 0; c < k && ok; c++) {
      ok = false;
      for (let t = 0; t < 300 && !ok; t++) {
        for (let r = 0; r < m; r++) H[r][c] = -1;
        // Put the column on the currently lightest rows (random tie-break).
        const order = [...rowDeg.keys()].map((r) => [rowDeg[r] + (rand() % 1000) / 1000, r]).sort((a, b) => a[0] - b[0]);
        for (let i = 0; i < infoW[c]; i++) H[order[i][1]][c] = rand() % Z;
        ok = addCol(c);
      }
      if (ok) for (let r = 0; r < m; r++) if (H[r][c] >= 0) rowDeg[r]++;
    }
    if (ok) return H;
  }
  throw new Error('no LDPC base matrix found');
}

export class LDPC {
  constructor(base) {
    this.base = base;
    this.m = base.length * Z;
    this.n = base[0].length * Z;
    this.k = this.n - this.m;
    const ptr = [0], idx = [];
    for (const row of base) for (let z = 0; z < Z; z++) {
      row.forEach((s, c) => { if (s >= 0) idx.push(c * Z + ((z + s) % Z)); });
      ptr.push(idx.length);
    }
    this.ptr = Int32Array.from(ptr);
    this.idx = Uint16Array.from(idx);
    this.R = new Int16Array(idx.length);
    this.L = new Int16Array(this.n);
  }

  /** bits: Uint8Array(n) with the first k filled in; writes the parity bits. */
  encode(bits) {
    const mb = this.base.length, kb = this.k / Z, k = this.k;
    const lam = new Uint8Array(mb * Z);
    for (let r = 0; r < mb; r++) for (let c = 0; c < kb; c++) {
      const s = this.base[r][c];
      if (s >= 0) for (let z = 0; z < Z; z++) lam[r * Z + z] ^= bits[c * Z + ((z + s) % Z)];
    }
    for (let z = 0; z < Z; z++) {
      let p = 0;
      for (let r = 0; r < mb; r++) p ^= lam[r * Z + z];
      bits[k + z] = p;
    }
    for (let r = 0; r < mb - 1; r++) {
      const s = this.base[r][kb];
      for (let z = 0; z < Z; z++) {
        let p = lam[r * Z + z];
        if (s >= 0) p ^= bits[k + ((z + s) % Z)];
        if (r > 0) p ^= bits[k + r * Z + z];
        bits[k + (r + 1) * Z + z] = p;
      }
    }
    return bits;
  }

  /** Same as encode(), 64 bits at a time. W: Uint32Array(n / 32), information words filled in. */
  encodeWords(W) {
    const { base } = this, mb = base.length, kb = this.k / Z, lam = new Uint32Array(mb * 2);
    // rotated column: result bit z = column bit (z + s) % 64
    const rot = (o, s, D, d) => {
      let a = W[o], b = W[o + 1];
      if (s & 32) { const t = a; a = b; b = t; }
      const q = s & 31;
      if (q) { const t = a; a = (a >>> q) | (b << (32 - q)); b = (b >>> q) | (t << (32 - q)); }
      D[d] ^= a; D[d + 1] ^= b;
    };
    for (let r = 0; r < mb; r++) for (let c = 0; c < kb; c++) if (base[r][c] >= 0) rot(c * 2, base[r][c], lam, r * 2);
    const k = kb * 2; W[k] = W[k + 1] = 0;
    for (let r = 0; r < mb; r++) { W[k] ^= lam[r * 2]; W[k + 1] ^= lam[r * 2 + 1]; }
    for (let r = 0; r < mb - 1; r++) {
      if (base[r][kb] >= 0) rot(k, base[r][kb], lam, r * 2);
      const o = k + (r + 1) * 2; W[o] = lam[r * 2]; W[o + 1] = lam[r * 2 + 1];
      if (r > 0) { W[o] ^= W[o - 2]; W[o + 1] ^= W[o - 1]; }
    }
    return W;
  }

  ok() {
    const { ptr, idx, L, m } = this;
    for (let r = 0; r < m; r++) {
      let s = 0;
      for (let e = ptr[r]; e < ptr[r + 1]; e++) s ^= L[idx[e]];
      if (s < 0) return false;
    }
    return true;
  }

  /**
   * Layered normalised min-sum. llr: Int8Array(n), positive = bit 0.
   * Returns iterations used, or -1. Hard decisions are the signs of this.L.
   */
  decode(llr, maxIter = 20) {
    const { ptr, idx, L, R, m, n } = this;
    for (let i = 0; i < n; i++) L[i] = llr[i] === 0 ? 1 : llr[i] * 4;
    if (this.ok()) return 0;
    R.fill(0);
    for (let it = 1; it <= maxIter; it++) {
      for (let r = 0; r < m; r++) {
        const a = ptr[r], b = ptr[r + 1];
        let m1 = 32767, m2 = 32767, pos = -1, sign = 0;
        for (let e = a; e < b; e++) {
          const q = L[idx[e]] - R[e];
          sign ^= q;
          const t = q < 0 ? -q : q;
          if (t < m1) { m2 = m1; m1 = t; pos = e; } else if (t < m2) m2 = t;
        }
        m1 = (m1 * 13) >> 4; m2 = (m2 * 13) >> 4;
        if (m1 > 2000) m1 = 2000;
        if (m2 > 2000) m2 = 2000;
        for (let e = a; e < b; e++) {
          const v = idx[e], q = L[v] - R[e];
          let x = e === pos ? m2 : m1;
          if ((sign ^ q) < 0) x = -x;
          R[e] = x;
          let s = q + x;
          if (s > 8000) s = 8000; else if (s < -8000) s = -8000;
          L[v] = s;
        }
      }
      if (this.ok()) return it;
    }
    return -1;
  }
}
