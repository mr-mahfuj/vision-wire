import { GlSampler, openCamera, eachFrame } from './camera.js';
import { Locator, cellPass, project } from './locator.js';

import { PAYLOAD } from './fec.js';
import { speedLevels, suggestLevel, levelOf, cameraScale, blurFrom, minCell, topRate } from './settings.js';
import { formatBytes, formatTime } from './utils.js';

const $ = (id) => document.getElementById(id), video = $('video'), overlay = $('overlay');
const NW = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
const spawn = (job) => { const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); w.postMessage({ job }); return w; };
let cam = null, stopFrames = null, sampler, locator, workers = [], assembler, devices = [], devIndex = -1, wake;
let S = null; // statistics of the running transfer
const freshStats = () => ({ t0: 0, rate: 0, recent: [], seen: 0, used: 0, good: 0, total: 0, ms: 0, locMs: 0, model: null, state: 'searching', info: {}, key: '', progress: 0, meta: null, lastLock: 0,
  phase: 'find', setupFrames: 0, blurs: [], blur: undefined, levels: [], pick: null, noise: 0, cell: 0, advice: '', adviceAt: 0, runFrames: 0, tooFast: 99 });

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
    $('intro').hidden = $('result').hidden = true; $('live').hidden = false;
    stopFrames = eachFrame(video, onFrame); paint();
    wake = await navigator.wakeLock?.request('screen').catch(() => null);
  } catch (e) { fail(e); }
}
function fail(e) {
  stopCamera(); S = null; show('intro');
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
  s.lastLock = t; s.used++; w.busy++; s.sampling = (s.sampling || 0) + 1;
  const meta = { cols: m.cols, rows: m.rows, tx: m.tx, ty: m.ty, mod: m.mod, t };
  sampler.sampleAsync(m, cellPass(m.tx, m.ty)).then((data) => { s.sampling--; w.postMessage({ data, ...meta }, [data.buffer]); }, (e) => { s.sampling--; w.busy--; fail(e); });
}
function onDecoded({ packets, stats, t, tx, ty, mod, live }) {
  if (!S) return;
  const s = S; s.ms += (stats.ms - s.ms) * 0.1; s.total = stats.total; s.grid = `${tx}×${ty}, ${mod ? '8 colours' : 'black and white'}`;
  if (stats.good < 0.4 * stats.total) locator.recheck();
  if (packets.length) {
    if (live && s.phase !== 'run') { s.t0 ||= t; s.phase = 'run'; s.runFrames = 0; s.good = stats.good; s.noise = stats.noise; s.advice = ''; } else if (!live && s.phase !== 'setup') { s.phase = 'setup'; s.setupFrames = 0; s.blurs = []; s.pick = null; }
    assembler.postMessage({ packets }, [packets.buffer]);
  }
  s.good += (stats.good - s.good) * 0.1; if (stats.good) s.noise += (stats.noise - s.noise) * 0.1;
  if (s.model) s.cell = cellSize(s.model);
  if (s.phase === 'setup' && stats.good) judgeCamera(stats.noise); else if (s.phase === 'run') { s.runFrames++; if (mod) adviseWhileRunning(tx, ty); }
}
/** Camera pixels per cell. */
function cellSize(m) {
  const at = (u, v) => project(m, u, v), d = (a, b) => (Math.hypot(a[0] - b[0], a[1] - b[1]) * video.videoWidth) / 2, u = m.cols / 2, v = m.rows / 2;
  return Math.min(d(at(u - 10, v), at(u + 10, v)), d(at(u, v - 10), at(u, v + 10))) / 20;
}
const bestScale = () => cameraScale(video.videoWidth, video.videoHeight, S.meta.w, S.meta.h);
/** Setup code in view: work out which Speed this camera can read. A dozen frames settle it, then the number stays put. */
function judgeCamera(noise) {
  const s = S; if (s.pick || !s.meta?.w) return;
  if (++s.setupFrames < 4) return; // let focus and the colour equaliser settle
  s.blurs.push(blurFrom(noise, s.cell)); if (s.blurs.length < 10) return;
  s.levels = speedLevels(s.meta.w, s.meta.h); if (!s.levels.length) return;
  s.blur = s.blurs.sort((a, b) => a - b)[5]; s.pick = suggestLevel(s.levels, bestScale(), s.blur); navigator.vibrate?.(40);
}
/** During the transfer the real picture is known, so correct the first guess, at most once every few seconds.
 *  Blur is only judged on the still code: moving frames that catch a screen change look blurred too. */
