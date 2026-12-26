// Turns file bytes into frames: Uint8 RGBA images with one pixel per cell.
import { FountainEncoder } from './fec.js';
import { T, MARK, MARK0, N_CODE, DATA_CELLS, PILOT_CELLS, META_BASE, SETUP_ID, MODS, HEADER_POS, FINDER,
  knownCells, headerBits, cornerToGrid, isCorner, dataTiles, buildInfo, encodeCodeword, SCRAMBLE_WORDS } from './protocol.js';

/** MASK[(i % 3) * 3 + p]: colour channel that carries bit i of codeword p. */
const MASK = Int32Array.from([0, 1, 2].flatMap((i) => [0, 1, 2].map((p) => 255 << (8 * ((p + i) % 3)))));
const ROT = Uint8Array.from({ length: N_CODE }, (_, i) => (i % 3) * 3);

/** Writes one tile. Kept separate, small and branch-free: this is the sender's hot loop. */
function paint(px, at, pos, cw, planes) {
  const K = SCRAMBLE_WORDS, a = cw[0], b = planes === 1 ? a : cw[1], c = planes === 1 ? a : cw[2];
  const ka = K[0], kb = planes === 1 ? ka : K[1], kc = planes === 1 ? ka : K[2];
  for (let j = 0, i = 0; j < 48; j++) {
    let u = a[j] ^ ka[j], v = b[j] ^ kb[j], w = c[j] ^ kc[j];
    for (let s = 0; s < 32; s++, i++, u >>= 1, v >>= 1, w >>= 1) {
      const q = ROT[i];
      px[at + pos[i]] = -16777216 | (-(u & 1) & MASK[q]) | (-(v & 1) & MASK[q + 1]) | (-(w & 1) & MASK[q + 2]);
    }
  }
}

/** Largest grid of integer-pixel cells that fits the screen. */
export function gridFor(width, height, cellPx) {
  return { tx: Math.min(60, Math.floor(width / cellPx / T)), ty: Math.min(60, Math.floor(height / cellPx / T)), cellPx };
}

export class FrameEncoder {
  constructor(bytes, meta, session) {
    this.fountain = new FountainEncoder(bytes); this.session = session;
    this.nextId = 0; this.frame = 0; this.statics = new Map(); this.describe(meta);
  }
  describe(meta) {
    const { session } = this; this.metaCw = encodeCodeword(buildInfo(META_BASE, session, meta));
    this.setupCw = encodeCodeword(buildInfo(SETUP_ID, session, meta));
  }
  /** Everything that never changes: finders, headers, markers, pilots. */
  template(tx, ty, mod) {
    const key = `${tx},${ty},${mod}`;
    if (this.statics.has(key)) return this.statics.get(key);
    const cols = tx * T, rows = ty * T, px = new Uint32Array(cols * rows).fill(0xffffffff);
    const set = (x, y, v) => { px[y * cols + x] = v; };
    const BLACK = 0xff000000, WHITE = 0xffffffff;
    for (let c = 0; c < 4; c++) {
      const put = (a, b, v) => { const [x, y] = cornerToGrid(c, a + 0.5, b + 0.5, cols, rows); set(Math.floor(x), Math.floor(y), v); };
      for (let b = 2; b < 30; b++) for (let a = 2; a < 30; a++) {
        const r = Math.max(Math.abs(a + 0.5 - FINDER), Math.abs(b + 0.5 - FINDER));
        put(a, b, r < 6 || r > 10 ? BLACK : WHITE);
      }
      headerBits(c, tx, ty, mod).forEach((bit, i) => {
        for (let q = 0; q < 9; q++) put(HEADER_POS[i][0] + (q % 3), HEADER_POS[i][1] + ((q / 3) | 0), bit ? BLACK : WHITE);
      });
    }
    for (let y = 0; y < ty; y++) for (let x = 0; x < tx; x++) {
      if (isCorner(x, y, tx, ty)) continue;
      const { mark, pilots } = knownCells(x, y);
      for (let i = 0; i < mark.length; i++) set(x * T + MARK0 + (i % MARK), y * T + MARK0 + ((i / MARK) | 0), mark[i] > 0 ? WHITE : BLACK);
      PILOT_CELLS.forEach((p, i) => {
        const v = MODS[mod].planes === 1 ? (pilots[i] & 1 ? 7 : 0) : pilots[i];
        set(x * T + (p % T), y * T + ((p / T) | 0), 0xff000000 | (v & 1 ? 255 : 0) | (v & 2 ? 0xff00 : 0) | (v & 4 ? 0xff0000 : 0));
      });
    }
    this.statics.set(key, px);
    return px;
  }
  /** Next frame; each call consumes fresh fountain packets. A setup frame only describes the file. */
  next(tx, ty, mod, setup = false) {
    const cols = tx * T, px = new Int32Array(this.template(tx, ty, mod).slice().buffer), planes = MODS[mod].planes;
    const total = dataTiles(tx, ty) * planes, metaSlot = (this.frame * 7) % total;
    const pos = Int32Array.from(DATA_CELLS, (c) => ((c / T) | 0) * cols + (c % T));
    let slot = 0;
    const cw = [];
    for (let y = 0; y < ty; y++) for (let x = 0; x < tx; x++) {
      if (isCorner(x, y, tx, ty)) continue;
      for (let p = 0; p < planes; p++, slot++) {
        if (setup) { cw[p] = this.setupCw; continue; }
        if (slot === metaSlot) { cw[p] = this.metaCw; continue; }
        const id = this.nextId; this.nextId = (this.nextId + 1) % META_BASE;
        cw[p] = encodeCodeword(buildInfo(id, this.session, this.fountain.packet(id)));
      }
      paint(px, y * T * cols + x * T, pos, cw, planes);
    }
    if (!setup) this.frame++;
    return { px: new Uint8ClampedArray(px.buffer), cols, rows: ty * T };
  }
}
