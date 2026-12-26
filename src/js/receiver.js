import { GlSampler, openCamera, setRate, eachFrame } from './camera.js';
import { Locator, cellPass, project } from './locator.js';
import { PAYLOAD } from './fec.js';
import { speedLevels, suggestLevel, levelOf, cameraScale, blurFrom, minCell, topRate } from './settings.js';
import { formatBytes, formatTime, speedStats } from './utils.js';

const $ = (id) => document.getElementById(id), video = $('video'), overlay = $('overlay');
const NW = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
const spawn = (job) => { const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); w.postMessage({ job }); return w; };
let cam = null, stopFrames = null, sampler, locator, workers = [], assembler, devices = [], devIndex = -1, wake;
let S = null; // statistics of the running transfer
const freshStats = () => ({ t0: 0, rate: 0, recent: [], seen: 0, used: 0, good: 0, total: 0, ms: 0, locMs: 0, model: null, state: 'searching', info: {}, key: '', progress: 0, meta: null, lastLock: 0,
  phase: 'find', setupFrames: 0, blurs: [], blur: undefined, levels: [], pick: null, noise: 0, cell: 0, advice: '', adviceAt: 0, runFrames: 0, tooFast: 99, log: [], last: null, camFps: 0, times: [], usedAt: [], fast: false, slowed: false, judged: false });

/** Called on page load already, so that the first camera frames do not wait for compilation. */
function startWorkers() {
  if (workers.length) return;
  workers = Array.from({ length: NW }, () => { const w = spawn('decode'); w.busy = 0; w.onmessage = ({ data }) => { w.busy--; onDecoded(data); }; w.onerror = fail; return w; });
  assembler = spawn('assemble'); assembler.onmessage = ({ data }) => onAssembled(data); assembler.onerror = fail;
}

async function start() {
  const keep = S; // changing the camera during a transfer keeps what has arrived
  $('error').textContent = ''; busy(true);
  try {
    sampler ??= new GlSampler(); stopCamera();
    cam = await openCamera($('quality').value, devIndex >= 0 ? devices[devIndex]?.deviceId : undefined);
    video.srcObject = cam.stream; await video.play();
    devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); $('flip').hidden = devices.length < 2;
    const ec = cam.caps.exposureCompensation, ex = $('exposure'); $('expo').hidden = !ec;
    if (ec) { ex.min = ec.min; ex.max = ec.max; ex.step = ec.step || 0.1; ex.value = cam.track.getSettings().exposureCompensation ?? 0; }
    startWorkers();
    locator = new Locator();
    if (keep) Object.assign(keep, { model: null, state: 'searching', key: '', blurs: [], blur: undefined, setupFrames: 0, pick: null, advice: '', tooFast: 99, painted: 0, sampling: 0, times: [], usedAt: [], fast: false, slowed: false, judged: false }); else assembler.postMessage({ clear: true });
    S = keep ?? freshStats(); show('live'); if (!history.state?.filming) history.pushState({ filming: true }, ''); // the phone's own Back button then stops the camera
    stopFrames = eachFrame(video, onFrame); paint();
    wake = await navigator.wakeLock?.request('screen').catch(() => null);
  } catch (e) { fail(e); } finally { busy(false); }
}
function busy(on) { for (const id of ['start', 'again', 'flip']) $(id).disabled = on; $('start').classList.toggle('busy', on); $('start').lastElementChild.textContent = on ? 'Opening camera' : 'Open camera'; }
function stop() { stopCamera(); S = null; assembler?.postMessage({ clear: true }); if ($('settings').open) $('settings').close(); show('intro'); }
/** Every way back goes through the browser history, so the button on the page and the one on the phone do the same. */
function back() { if (history.state?.filming) history.back(); else stop(); }
function fail(e) {
  stop(); if (history.state?.filming) history.back();
  $('error').textContent = e.name === 'NotAllowedError' ? 'Camera access was refused. Allow it in the browser settings for this page, then try again.' : e.name === 'NotFoundError' ? 'No camera was found on this device.' : e.message || 'Something went wrong starting the receiver.';
}
function stopCamera() { stopFrames?.(); stopFrames = null; cam?.stream.getTracks().forEach((t) => t.stop()); cam = null; wake?.release?.(); wake = null; }

