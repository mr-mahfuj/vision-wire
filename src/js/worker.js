// One file, three jobs (chosen by the first message):
//   encode    file bytes -> frames              (sender)
//   decode    sampled frames -> packets          (receiver, several in parallel)
//   assemble  packets -> file                    (receiver)
import { FrameEncoder } from './encoder.js';
import { TileDecoder } from './decoder.js';
import { FountainDecoder, PAYLOAD } from './fec.js';
import { buildMeta, parseMeta, META_BASE, SETUP_ID } from './protocol.js';
import { crc32 } from './utils.js';

const REC = 8 + PAYLOAD; // id u32, session u32, payload
/** Reads a file piece by piece. onPart gets the share done, 0 to 1. */
async function readFile(file, onPart) {
  const out = new Uint8Array(file.size); let at = 0;
  for (const r = file.stream().getReader(); ;) {
    const { done, value } = await r.read(); if (done) break;
    if (at + value.length > out.length) throw new Error('The file changed while it was read. Choose it again.');
    out.set(value, at); at += value.length; onPart(at / out.length);
  }
  if (at !== out.length) throw new Error('The file could not be read completely. Choose it again.');
  return out;
}
async function gzip(bytes, onPart = () => {}) {
  const z = new CompressionStream('gzip'), w = z.writable.getWriter(), result = new Response(z.readable).arrayBuffer();
  for (let at = 0; at < bytes.length; at += 1 << 19) { await w.write(bytes.subarray(at, at + (1 << 19))); onPart(Math.min(1, (at + (1 << 19)) / bytes.length)); }
  await w.close(); return new Uint8Array(await result);
}
/** Photos, videos and archives do not get smaller. Three samples tell, which saves many seconds on large files. */
async function worthPacking(bytes) {
  if (bytes.length < 200 || typeof CompressionStream === 'undefined') return false;
  if (bytes.length < 2e6) return true;
  const n = 1 << 17, parts = await Promise.all([0.1, 0.5, 0.9].map((f) => { const at = Math.floor(f * (bytes.length - n)); return gzip(bytes.subarray(at, at + n)); }));
  return parts.reduce((a, p) => a + p.length, 0) < 0.95 * 3 * n;
}

const jobs = {
  async encode({ file, name, type, w, h }) {
    let last = 0; const tell = (step, share) => { const now = performance.now(); if (now - last > 60 || share === 1) { last = now; postMessage({ step, share }); } };
    let bytes = await readFile(file, (p) => tell('read', p)), packed = false; const rawSize = bytes.length;
    if (await worthPacking(bytes)) { const z = await gzip(bytes, (p) => tell('pack', p)); if (z.length < 0.97 * bytes.length) { bytes = z; packed = true; } }
    tell('finish', 1);
    const about = { size: bytes.length, rawSize, crc: crc32(bytes), gzip: packed, name, type };
    const enc = new FrameEncoder(bytes, buildMeta({ ...about, w, h }), (Math.random() * 65536) & 0xffff);
    postMessage({ ready: true, about });
    return ({ tx, ty, mod, setup, tag, meta: changed }) => {
      if (changed) { enc.describe(changed); return; } // the sender's screen was turned
      const f = enc.next(tx, ty, mod, setup); postMessage({ ...f, tag }, [f.px.buffer]); };
  },

  decode() {
    const dec = new TileDecoder();
    return (cells) => {
      const t = performance.now(), { packets, stats } = dec.decode(cells), out = new Uint8Array(packets.length * REC), d = new DataView(out.buffer);
      packets.forEach((p, i) => { d.setUint32(i * REC, p.id); d.setUint32(i * REC + 4, p.session); out.set(p.payload, i * REC + 8); });
      postMessage({ packets: out, stats: { ...stats, ms: performance.now() - t }, t: cells.t, tx: cells.tx, ty: cells.ty, mod: cells.mod, live: packets.some((p) => p.id !== SETUP_ID) }, [out.buffer]);
    };
  },

  assemble() {
    let session = -1, meta = null, fd = null, early = new Map(), finished = -1, rival = 0;
    const reset = (s) => { session = s; meta = fd = null; early = new Map(); rival = 0; };
    return async ({ packets, clear }) => {
      if (clear) { finished = -1; reset(-1); return; }
      const d = new DataView(packets.buffer); let fresh = 0;
      for (let o = 0; o < packets.length; o += REC) {
        const id = d.getUint32(o), s = d.getUint32(o + 4), body = packets.slice(o + 8, o + REC);
        if (s === finished) continue;
        if (s !== session) { if (session < 0 || ++rival > 20) reset(s); else continue; } else rival = 0;
        if (id === SETUP_ID && meta) { const { w, h, fast } = parseMeta(body); Object.assign(meta, { w, h, fast }); }
        if (id >= META_BASE) { if (!meta) { meta = parseMeta(body); fd = new FountainDecoder(meta.size); for (const [i, b] of early) { fd.add(i, b); fresh++; } early.clear(); } }
        else if (fd) { if (fd.add(id, body)) fresh++; }
        else if (early.size < 60000) early.set(id, body);
      }
      if (session < 0) return;
      const name = meta && { name: meta.name, size: meta.rawSize, wire: meta.size, w: meta.w, h: meta.h, fast: meta.fast };
      if (!fd?.complete) { postMessage({ session, meta: name, fresh, progress: fd ? fd.progress : 0, waiting: early.size }); return; }
      postMessage({ saving: true, fresh }); let bytes = fd.result(); const m = meta; finished = session; reset(-1);
      if (crc32(bytes) !== m.crc) { finished = -1; postMessage({ error: 'The file arrived damaged. Starting over.' }); return; }
      if (m.gzip) bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
      else bytes = bytes.slice();
      postMessage({ done: { bytes, name: m.name, type: m.type, wire: m.size } }, [bytes.buffer]);
    };
  },
};
let handle = null;
onmessage = async ({ data }) => {
  if (!handle) { try { handle = await jobs[data.job](data); } catch (e) { postMessage({ error: e.message || String(e) }); } return; }
  handle(data);
};
