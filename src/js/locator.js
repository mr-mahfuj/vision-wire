// Finds the grid in the camera image and works out, to a fraction of a cell, where each cell is.
//  1. finders + header on a small luma image  -> rough homography, grid size, orientation
//  2. a marker in every tile                   -> homography + lens distortion + smooth residual
// `sampler` does the pixel work: WebGL in the browser (camera.js), plain JS in the benchmarks.
import { solve } from './utils.js';
import { T, MARK, FINDER, HEADER_POS, cornerToGrid, parseHeader, knownCells, isCorner } from './protocol.js';

/* ---------- finders ---------- */
export function findFinders({ data, w, h }) {
  // local threshold = midpoint of min/max in a coarse neighbourhood
  const B = 24, gw = Math.ceil(w / B), gh = Math.ceil(h / B), lo = new Uint8Array(gw * gh).fill(255), hi = new Uint8Array(gw * gh);
  for (let y = 0; y < h; y += 2) for (let x = 0, g = ((y / B) | 0) * gw, o = y * w; x < w; x += 2) {
    const v = data[o + x], i = g + ((x / B) | 0);
    if (v < lo[i]) lo[i] = v; if (v > hi[i]) hi[i] = v;
  }
  const th = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    let a = 255, b = 0;
    for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) {
      const X = x + i, Y = y + j; if (X < 0 || Y < 0 || X >= gw || Y >= gh) continue;
      a = Math.min(a, lo[Y * gw + X]); b = Math.max(b, hi[Y * gw + X]);
    }
    th[y * gw + x] = b - a < 30 ? 0 : (a + b) >> 1;
  }
  const dark = (x, y) => data[y * w + x] < th[((y / B) | 0) * gw + ((x / B) | 0)];
  const ratio = (r) => {
    const m = (r[0] + r[1] + r[2] + r[3] + r[4]) / 7;
    if (m < 1.1) return 0;
    const t = m * 0.55 + 0.4;
    return Math.abs(r[0] - m) < t && Math.abs(r[1] - m) < t && Math.abs(r[2] - 3 * m) < 1.6 * t && Math.abs(r[3] - m) < t && Math.abs(r[4] - m) < t ? m : 0;
  };
  // measure the 5 runs through (x, y) in direction (dx, dy); returns [module, centre offset]
  const cross = (x, y, dx, dy) => {
    const r = [0, 0, 0, 0, 0], lim = Math.max(w, h) >> 2;
    const at = (t) => { const X = x + dx * t, Y = y + dy * t; return X >= 0 && Y >= 0 && X < w && Y < h ? dark(X, Y) : null; };
    if (!at(0)) return null;
    let a = 0, b = 0;
    while (at(b + 1) === true) b++;
    while (at(a - 1) === true) a--;
    r[2] = b - a + 1; const mid = (a + b) / 2;
    let t = b + 1; while (at(t) === false && r[3] < lim) { r[3]++; t++; } while (at(t) === true && r[4] < lim) { r[4]++; t++; }
    t = a - 1; while (at(t) === false && r[1] < lim) { r[1]++; t--; } while (at(t) === true && r[0] < lim) { r[0]++; t--; }
    const m = ratio(r); return m ? [m, mid] : null;
  };
  const found = [];
  const r = [0, 0, 0, 0, 0];
  for (let y = 1; y < h; y += 2) {
    const o = y * w, tg = ((y / B) | 0) * gw; let cur = false, run = 0, t = 0;
    r.fill(0);
    for (let x = 0; x <= w; x++) {
      if (x % B === 0) t = th[tg + ((x / B) | 0)];
      const d = x < w && data[o + x] < t;
      if (d === cur && x < w) { run++; continue; }
      r[0] = r[1]; r[1] = r[2]; r[2] = r[3]; r[3] = r[4]; r[4] = run;
      if (cur && r[0] && r[2] > r[1] && r[2] > r[3] && ratio(r)) {
        const cx = Math.round(x - r[4] - r[3] - r[2] / 2), v = cross(cx, y, 0, 1);
        if (v) {
          const cy = Math.round(y + v[1]), u = cross(cx, cy, 1, 0);
          if (u && u[0] / v[0] < 1.8 && v[0] / u[0] < 1.8) {
            const X = cx + u[1] + 0.5, Y = y + v[1] + 0.5, f = found.find((p) => Math.hypot(p.x - X, p.y - Y) < 3 * u[0]);
            if (f) { f.x += (X - f.x) / ++f.n; f.y += (Y - f.y) / f.n; f.mx += (u[0] - f.mx) / f.n; f.my += (v[0] - f.my) / f.n; } else found.push({ x: X, y: Y, mx: u[0], my: v[0], n: 1 });
          }
        }
      }
      cur = d; run = 1;
    }
  }
  return found.sort((a, b) => b.n * b.mx - a.n * a.mx).slice(0, 7);
}

