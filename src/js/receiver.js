import { GlSampler, openCamera, eachFrame } from './camera.js';
import { Locator, cellPass, project } from './locator.js';

import { PAYLOAD } from './fec.js';
import { formatBytes } from './utils.js';

const $ = (id) => document.getElementById(id), video = $('video'), overlay = $('overlay');
const NW = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
const spawn = (job) => { const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); w.postMessage({ job }); return w; };
let cam = null, stopFrames = null, sampler, locator, workers = [], assembler, devices = [], devIndex = -1, wake;
let S = null; // statistics of the running transfer
const freshStats = () => ({ t0: 0, levels: new Map(), recent: [], seen: 0, used: 0, good: 0, total: 0, ms: 0, locMs: 0, model: null, state: 'searching', info: {}, key: '', progress: 0, meta: null, lastLock: 0 });

/** Called on page load already, so that the first camera frames do not wait for compilation. */
function startWorkers() {
  if (workers.length) return;
  workers = Array.from({ length: NW }, () => { const w = spawn('decode'); w.busy = 0; w.onmessage = ({ data }) => { w.busy--; onDecoded(data); }; w.onerror = fail; return w; });
  assembler = spawn('assemble'); assembler.onmessage = ({ data }) => onAssembled(data); assembler.onerror = fail;
}

async function start() {
  $('error').textContent = '';
  try {
    sampler ??= new GlSampler(); stopCamera();
    cam = await openCamera($('quality').value, devIndex >= 0 ? devices[devIndex]?.deviceId : undefined);
    video.srcObject = cam.stream; await video.play();
    devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); $('flip').hidden = devices.length < 2;
    const ec = cam.caps.exposureCompensation, ex = $('exposure'); $('expo').hidden = !ec;
    if (ec) { ex.min = ec.min; ex.max = ec.max; ex.step = ec.step || 0.1; ex.value = cam.track.getSettings().exposureCompensation ?? 0; }
    startWorkers();
    locator = new Locator(); S = freshStats(); assembler.postMessage({ clear: true });
    $('intro').hidden = $('result').hidden = true; $('live').hidden = false; $('best').hidden = true;
    stopFrames = eachFrame(video, onFrame); paint();
    wake = await navigator.wakeLock?.request('screen').catch(() => null);
  } catch (e) { fail(e); }
}
function fail(e) {
  stopCamera(); $('intro').hidden = false; $('live').hidden = true;
  $('error').textContent = e.name === 'NotAllowedError' ? 'Camera access was refused. Allow it in the browser settings for this page, then try again.' : e.name === 'NotFoundError' ? 'No camera was found on this device.' : e.message || 'Something went wrong starting the receiver.';
}
function stopCamera() { stopFrames?.(); stopFrames = null; cam?.stream.getTracks().forEach((t) => t.stop()); cam = null; wake?.release?.(); wake = null; }

function onFrame() {
  const s = S; s.seen++;
  const w = workers.reduce((a, b) => (b.busy < a.busy ? b : a)); if (w.busy > 1 || s.sampling > 1) return; // phone cannot keep up: skip, the fountain code does not mind
  const t = performance.now(); let m;
  try { sampler.upload(video); s.info = {}; m = locator.locate(sampler, s.info); } catch (e) { fail(e); return; }
  s.state = m ? 'locked' : s.info.state; s.model = m; s.locMs += (performance.now() - t - s.locMs) * 0.1;
  if (!m) return;
  s.t0 ||= t; s.lastLock = t; s.used++; w.busy++; s.sampling = (s.sampling || 0) + 1;
  const meta = { cols: m.cols, rows: m.rows, tx: m.tx, ty: m.ty, mod: m.mod };
  sampler.sampleAsync(m, cellPass(m.tx, m.ty)).then((data) => { s.sampling--; w.postMessage({ data, ...meta }, [data.buffer]); }, (e) => { s.sampling--; w.busy--; fail(e); });
}
function onDecoded({ packets, stats, tx, ty, mod }) {
  if (!S) return; const now = performance.now();
  S.good += (stats.good - S.good) * 0.15; S.total = stats.total; S.ms += (stats.ms - S.ms) * 0.1; if (stats.good < 0.4 * stats.total) locator.recheck();
  // useful rate per grid, so that the best one can be recommended
  const key = `${tx}×${ty}${mod ? '' : ' black & white'}`; let l = S.levels.get(key); if (!l) S.levels.set(key, (l = { n: 0, t: 0, last: 0, frames: 0, visits: 0 }));
  if (S.key === key && now - l.last < 400) l.t += now - l.last; else l.visits++;
  l.last = now; l.n += stats.good; l.frames++; S.key = key;
  if (packets.length) { assembler.postMessage({ packets }, [packets.buffer]); }
}
function onAssembled(d) {
  if (!S) return;
  if (d.done) { finish(d.done); return; }
  if (d.error) { $('hint').textContent = d.error; S.t0 = 0; return; }
  const now = performance.now(); S.recent.push([now, d.fresh]); while (S.recent.length && now - S.recent[0][0] > 2000) S.recent.shift();
  S.progress = d.progress; S.meta = d.meta;
}

