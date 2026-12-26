// Small helpers shared by sender, receiver, worker and the Node benchmarks.

/** Deterministic PRNG (mulberry32). Sender and receiver must agree bit for bit. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const CRC32 = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function crc32(bytes, start = 0, end = bytes.length) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC32[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
export function crc16(bytes) {
  let c = 0xffff;
  for (const b of bytes) {
    c ^= b << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

export function formatBytes(n) {
  if (n < 1000) return `${Math.round(n)} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)} KB`;
  return `${(n / 1e6).toFixed(n < 1e8 ? 2 : 0)} MB`;
}

/** Solve A x = b in place (dense, partial pivoting); B holds several right-hand sides. */
export function solve(A, B, n, m) {
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[p * n + c])) p = r;
    if (Math.abs(A[p * n + c]) < 1e-12) return false;
    if (p !== c) {
      for (let k = 0; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[p * n + k]; A[p * n + k] = t; }
      for (let k = 0; k < m; k++) { const t = B[c * m + k]; B[c * m + k] = B[p * m + k]; B[p * m + k] = t; }
    }
    const inv = 1 / A[c * n + c];
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] * inv;
      if (f === 0) continue;
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      for (let k = 0; k < m; k++) B[r * m + k] -= f * B[c * m + k];
    }
  }
  for (let c = n - 1; c >= 0; c--) {
    for (let k = 0; k < m; k++) {
      let s = B[c * m + k];
      for (let j = c + 1; j < n; j++) s -= A[c * n + j] * B[j * m + k];
      B[c * m + k] = s / A[c * n + c];
    }
  }
  return true;
}
/** Speeds during a transfer. log: [[time in ms, bytes]], from start to end in ms. Windows without data count as paused, not as slow. */
export function speedStats(log, start, end) {
  const ms = Math.max(1, end - start), n = Math.max(1, Math.min(600, Math.floor(ms / (ms < 4000 ? 400 : 1000)))), size = ms / n, sums = new Array(n).fill(0);
  for (const [t, bytes] of log) sums[Math.max(0, Math.min(n - 1, Math.floor((t - start) / size)))] += bytes;
  const windows = sums.map((b) => (b * 1000) / size), busy = windows.slice(n > 3 ? 1 : 0).filter((v) => v > 0); // the first window contains the start-up
  return { windows, max: Math.max(...windows), min: busy.length ? Math.min(...busy) : 0, paused: n > 3 ? (windows.filter((v) => !v).length * size) / 1000 : 0 };
}
export function formatTime(s) {
  if (s < 1.5) return 'a second';
  if (s < 90) return `${Math.round(s)} seconds`;
  const m = Math.round(s / 60); return m < 90 ? `${m} minutes` : `${(m / 60).toFixed(1)} hours`;
}