/* ---------- geometry model: grid cell (u, v) -> normalised image position ---------- */
// Image coordinates: x, y relative to the image centre, divided by half the image width.
export function homography(src, dst) {
  const A = [], B = [];
  src.forEach(([u, v], i) => { const [x, y] = dst[i]; A.push(u, v, 1, 0, 0, 0, -u * x, -v * x, 0, 0, 0, u, v, 1, -u * y, -v * y); B.push(x, y); });
  return solve(A, B, 8, 1) ? [...B, 1] : null;
}
const undistort = ([x, y], k) => { const f = 1 + k * (x * x + y * y); return [x * f, y * f]; };
const terms = (a, b) => [1, a, b, a * a, a * b, b * b, a * a * a, a * a * b, a * b * b, b * b * b];
export function project(m, u, v) {
  const h = m.h, w = h[6] * u + h[7] * v + 1, x = (h[0] * u + h[1] * v + h[2]) / w, y = (h[3] * u + h[4] * v + h[5]) / w;
  const r = x * x + y * y, f = 1 - m.k * r + 3 * m.k * m.k * r * r;
  let X = x * f, Y = y * f;
  if (m.poly) { const t = terms(u / m.cols * 2 - 1, v / m.rows * 2 - 1); for (let i = 0; i < 10; i++) { X += m.poly[i] * t[i]; Y += m.poly[10 + i] * t[i]; } }
  return [X, Y];
}

function readHeader(L, m, corner) {
  const s = HEADER_POS.map(([a, b]) => {
    const [u, v] = cornerToGrid(corner, a + 1.5, b + 1.5, m.cols, m.rows), [x, y] = project(m, u, v);
    const X = (x + 1) * L.w / 2 - 0.5, Y = y * L.w / 2 + L.h / 2 - 0.5, x0 = Math.floor(X), y0 = Math.floor(Y), fx = X - x0, fy = Y - y0;
    if (x0 < 0 || y0 < 0 || x0 >= L.w - 1 || y0 >= L.h - 1) return -1;
    const o = y0 * L.w + x0, d = L.data;
    return (d[o] * (1 - fx) + d[o + 1] * fx) * (1 - fy) + (d[o + L.w] * (1 - fx) + d[o + L.w + 1] * fx) * fy;
  });
  if (s.includes(-1)) return null;
  const mid = (Math.min(...s) + Math.max(...s)) / 2;
  return parseHeader(s.map((v) => (v < mid ? 1 : 0)));
}

