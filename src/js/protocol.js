// Frame geometry and packet format. Everything both sides must agree on lives here.
//
// A frame is a grid of tx * ty tiles, each T*T cells. The four corner tiles hold a QR-style
// finder and a small header naming the grid, so the receiver configures itself.
// Every other tile is self-contained: marker + pilots + 1 or 3 LDPC codewords, each with its
// own packet id and checksum. If the camera catches half of one frame and half of the next
// (rolling shutter), both halves are still used.
import { rng, crc16, crc32 } from './utils.js';
import { innerCode, PAYLOAD } from './fec.js';

export const T = 40, MARK = 6, MARK0 = 17, N_CODE = 1536, INFO = 144;
export const FINDER = 16;               // finder centre, cells from the outer corner
export const MODS = [
  { name: 'Black & white', planes: 1 },
  { name: 'Colour', planes: 3 },
];
export const META_BASE = 0xffff00;      // packet ids from here on describe the file
export const SETUP_ID = META_BASE + 1;  // same description, shown in the still setup code

/* ---------- tile layout ---------- */
const cellsFree = [];
for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
  if (x < MARK0 || x >= MARK0 + MARK || y < MARK0 || y >= MARK0 + MARK) cellsFree.push(y * T + x);
}
{ const r = rng(77); for (let i = cellsFree.length - 1; i > 0; i--) { const j = r() % (i + 1); [cellsFree[i], cellsFree[j]] = [cellsFree[j], cellsFree[i]]; } }
export const DATA_CELLS = Uint16Array.from(cellsFree.slice(0, N_CODE));
export const PILOT_CELLS = Uint16Array.from(cellsFree.slice(N_CODE));   // 28 known colours
const SCRAMBLE = (() => { const r = rng(4242); return Uint8Array.from({ length: N_CODE * 3 }, () => (r() >>> 9) & 1); })();
export const SCRAMBLE_WORDS = [0, 1, 2].map((p) => { const w = new Uint32Array(N_CODE / 32); for (let i = 0; i < N_CODE; i++) if (SCRAMBLE[p * N_CODE + i]) w[i >> 5] |= 1 << (i & 31); return w; });
export const scrambleBit = (plane, i) => SCRAMBLE[plane * N_CODE + i];

const marks = new Map();
/** Known cells of tile (x, y): marker (black/white, for alignment) and pilots (colours). */
export function knownCells(x, y) {
  const key = x * 256 + y;
  let m = marks.get(key);
  if (!m) {
    const r = rng(key * 131 + 9), mark = new Int8Array(MARK * MARK);
    do { for (let i = 0; i < mark.length; i++) mark[i] = (r() >>> 11) & 1 ? 1 : -1; }
    while (Math.abs(mark.reduce((a, b) => a + b, 0)) > 4);
    const pilots = Uint8Array.from(PILOT_CELLS, () => (r() >>> 8) & 7);
    marks.set(key, (m = { mark, pilots }));
  }
  return m;
}

/* ---------- corner tiles ---------- */
export const HEADER_POS = [];
for (let i = 0; i < 11; i++) for (const o of [34, 37]) HEADER_POS.push([1 + 3 * i, o], [o, 1 + 3 * i]);
for (const a of [34, 37]) for (const b of [34, 37]) HEADER_POS.push([a, b]);

/** Local corner coordinates -> grid cell coordinates. Works on continuous values, too. */
export function cornerToGrid(c, a, b, cols, rows) {
  return c === 0 ? [a, b] : c === 1 ? [cols - b, a] : c === 2 ? [cols - a, rows - b] : [b, rows - a];
}
export function headerBits(corner, tx, ty, mod) {
  const d = [0xa0 | corner, tx, ty, mod], c = crc16(d);
  const all = [...d, c >> 8, c & 255];
  return all.flatMap((v, i) => Array.from({ length: 8 }, (_, k) => (((v ^ (0x35 * (i + 1))) >> k) & 1)));
}
export function parseHeader(bits) {
  const v = [0, 1, 2, 3, 4, 5].map((i) => { let x = 0; for (let k = 0; k < 8; k++) x |= bits[i * 8 + k] << k; return (x ^ (0x35 * (i + 1))) & 255; });
  if ((v[0] & 0xfc) !== 0xa0 || crc16(v.slice(0, 4)) !== ((v[4] << 8) | v[5]) || !MODS[v[3]]) return null;
  return { corner: v[0] & 3, tx: v[1], ty: v[2], mod: v[3] };
}
export const isCorner = (x, y, tx, ty) => (x === 0 || x === tx - 1) && (y === 0 || y === ty - 1);
export const dataTiles = (tx, ty) => tx * ty - 4;

/* ---------- packets ---------- */
/** 5 byte header (id, session) + payload + crc24, padded into 144 information bytes. */
export function buildInfo(id, session, payload) {
  const b = new Uint8Array(INFO);
  b[0] = id; b[1] = id >> 8; b[2] = id >> 16; b[3] = session; b[4] = session >> 8;
  b.set(payload, 5);
  const c = crc32(b, 0, 5 + PAYLOAD);
  b[141] = c; b[142] = c >> 8; b[143] = c >> 16;
  return b;
}
export function parseInfo(b) {
  const c = crc32(b, 0, 141);
  if (b[141] !== (c & 255) || b[142] !== ((c >> 8) & 255) || b[143] !== ((c >> 16) & 255)) return null;
  return { id: b[0] | (b[1] << 8) | (b[2] << 16), session: b[3] | (b[4] << 8), payload: b.slice(5, 141) };
}
/** 144 information bytes -> 1536 code bits, packed into 48 words. */
export function encodeCodeword(info) {
  const w = new Uint32Array(N_CODE / 32);
  new Uint8Array(w.buffer).set(info);
  return innerCode().encodeWords(w);
}

export function buildMeta({ size, rawSize, crc, gzip, name, type, w = 0, h = 0, fast = false }) {
  const b = new Uint8Array(PAYLOAD), d = new DataView(b.buffer);
  d.setUint32(0, size); d.setUint32(4, rawSize); d.setUint32(8, crc); b[12] = (gzip ? 1 : 0) | (fast ? 2 : 0); // fast: the sender's screen can use a 60 fps camera
  d.setUint16(13, w); d.setUint16(15, h); // sender's screen, so that the receiver can suggest a Speed
  const enc = new TextEncoder(), cut = (s, n) => { let e = enc.encode(s); while (e.length > n) { s = [...s].slice(0, -1).join(''); e = enc.encode(s); } return e; };
  const t = cut(type || '', 40);
  const dot = name.lastIndexOf('.'), ext = dot > 0 && name.length - dot < 10 ? name.slice(dot) : '';
  const en = enc.encode(ext), n = cut(name.slice(0, name.length - ext.length), PAYLOAD - 19 - t.length - en.length);
  b[17] = t.length; b[18] = n.length + en.length;
  b.set(t, 19); b.set(n, 19 + t.length); b.set(en, 19 + t.length + n.length);
  return b;
}
export function parseMeta(b) {
  const d = new DataView(b.buffer, b.byteOffset), dec = new TextDecoder();
  return { size: d.getUint32(0), rawSize: d.getUint32(4), crc: d.getUint32(8), gzip: !!(b[12] & 1), fast: !!(b[12] & 2), w: d.getUint16(13), h: d.getUint16(15),
    type: dec.decode(b.subarray(19, 19 + b[17])), name: dec.decode(b.subarray(19 + b[17], 19 + b[17] + b[18])) };
}