function adviseWhileRunning(tx, ty) {
  const s = S, now = performance.now(); if (s.runFrames < 45 || now - s.adviceAt < 4000 || !s.meta?.w) return;
  s.adviceAt = now; s.levels = speedLevels(s.meta.w, s.meta.h); if (!s.levels.length) return;
  const cur = levelOf(s.levels, tx, ty), share = s.good / s.total, scale = s.cell / cur.cellPx, left = ((1 - s.progress) * s.meta.wire) / Math.max(1, s.rate); let to = null;
  if (share < 0.3) { if (scale > 0.8 * bestScale()) { to = s.levels[Math.max(1, Math.min(cur.speed - 1, s.pick?.speed ?? 99)) - 1]; s.tooFast = Math.min(s.tooFast, cur.speed); } } // too fine although the screen fills the picture
  else if (share > 0.7 && left > 12) { const p = suggestLevel(s.levels, scale, s.blur); if (p.speed > cur.speed && cur.speed + 1 < s.tooFast) to = s.levels[cur.speed]; }
  s.advice = !to || to.speed === cur.speed ? '' : `${to.speed > cur.speed ? 'This camera can go faster.' : 'This is too fast for the camera.'} Tap the other screen, set Speed to ${to.speed} and start again. Nothing received is lost.`;
}
function onAssembled(d) {
  if (!S) return;
  if (d.done) { finish(d.done); return; }
  if (d.error) { $('hint').textContent = d.error; S.t0 = 0; return; }
  const now = performance.now(); S.recent.push([now, d.fresh]); while (S.recent.length && now - S.recent[0][0] > 2000) S.recent.shift();
  S.progress = d.progress; if (d.meta) S.meta = d.meta;
}