/** Four finders -> { tx, ty, mod, h } by testing grid sizes until a header checksum matches. */
function identify(L, pts, k, hint) {
  const n = pts.map((p) => undistort([(p.x / L.w) * 2 - 1, (p.y - L.h / 2) / (L.w / 2)], k));
  const cells = (i, j) => { // edge length in cells, from the finder module size
    const a = pts[i], b = pts[j], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), c = Math.max(Math.abs(dx), Math.abs(dy)) / d;
    const s = (q) => (q.mx + q.my) / 2 / 4 * c;
    return d / ((s(a) + s(b)) / 2);
  };
  const e = [(cells(0, 1) + cells(2, 3)) / 2, (cells(1, 2) + cells(3, 0)) / 2].map((c) => (c + 2 * FINDER) / T);
  for (let rot = 0; rot < 4; rot++) {
    const [ex, ey] = rot & 1 ? [e[1], e[0]] : e, list = [];
    if (hint) list.push([hint.tx, hint.ty]);
    for (let tx = Math.max(2, Math.floor(ex * 0.8 - 0.5)); tx <= ex * 1.25 + 1; tx++) for (let ty = Math.max(2, Math.floor(ey * 0.8 - 0.5)); ty <= ey * 1.25 + 1; ty++) list.push([tx, ty]);
    for (const [tx, ty] of list) {
      const cols = tx * T, rows = ty * T;
      const h = homography([0, 1, 2, 3].map((c) => cornerToGrid(c, FINDER, FINDER, cols, rows)), [0, 1, 2, 3].map((c) => n[(c + rot) % 4]));
      if (!h) continue;
      const m = { h, k, cols, rows };
      for (let c = 0; c < 4; c++) {
        const r = readHeader(L, m, c);
        if (r && r.corner === c && r.tx === tx && r.ty === ty) {
          const seen = [0, 1, 2, 3].map((i) => { const p = pts[(i + rot) % 4], [u, v] = cornerToGrid(i, FINDER, FINDER, cols, rows); return { u, v, du: 0, dv: 0, q: 1, p: [(p.x / L.w) * 2 - 1, (p.y - L.h / 2) / (L.w / 2)] }; });
          return { ...m, tx, ty, mod: r.mod, seen };
        }
      }
    }
  }
  return null;
}

function* quads(p) { // candidate finder sets, clockwise order
  const n = p.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) {
    const q = [p[a], p[b], p[c], p[d]], cx = q.reduce((s, v) => s + v.x, 0) / 4, cy = q.reduce((s, v) => s + v.y, 0) / 4;
    q.sort((i, j) => Math.atan2(i.y - cy, i.x - cx) - Math.atan2(j.y - cy, j.x - cx));
    const convex = q.every((v, i) => { const s = q[(i + 1) % 4], t = q[(i + 2) % 4]; return (s.x - v.x) * (t.y - s.y) - (s.y - v.y) * (t.x - s.x) > 0; });
    if (convex) yield q;
  }
}

/* ---------- markers ---------- */
export const PATCH = 22;                // samples per marker window, half a cell apart
export const patchPass = (tx, ty) => ({ w: tx * PATCH, h: ty * PATCH, per: PATCH, origin: T / 2 - (PATCH / 2 - 0.5) / 2, step: 0.5 });
export const cellPass = (tx, ty) => ({ w: tx * T, h: ty * T, per: T, origin: 0.5, step: 1 });

function matchMarkers(img, tx, ty) {
  const out = [], W = tx * PATCH, box = new Float32Array(PATCH * PATCH), P = PATCH, score = new Float32Array(121);
  for (let y = 0; y < ty; y++) for (let x = 0; x < tx; x++) {
    if (isCorner(x, y, tx, ty)) continue;
    const o = (y * P * W + x * P) * 4, l = (i, j) => { const q = o + (j * W + i) * 4; return img[q] + 2 * img[q + 1] + img[q + 2]; };
    for (let j = 0; j < P - 1; j++) for (let i = 0; i < P - 1; i++) box[j * P + i] = l(i, j) + l(i + 1, j) + l(i, j + 1) + l(i + 1, j + 1);
    const { mark } = knownCells(x, y); let mm = 0; for (const v of mark) mm += v; mm /= 36;
    const mv = Math.sqrt(36 * (1 - mm * mm)); let best = 0, bi = -1;
    for (let s = 0; s < 121; s++) {
      const sx = s % 11, sy = (s / 11) | 0; let a = 0, b = 0, c = 0;
      for (let j = 0; j < MARK; j++) for (let i = 0; i < MARK; i++) { const v = box[(sy + 2 * j) * P + sx + 2 * i]; a += v; b += v * v; c += v * mark[j * MARK + i]; }
      const sd = Math.sqrt(Math.max(1, b - a * a / 36)); score[s] = (c - a * mm) / (sd * mv);
      if (sd > 200 && score[s] > best) { best = score[s]; bi = s; }
    }
    if (best < 0.6) continue;
    const sx = bi % 11, sy = (bi / 11) | 0, par = (a, b, c) => { const d = a - 2 * b + c; return d < 0 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * d))) : 0; };
    const fx = sx > 0 && sx < 10 ? par(score[bi - 1], best, score[bi + 1]) : 0, fy = sy > 0 && sy < 10 ? par(score[bi - 11], best, score[bi + 11]) : 0;
    out.push({ u: x * T + T / 2, v: y * T + T / 2, du: (sx - 5 + fx) / 2, dv: (sy - 5 + fy) / 2, q: best });
  }
  return out;
}