function onFrame() {
  const s = S; s.seen++; const at = performance.now(); s.times.push(at); if (s.times.length > 90) s.times.shift();
  if (s.seen % 10 === 0) { const gaps = s.times.slice(-31).map((t, i, all) => t - all[i - 1]).slice(1).sort((x, y) => x - y); s.camFps = gaps.length > 8 ? 1000 / gaps[gaps.length >> 1] : 0; } if (s.phase === 'run') keepUp();
  const w = workers.reduce((a, b) => (b.busy < a.busy ? b : a)); if (w.busy > 1 || s.sampling > 1) return; // phone cannot keep up: skip, the fountain code does not mind
  const t = performance.now(); let m;
  try { sampler.upload(video); s.info = {}; m = locator.locate(sampler, s.info); } catch (e) { fail(e); return; }
  s.state = m ? 'locked' : s.info.state; s.model = m; s.locMs += (performance.now() - t - s.locMs) * 0.1;
  if (!m) return;
  s.lastLock = t; s.used++; s.usedAt.push(t); if (s.usedAt.length > 90) s.usedAt.shift(); w.busy++; s.sampling = (s.sampling || 0) + 1;
  const meta = { cols: m.cols, rows: m.rows, tx: m.tx, ty: m.ty, mod: m.mod, t };
  sampler.sampleAsync(m, cellPass(m.tx, m.ty)).then((data) => { s.sampling--; w.postMessage({ data, ...meta }, [data.buffer]); }, (e) => { s.sampling--; w.busy--; fail(e); });
}
function onDecoded({ packets, stats, t, tx, ty, mod, live }) {
  if (!S) return;
  const s = S; s.ms += (stats.ms - s.ms) * 0.1; s.total = stats.total; s.grid = `${tx}×${ty}, ${mod ? '8 colours' : 'black and white'}`;
  if (stats.good < 0.4 * stats.total) locator.recheck();
  if (packets.length) {
    if (live) s.last = { tx, ty, mod };
    if (live && s.phase !== 'run') { s.t0 ||= t; s.phase = 'run'; s.runFrames = 0; s.good = stats.good; s.noise = stats.noise; s.advice = ''; } else if (!live && s.phase !== 'setup') { s.phase = 'setup'; s.setupFrames = 0; s.blurs = []; s.pick = null; s.judged = false; }
    assembler.postMessage({ packets }, [packets.buffer]);
  }
  s.good += (stats.good - s.good) * 0.1; if (stats.good) s.noise += (stats.noise - s.noise) * 0.1;
  if (s.model) s.cell = cellSize(s.model);
  if (s.phase === 'setup' && stats.good) { judgeCamera(stats.noise); judgeRate(); } else if (s.phase === 'run') { s.runFrames++; if (mod) adviseWhileRunning(tx, ty); }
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
/** 60 pictures per second only help a phone that can also read them: do pictures arrive on time, are they read,
 *  and is there time to decode them at the size that is coming? */
function judgeRate() {
  const s = S; if (s.judged || !s.pick || !s.model) return;
  const rate = cam?.track.getSettings().frameRate ?? 0; if (rate < 45) { s.judged = true; return; }
  if (s.times.length < 40) return; // the first pictures come unevenly
  s.judged = true;
  const busy = (s.ms * s.pick.tx * s.pick.ty) / (s.model.tx * s.model.ty) / NW;
  if (s.camFps > 45 && s.usedAt.filter((t) => t >= s.times.at(-20)).length > 14 && busy < 13) s.fast = true; else slowDown();
  s.askedFast = s.fast && s.meta.fast;
}
function slowDown() { S.fast = false; S.slowed = true; S.times = []; S.usedAt = []; if (cam) setRate(cam.track, 30); }
/** Falls back to 30 pictures per second when this device cannot read 60. */
function keepUp() {
  const s = S, span = s.times.at(-1) - s.times[0]; if (s.slowed || !s.fast || s.state !== 'locked' || s.times.length < 90) return;
  if (s.usedAt.filter((t) => t >= s.times[0]).length < 0.55 * s.times.length || span > 2700) slowDown(); // fewer than about 33 per second
}
/** During the transfer the real picture is known, so correct the first guess, at most once every few seconds.
 *  Blur is only judged on the still code: moving frames that catch a screen change look blurred too. */
function adviseWhileRunning(tx, ty) {
  const s = S, now = performance.now(); if (s.runFrames < 45 || now - s.adviceAt < 4000 || !s.meta?.w) return;
  s.adviceAt = now; s.levels = speedLevels(s.meta.w, s.meta.h); if (!s.levels.length) return;
  const cur = levelOf(s.levels, tx, ty), share = s.good / s.total, scale = s.cell / cur.cellPx, left = ((1 - s.progress) * s.meta.wire) / Math.max(1, s.rate); let to = null;
  if (share < 0.3) { if (scale > 0.8 * bestScale()) { to = s.levels[Math.max(1, Math.min(cur.speed - 1, s.pick?.speed ?? 99)) - 1]; s.tooFast = Math.min(s.tooFast, cur.speed); } } // too fine although the screen fills the picture
  else if (share > 0.7 && left > 12) { const p = suggestLevel(s.levels, scale, s.blur); if (p.speed > cur.speed && cur.speed + 1 < s.tooFast) to = s.levels[cur.speed]; }
  if (s.slowed && s.meta.fast && s.askedFast) { s.advice = 'This device cannot keep up with 60 fps. Tap the other screen, switch 60 fps off and start again. Nothing received is lost.'; return; }
  s.advice = !to || to.speed === cur.speed ? '' : `${to.speed > cur.speed ? 'This camera can go faster.' : 'This is too fast for the camera.'} Tap the other screen, set Speed to ${to.speed} and start again. Nothing received is lost.`;
}
function onAssembled(d) {
  if (!S) return;
  if (d.done) { finish(d.done); return; }
  if (d.fresh) S.log.push([performance.now(), d.fresh * PAYLOAD]);
  if (d.saving) { S.t1 = performance.now(); S.progress = 1; S.saving = true; S.painted = 0; return; } // large files take a moment to check and unpack
  if (d.error) { S.saving = false; S.progress = 0; S.t0 = 0; S.log = []; S.note = d.error; S.noteAt = performance.now(); return; }
  const now = performance.now(); S.recent.push([now, d.fresh]); while (S.recent.length && now - S.recent[0][0] > 2000) S.recent.shift();
  S.progress = d.progress; if (d.meta) S.meta = d.meta;
}

function hint() {
  const s = S, now = performance.now();
  if (s.saving) return 'Everything arrived. Putting the file together.'; if (s.note && now - s.noteAt < 5000) return s.note;
  if (s.state !== 'locked') return now - s.lastLock < 700 ? '' : s.state === 'partial' ? 'Almost there. Get all four corner squares in view.' : s.phase === 'run' ? 'Point the camera back at the other screen.' : 'Point the camera at the code on the other device.';
  if (s.phase === 'find') return s.cell && s.cell < 2.5 ? 'Move closer.' : 'Code found. Hold still.';
  if (s.phase === 'setup') return s.judged ? '' : 'Checking your camera. Hold still.';
  const m = s.model, W = video.videoWidth, H = video.videoHeight, c = [project(m, 0, 0), project(m, m.cols, 0)];
  const across = Math.abs(c[1][0] - c[0][0]) > Math.abs(c[1][1] - c[0][1]), wide = across ? m.cols > m.rows : m.rows > m.cols, share = s.good / Math.max(1, s.total);
  if (share > 0.6) return 'Hold steady.';
  if (s.cell < minCell(s.blur) * 1.1) { if (wide !== W > H) return 'Turn this device sideways to see the screen larger.'; if (s.meta?.w && s.cell / (s.meta.w / m.cols) < 0.8 * bestScale()) return 'Move closer, until the screen fills the picture.'; }
  return share < 0.3 ? 'Hold steady and let the picture focus.' : 'Hold a little steadier for more speed.';
}
function show(phase) { document.body.dataset.phase = phase; document.body.classList.toggle('filming', phase === 'live'); for (const id of ['intro', 'live', 'result']) $(id).hidden = id !== phase; }
const text = (id, v) => { if ($(id).textContent !== v) $(id).textContent = v; };
function paint() {
  if (!S) return; const s = S, now = performance.now();
  if (now - (s.painted || 0) > 200) {
    s.painted = now; if (s.state === 'locked' && now - s.lastLock > 600) s.state = 'searching';
    document.body.dataset.phase = s.saving ? 'save' : s.phase; $('suggest').hidden = !(s.phase === 'setup' && s.pick && s.judged); $('sub').hidden = s.phase !== 'find' || !!s.progress; $('run').hidden = s.phase !== 'run' && !s.progress;
    const h = hint(); text('hint', h); $('hint').hidden = !h;
    text('say', `${s.fast && s.meta?.fast ? 'Set this Speed and switch on 60 fps on' : 'Set this Speed on'} the other device, then press Start sending there.`);
    if (s.pick) { text('number', String(s.pick.speed)); text('estimate', `${s.meta.name}, ${formatBytes(s.meta.size)}. Takes about ${formatTime(((1 - s.progress) * s.meta.wire) / (topRate(s.pick) * (s.fast ? (s.meta.fast ? 1.1 : 0.8) : 0.65)))}.`); }
    const pc = Math.floor(s.progress * 100); text('percent', `${pc}%`); $('fill').style.transform = `scaleX(${s.progress})`; $('fill').parentNode.setAttribute('aria-valuenow', pc);
    const fresh = s.recent.filter((r) => now - r[0] < 2000), span = fresh.length > 1 ? Math.max(500, now - fresh[0][0]) : 0;
    s.rate = span ? (fresh.reduce((a, r) => a + r[1], 0) * PAYLOAD * 1000) / span : 0;
    text('speed', s.saving ? '' : s.phase !== 'run' ? 'Paused' : s.rate > 100 ? `${formatBytes(s.rate)}/s, ${formatTime(((1 - s.progress) * s.meta.wire) / s.rate)} left` : ''); text('fname', s.meta ? `${s.meta.name}, ${formatBytes(s.meta.size)}` : '');
    $('advice').hidden = !s.advice || s.phase !== 'run' || !!s.saving; if (!$('advice').hidden && s.state === 'locked') $('hint').hidden = true; // one message at a time text('advice', s.advice);
    text('detail', `Camera ${video.videoWidth}×${video.videoHeight}, ${Math.round(s.camFps)} fps${s.slowed ? ' (60 was too much for this device)' : ''}, ${s.used} of ${s.seen} pictures used\nGrid ${s.grid || 'not seen yet'}, ${s.cell.toFixed(1)} camera pixels per cell\nBlocks read ${Math.round(s.good)} of ${s.total}, noise ${s.noise.toFixed(3)}, blur ${Math.round(s.blur || 0)}\nLocate ${s.locMs.toFixed(0)} ms, decode ${s.ms.toFixed(0)} ms, ${NW} workers`);
  }
  drawCorners();
  if (stopFrames) requestAnimationFrame(paint);
}

/** Corner brackets around the code that was found. They glide, because the picture itself is shown a little late. */
let shownCorners = null;
function drawCorners() {
  const s = S, W = video.videoWidth, H = video.videoHeight, g = overlay.getContext('2d'); if (!W) return;
  const k = Math.min(1, 1000 / Math.max(W, H)), w = Math.round(W * k), h = Math.round(H * k); // sharp enough for lines, light on the phone
  if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h; document.body.style.setProperty('--ar', W / H); }
  g.clearRect(0, 0, w, h); if (s.state !== 'locked' || !s.model || s.saving) { shownCorners = null; return; }
  const m = s.model, now = [[0, 0], [m.cols, 0], [m.cols, m.rows], [0, m.rows]].map(([u, v]) => { const [x, y] = project(m, u, v); return [((x + 1) * w) / 2, (y * w) / 2 + h / 2]; });
  shownCorners = shownCorners ? shownCorners.map((p, i) => p.map((v, j) => v + (now[i][j] - v) * 0.3)) : now;
  g.lineCap = g.lineJoin = 'round'; g.lineWidth = Math.max(5, w / 90); g.strokeStyle = '#ffd43b';
  shownCorners.forEach((p, i) => { const to = (q) => [p[0] + (q[0] - p[0]) * 0.16, p[1] + (q[1] - p[1]) * 0.16]; g.beginPath(); g.moveTo(...to(shownCorners[(i + 3) % 4])); g.lineTo(...p); g.lineTo(...to(shownCorners[(i + 1) % 4])); g.stroke(); });
}