function hint() {
  if (S.state !== 'locked') return S.state === 'partial' && performance.now() - S.lastLock > 700 ? 'Almost. Get all four corner squares in view' : "Point the camera at the sender's screen";
  if (!S.total) return 'Sender found. Hold steady';
  const m = S.model, W = video.videoWidth, H = video.videoHeight, p = [[0, 0], [m.cols, 0], [m.cols, m.rows], [0, m.rows]].map(([u, v]) => project(m, u, v));
  const e = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * W / 2, cell = Math.min(e(p[0], p[1]) / m.cols, e(p[1], p[2]) / m.rows), rate = S.good / Math.max(1, S.total);
  if (rate > 0.6) return 'Receiving. Hold steady';
  const across = Math.abs(p[1][0] - p[0][0]) > Math.abs(p[1][1] - p[0][1]), wide = across ? m.cols > m.rows : m.rows > m.cols;
  const box = Math.max(...p.map((q) => q[0])) - Math.min(...p.map((q) => q[0]));
  if (wide !== W > H && cell < 3) return 'Turn this device sideways to see the screen larger';
  if (cell < 2.2 && box < 1.6) return 'Move closer';
  if (rate < 0.2) return cell < 2.6 ? 'Pick a grid with fewer tiles on the sender' : 'Hold steady and let the picture focus';
  return 'Receiving. Move closer or hold steadier for more speed';
}
function paint() {
  if (!S) return; const now = performance.now();
  if (now - (S.painted || 0) > 200) {
    S.painted = now; if (S.state === 'locked' && now - S.lastLock > 600) S.state = 'searching';
    $('hint').textContent = hint(); $('percent').textContent = `${Math.floor(S.progress * 100)}%`; $('fill').style.width = `${S.progress * 100}%`;
    const fresh = S.recent.filter((r) => now - r[0] < 2000), span = fresh.length > 1 ? Math.max(500, now - fresh[0][0]) : 0;
    $('speed').textContent = span ? `${formatBytes((fresh.reduce((a, r) => a + r[1], 0) * PAYLOAD * 1000) / span)}/s` : '';
    $('fname').textContent = S.meta ? `${S.meta.name}, ${formatBytes(S.meta.size)}` : '';
    const ls = [...S.levels].filter(([, l]) => l.t > 500).map(([k, l]) => [k, (l.n * PAYLOAD * 1000) / l.t]).sort((a, b) => b[1] - a[1]);
    $('best').hidden = S.levels.size < 3 || ls.length < 3; if (ls[0]) $('best').textContent = `Fastest grid for this camera: ${ls[0][0]} (${formatBytes(ls[0][1])}/s). Choose it on the sender.`;
    if (S.model) $('detail').textContent = `camera ${video.videoWidth}×${video.videoHeight} at ${Math.round(cam?.track.getSettings().frameRate || 0)} fps, ${S.used}/${S.seen} frames used\ngrid ${S.key || '–'}, ${Math.round(S.good)}/${S.total} codewords per frame\nlocate ${S.locMs.toFixed(0)} ms, decode ${S.ms.toFixed(0)} ms on ${NW} workers\n${ls.map(([k, r]) => `${k}: ${formatBytes(r)}/s`).join('\n')}`;
  }
  const W = video.videoWidth, H = video.videoHeight, g = overlay.getContext('2d');
  if (W && overlay.width !== W) { overlay.width = W; overlay.height = H; } else if (overlay.height !== H && H) overlay.height = H;
  g.clearRect(0, 0, overlay.width, overlay.height); g.lineWidth = Math.max(3, W / 300); g.strokeStyle = g.fillStyle = '#7fffd4';
  if (S.state === 'locked' && S.model) {
    const m = S.model, at = (u, v) => { const [x, y] = project(m, u, v); return [(x + 1) * W / 2, y * W / 2 + H / 2]; };
    g.beginPath(); for (const [u, v] of [[0, 0], [m.cols, 0], [m.cols, m.rows], [0, m.rows]]) g.lineTo(...at(u, v)); g.closePath(); g.stroke();
  } else for (const [x, y] of S.info.finders || []) { g.beginPath(); g.arc(x * W, y * H, W / 60, 0, 7); g.stroke(); }
  if (stopFrames) requestAnimationFrame(paint);
}

let url;
function finish({ bytes, name, type, wire }) {
  const secs = Math.max(0.05, (performance.now() - S.t0) / 1000); stopCamera(); navigator.vibrate?.(120);
  const blob = new Blob([bytes], { type: type || 'application/octet-stream' }); URL.revokeObjectURL(url); url = URL.createObjectURL(blob);
  $('live').hidden = true; $('result').hidden = false; $('rname').textContent = name; $('rinfo').textContent = `${formatBytes(bytes.length)} in ${secs.toFixed(1)} s (${formatBytes(wire / secs)}/s), checksum verified`;
  $('save').href = url; $('save').download = name;
  const img = /^image\/(png|jpeg|gif|webp|avif)$/.test(type), txt = type === 'text/plain' && bytes.length < 200000; $('rimg').hidden = !img; if (img) $('rimg').src = url; else $('rimg').removeAttribute('src');
  $('rtext').hidden = $('copy').hidden = !txt; $('rtext').textContent = txt ? new TextDecoder().decode(bytes) : '';
  overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height); window.visionWireResult = { bytes, name, secs, wire }; S = null;
}

startWorkers(); try { sampler = new GlSampler(); } catch { /* reported when the camera starts */ }
$('start').onclick = start; $('again').onclick = start;
$('copy').onclick = async () => { await navigator.clipboard.writeText($('rtext').textContent); $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy text'; }, 1500); };
$('quality').onchange = () => { if (cam) start(); };
$('flip').onclick = () => { const id = cam?.track.getSettings().deviceId; devIndex = (Math.max(0, devices.findIndex((d) => d.deviceId === id)) + 1) % devices.length; start(); };
$('exposure').oninput = (e) => cam?.track.applyConstraints({ advanced: [{ exposureCompensation: +e.target.value }] }).catch(() => {});