/** Fit homography + lens term + smooth residual to the marker positions. */
function refine(m, marks, fitLens) {
  const pts = marks.map((q) => ({ ...q, p: project(m, q.u + q.du, q.v + q.dv) }));
  if (marks.length < 14 && m.seen) pts.push(...m.seen); // few tiles: the finders help, too
  let { h, k } = m; const cell = Math.hypot(h[0], h[3]) || 1e-3;
  let keep = pts;
  const np = fitLens ? 9 : 8;
  // scale parameters so the normal equations are well conditioned
  const sc = [1 / m.cols, 1 / m.cols, 1, 1 / m.cols, 1 / m.cols, 1, 1 / m.cols, 1 / m.cols, 1];
  for (let it = 0; it < 4; it++) {
    const cur = { h, k }, A = new Float64Array(np * np), B = new Float64Array(np);
    const alt = Array.from({ length: np }, (_, i) => { const hh = h.slice(); let kk = k; if (i < 8) hh[i] += 1e-4 * sc[i]; else kk += 1e-4; return { h: hh, k: kk }; });
    for (const q of keep) {
      const [x, y] = project(cur, q.u, q.v), rx = q.p[0] - x, ry = q.p[1] - y, jx = [], jy = [];
      for (const a of alt) { const [X, Y] = project(a, q.u, q.v); jx.push((X - x) * 1e4); jy.push((Y - y) * 1e4); }
      const w = 1 / (1 + (rx * rx + ry * ry) / (cell * cell * (it < 2 ? 4 : 0.25)));
      for (let i = 0; i < np; i++) { B[i] += w * (jx[i] * rx + jy[i] * ry); for (let j = 0; j < np; j++) A[i * np + j] += w * (jx[i] * jx[j] + jy[i] * jy[j]); }
    }
    for (let i = 0; i < np; i++) A[i * np + i] *= 1 + 1e-9;
    if (np === 9) A[80] += 1e-6 * keep.length;
    if (!solve(A, B, np, 1)) return null;
    h = h.map((v, i) => (i < 8 ? v + B[i] * sc[i] : 1)); if (fitLens) k += B[8];
  }
  const out = { ...m, h, k, poly: null };
  const res = keep.map((q) => { const [x, y] = project(out, q.u, q.v); return { ...q, rx: q.p[0] - x, ry: q.p[1] - y }; });
  const d = res.map((r) => Math.hypot(r.rx, r.ry)).sort((a, b) => a - b), lim = Math.max(0.35 * cell, 3 * d[d.length >> 1]);
  keep = res.filter((r) => Math.hypot(r.rx, r.ry) < lim);
  if (keep.length >= 20) {
    const A = new Float64Array(100), B = new Float64Array(20);
    for (const r of keep) { const t = terms(r.u / m.cols * 2 - 1, r.v / m.rows * 2 - 1); for (let i = 0; i < 10; i++) { B[i * 2] += t[i] * r.rx; B[i * 2 + 1] += t[i] * r.ry; for (let j = 0; j < 10; j++) A[i * 10 + j] += t[i] * t[j]; } }
    for (let i = 0; i < 10; i++) A[i * 11] += 0.3;
    if (solve(A, B, 10, 2)) out.poly = Float64Array.from({ length: 20 }, (_, i) => B[(i % 10) * 2 + (i >= 10 ? 1 : 0)]);
  }
  out.good = keep.length;
  return out;
}