let url, got;
/** What the finished transfer looked like: a bar per moment and the figures. */
function report(s, secs, end, size, wire) {
  const { windows, max, min, paused } = speedStats(s.log, end - secs * 1000, end), rate = (v) => `${formatBytes(v)}/s`, several = windows.length > 2;
  const time = secs < 60 ? `${secs.toFixed(1)} s` : `${Math.floor(secs / 60)} min ${Math.round(secs % 60)} s`, rows = [['Time', time], ['Average speed', rate(wire / secs)]];
  if (several) rows.push(['Fastest', rate(max)], ['Slowest', rate(min)]);
  if (paused >= 1) rows.push(['Paused', `${paused.toFixed(0)} s`]);
  if (s.last && s.meta?.w) { const levels = speedLevels(s.meta.w, s.meta.h), l = levels.find((v) => v.tx === s.last.tx && v.ty === s.last.ty); rows.push(['Speed setting', l && s.last.mod ? String(l.speed) : 'Custom']); }
  if (s.camFps) rows.push(['Camera', `${Math.round(s.camFps)} fps`]);
  rows.push(['Pictures read', `${Math.round((100 * s.used) / Math.max(1, s.seen))}%`]);
  if (wire < size) rows.push(['Sent as', `${formatBytes(wire)}, packed`]);
  $('stats').replaceChildren(...rows.map(([k, v]) => { const d = document.createElement('div'), a = document.createElement('dt'), b = document.createElement('dd'); a.textContent = k; b.textContent = v; d.append(a, b); return d; }));
  const n = Math.min(40, windows.length), bars = Array.from({ length: n }, (_, i) => { const part = windows.slice(Math.floor((i * windows.length) / n), Math.floor(((i + 1) * windows.length) / n)); return part.reduce((a, b) => a + b, 0) / part.length; }), top = Math.max(...bars, 1);
  $('bars').hidden = !several; $('bars').replaceChildren(...bars.map((v) => { const b = document.createElement('i'); b.style.height = `${Math.max(3, (100 * v) / top)}%`; return b; }));
}
function finish({ bytes, name, type, wire }) {
  const end = S.t1 || performance.now(), secs = Math.max(0.05, (end - (S.t0 || end)) / 1000); stopCamera(); navigator.vibrate?.(120);
  const blob = new Blob([bytes], { type: type || 'application/octet-stream' }); URL.revokeObjectURL(url); url = URL.createObjectURL(blob);
  show('result'); $('rname').textContent = name; $('rinfo').textContent = `${formatBytes(bytes.length)}, every byte checked`; report(S, secs, end, bytes.length, wire);
  $('save').href = url; $('save').download = name; $('save').lastElementChild.textContent = 'Save file';
  got = new File([blob], name, { type: blob.type }); $('share').hidden = !(matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [got] }));
  if ($('settings').open) $('settings').close();
  const img = /^image\/(png|jpeg|gif|webp|avif)$/.test(type), txt = type === 'text/plain' && bytes.length < 200000; $('rimg').hidden = !img; if (img) $('rimg').src = url; else $('rimg').removeAttribute('src');
  $('rtext').hidden = $('copy').hidden = !txt; $('rtext').textContent = txt ? new TextDecoder().decode(bytes) : '';
  overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height); window.visionWireResult = { bytes, name, secs, wire }; S = null;
}

