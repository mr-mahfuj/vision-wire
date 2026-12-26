// One file, three jobs (chosen by the first message):
//   encode    file bytes -> frames              (sender)
//   decode    sampled frames -> packets          (receiver, several in parallel)
//   assemble  packets -> file                    (receiver)
import { FrameEncoder } from './encoder.js';
import { TileDecoder } from './decoder.js';
import { FountainDecoder, PAYLOAD } from './fec.js';
import { parseMeta, META_BASE, SETUP_ID } from './protocol.js';
import { crc32 } from './utils.js';

const REC = 8 + PAYLOAD; // id u32, session u32, payload
const jobs = {
  encode({ bytes, meta, session }) {
    const enc = new FrameEncoder(bytes, meta, session);
    postMessage({ ready: true });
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
        if (id === SETUP_ID && meta) { const { w, h } = parseMeta(body); meta.w = w; meta.h = h; }
        if (id >= META_BASE) { if (!meta) { meta = parseMeta(body); fd = new FountainDecoder(meta.size); for (const [i, b] of early) { fd.add(i, b); fresh++; } early.clear(); } }
        else if (fd) { if (fd.add(id, body)) fresh++; }
        else if (early.size < 60000) early.set(id, body);
      }
      if (session < 0) return;
      const name = meta && { name: meta.name, size: meta.rawSize, wire: meta.size, w: meta.w, h: meta.h };
      if (!fd?.complete) { postMessage({ session, meta: name, fresh, progress: fd ? fd.progress : 0, waiting: early.size }); return; }
      let bytes = fd.result(); const m = meta; finished = session; reset(-1);
      if (crc32(bytes) !== m.crc) { finished = -1; postMessage({ error: 'The file arrived damaged. Starting over.' }); return; }
      if (m.gzip) bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
      else bytes = bytes.slice();
      postMessage({ done: { bytes, name: m.name, type: m.type, wire: m.size } }, [bytes.buffer]);
    };
  },
};
let handle = null;
onmessage = ({ data }) => {
  if (!handle) { handle = jobs[data.job](data); return; }
  handle(data);
};