function hint() {
  const s = S, now = performance.now();
  if (s.state !== 'locked') return now - s.lastLock < 700 ? '' : s.state === 'partial' ? 'Almost there. Get all four corner squares in view.' : s.phase === 'run' ? 'Point the camera back at the other screen.' : 'Point the camera at the code on the other device.';
  if (s.phase === 'find') return s.cell && s.cell < 2.5 ? 'Move closer.' : 'Code found. Hold still.';
  if (s.phase === 'setup') return s.pick ? '' : 'Checking your camera. Hold still.';
  const m = s.model, W = video.videoWidth, H = video.videoHeight, c = [project(m, 0, 0), project(m, m.cols, 0)];
  const across = Math.abs(c[1][0] - c[0][0]) > Math.abs(c[1][1] - c[0][1]), wide = across ? m.cols > m.rows : m.rows > m.cols, share = s.good / Math.max(1, s.total);
  if (share > 0.6) return 'Hold steady.';
  if (s.cell < minCell(s.blur) * 1.1) { if (wide !== W > H) return 'Turn this device sideways to see the screen larger.'; if (s.meta?.w && s.cell / (s.meta.w / m.cols) < 0.8 * bestScale()) return 'Move closer, until the screen fills the picture.'; }
  return share < 0.3 ? 'Hold steady and let the picture focus.' : 'Hold a little steadier for more speed.';
}
function show(phase) { document.body.dataset.phase = phase; for (const id of ['intro', 'live', 'result']) $(id).hidden = id !== phase; }
const text = (id, v) => { if ($(id).textContent !== v) $(id).textContent = v; };
function paint() {
  if (!S) return; const s = S, now = performance.now();
  if (now - (s.painted || 0) > 200) {
    s.painted = now; if (s.state === 'locked' && now - s.lastLock > 600) s.state = 'searching';
    document.body.dataset.phase = s.phase; $('suggest').hidden = !(s.phase === 'setup' && s.pick); $('run').hidden = s.phase !== 'run' && !s.progress;
    const h = hint(); text('hint', h); $('hint').hidden = !h;
    if (s.pick) { text('number', String(s.pick.speed)); text('estimate', `${s.meta.name}, ${formatBytes(s.meta.size)}. Takes about ${formatTime(((1 - s.progress) * s.meta.wire) / (topRate(s.pick) * 0.65))}.`); }
    const pc = Math.floor(s.progress * 100); text('percent', `${pc}%`); $('fill').style.transform = `scaleX(${s.progress})`; $('fill').parentNode.setAttribute('aria-valuenow', pc);
    const fresh = s.recent.filter((r) => now - r[0] < 2000), span = fresh.length > 1 ? Math.max(500, now - fresh[0][0]) : 0;
    s.rate = span ? (fresh.reduce((a, r) => a + r[1], 0) * PAYLOAD * 1000) / span : 0;
    text('speed', s.phase !== 'run' ? 'Paused' : s.rate > 100 ? `${formatBytes(s.rate)}/s, ${formatTime(((1 - s.progress) * s.meta.wire) / s.rate)} left` : ''); text('fname', s.meta ? `${s.meta.name}, ${formatBytes(s.meta.size)}` : '');
    $('advice').hidden = !s.advice || s.phase !== 'run'; text('advice', s.advice);
    text('detail', `Camera ${video.videoWidth}×${video.videoHeight}, ${Math.round(cam?.track.getSettings().frameRate || 0)} fps, ${s.used} of ${s.seen} pictures used\nGrid ${s.grid || 'not seen yet'}, ${s.cell.toFixed(1)} camera pixels per cell\nBlocks read ${Math.round(s.good)} of ${s.total}, noise ${s.noise.toFixed(3)}, blur ${Math.round(s.blur || 0)}\nLocate ${s.locMs.toFixed(0)} ms, decode ${s.ms.toFixed(0)} ms, ${NW} workers`);
  }
  const W = video.videoWidth, H = video.videoHeight, g = overlay.getContext('2d');
  if (W && overlay.width !== W) { overlay.width = W; overlay.height = H; } else if (overlay.height !== H && H) overlay.height = H;
  g.clearRect(0, 0, overlay.width, overlay.height); g.lineWidth = Math.max(3, W / 300); g.lineJoin = 'round'; g.strokeStyle = '#ffd43b';
  if (S.state === 'locked' && S.model) {
    const m = S.model, at = (u, v) => { const [x, y] = project(m, u, v); return [(x + 1) * W / 2, y * W / 2 + H / 2]; };
    g.beginPath(); for (const [u, v] of [[0, 0], [m.cols, 0], [m.cols, m.rows], [0, m.rows]]) g.lineTo(...at(u, v)); g.closePath(); g.stroke();
  } else for (const [x, y] of S.info.finders || []) { g.beginPath(); g.arc(x * W, y * H, W / 60, 0, 7); g.stroke(); }
  if (stopFrames) requestAnimationFrame(paint);
}

let url;
function finish({ bytes, name, type, wire }) {
  const secs = Math.max(0.05, (performance.now() - (S.t0 || performance.now())) / 1000); stopCamera(); navigator.vibrate?.(120);
  const blob = new Blob([bytes], { type: type || 'application/octet-stream' }); URL.revokeObjectURL(url); url = URL.createObjectURL(blob);
  show('result'); $('rname').textContent = name; $('rinfo').textContent = `${formatBytes(bytes.length)} in ${secs.toFixed(1)} seconds (${formatBytes(wire / secs)}/s). Every byte checked.`;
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