startWorkers(); try { sampler = new GlSampler(); } catch { /* reported when the camera starts */ }
$('start').onclick = start; $('again').onclick = start;
const sure = () => !S?.progress || confirm('Stop receiving? What has arrived so far will be lost.');
$('stop').onclick = back; $('back').onclick = (e) => { if (document.body.dataset.phase !== 'intro') { e.preventDefault(); back(); } };
addEventListener('popstate', () => { if (document.body.dataset.phase === 'intro') return; if (sure()) stop(); else history.pushState({ filming: true }, ''); });
if (history.state?.filming) history.replaceState(null, '');
$('tune').onclick = () => $('settings').showModal(); $('closeSettings').onclick = () => $('settings').close();
$('settings').onclick = (e) => { if (e.target === $('settings')) $('settings').close(); }; // a tap beside the sheet
$('save').addEventListener('click', () => { $('save').lastElementChild.textContent = 'Saved. Save again'; });
$('share').onclick = () => navigator.share({ files: [got] }).catch(() => {});
$('copy').onclick = async () => { await navigator.clipboard.writeText($('rtext').textContent); $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy text'; }, 1500); };
$('quality').onchange = () => { if (cam) start(); };
$('flip').onclick = () => { const id = cam?.track.getSettings().deviceId; devIndex = (Math.max(0, devices.findIndex((d) => d.deviceId === id)) + 1) % devices.length; start(); };
$('exposure').oninput = (e) => cam?.track.applyConstraints({ advanced: [{ exposureCompensation: +e.target.value }] }).catch(() => {});