const LENS = [0.035, 0, 0.055, 0.018, -0.025];
export class Locator {
  constructor() { this.turn = 0; this.last = null; this.k = 0; this.misses = 0; }
  /** Poor decoding: read the header again on the next frame, the sender may have changed its settings. */
  recheck() { this.turn |= 7; }
  /** -> model with { tx, ty, mod, h, k, poly } or null. `info` is filled for the UI. */
  locate(sampler, info = {}) {
    // Tracking: with plenty of markers the last position is a good enough starting point.
    if (this.locked && this.last && this.last.good >= 14 && ++this.turn % 8) {
      const marks = matchMarkers(sampler.sample(this.last, patchPass(this.last.tx, this.last.ty)), this.last.tx, this.last.ty);
      const r = marks.length >= 0.6 * (this.last.tx * this.last.ty - 4) && refine({ ...this.last, seen: null }, marks, true);
      if (r) { this.last = r; this.k = Math.max(-0.12, Math.min(0.12, r.k)); info.markers = marks.length; info.state = 'locked'; return r; }
    }
    const L = sampler.luma(), f = findFinders(L); info.finders = f.map((p) => [p.x / L.w, p.y / L.h]);
    let m = null;
    if (f.length >= 4) {
      const area = (q) => Math.abs((q[2].x - q[0].x) * (q[3].y - q[1].y) - (q[2].y - q[0].y) * (q[3].x - q[1].x));
      const sets = [...quads(f)].sort((a, b) => area(b) - area(a)).slice(0, 12);
      // not locked yet: assume a different lens distortion on every attempt
      const guesses = this.last ? [this.k] : [this.k, LENS[this.turn++ % LENS.length]];
      for (const k of guesses) { for (const q of sets) if ((m = identify(L, q, k, this.last))) break; if (m) break; }
    }
    if (!m && this.last && this.misses < 8) { m = { ...this.last, seen: null }; this.misses++; } else if (m) this.misses = 0;
    if (!m) { this.last = null; info.state = f.length ? 'partial' : 'searching'; return null; }
    const need = (t) => 0.5 * (t.tx * t.ty - 4), measure = (t) => matchMarkers(sampler.sample(t, patchPass(t.tx, t.ty)), t.tx, t.ty);
    let marks = measure(m);
    if (marks.length < need(m) && !this.locked) { // unknown lens: try a few distortions
      let best = [marks, m];
      for (const k of [0.015, 0.03, 0.045, 0.06, -0.015, -0.03]) {
        const t = f.length >= 4 && [...quads(f)].map((q) => identify(L, q, k, m)).find(Boolean);
        if (!t) continue;
        const c = measure(t); if (c.length > best[0].length) best = [c, t];
      }
      [marks, m] = best;
    }
    if (marks.length >= 3) {
      const lens = marks.length + (m.seen ? 4 : 0) >= 8;
      let r = refine(m, marks, lens);
      const shift = marks.reduce((a, q) => a + Math.hypot(q.du, q.dv), 0) / marks.length;
      if (r && (shift > 0.7 || marks.length < 0.8 * need(m) * 2)) { const again = measure(r); if (again.length >= marks.length) { marks = again; r = refine(r, again, lens) || r; } }
      if (r) { m = r; if (lens) this.k = Math.max(-0.12, Math.min(0.12, r.k)); }
    }
    this.locked = marks.length >= need(m) * 0.6;
    info.markers = marks.length; info.state = 'locked';
    this.last = m;
    return m;
  }
}
