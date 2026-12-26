import { Renderer } from './renderer.js';
import { buildMeta } from './protocol.js';
import { gridFor } from './encoder.js';
import { speedLevels, defaultSpeed, topRate, FPS, FAST_HZ, fastHold } from './settings.js';
import { formatBytes, formatTime } from './utils.js';

const $ = (id) => document.getElementById(id);
let worker, renderer, wake, file, about; // about: what buildMeta needs
let screenSize = [0, 0], levels = [], speed = 0, hz = 60; // hz: refresh rate of this screen

/** Pixels the code will have once it fills the screen. iPhones cannot go full screen, so there it is the window. */
function stageSize() {
  const full = document.fullscreenEnabled || document.webkitFullscreenEnabled; let [w, h] = full ? [screen.width, screen.height] : [innerWidth, innerHeight];
  if (navigator.maxTouchPoints > 0 && (w > h) !== (innerWidth > innerHeight)) [w, h] = [h, w]; // iPads report the size unrotated
  return [w, h].map((v) => Math.min(65535, Math.round(v * (devicePixelRatio || 1))));
}

/** The worker reads, packs and checks the file, which takes a while for large ones; this page shows how far it is. */
function send(f) {
  $('pickError').textContent = '';
  if (!f.size) { problem('That file is empty. Choose another one.'); return; }
  if (f.size > 500e6) { problem('That file is larger than 500 MB, the most a browser tab can handle here.'); return; }
  $('prepName').textContent = `${f.name}, ${formatBytes(f.size)}`; progress('Reading the file', 0);
  view('prep'); if (!history.state?.sending) history.pushState({ sending: true }, ''); // the phone's own Back button then leads back here
  speed = 0; measure(true); keepAwake();
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onerror = (e) => problem(`The file could not be prepared (${e.message || 'unknown reason'}). Reload the page and try again.`);
  worker.onmessage = ({ data }) => {
    if (data.error) problem(/memory|allocation/i.test(data.error) ? 'This device has too little memory for that file. Choose a smaller one.' : data.error);
    else if (data.ready) ready(data.about);
    else if (data.step === 'read') progress('Reading the file', data.share * 0.4);
    else if (data.step === 'pack') progress('Making it smaller, so it sends faster', 0.4 + data.share * 0.5);
    else progress('Almost ready', 0.95);
  };
  worker.postMessage({ job: 'encode', file: f, name: f.name || 'file', type: f.type, w: screenSize[0], h: screenSize[1] });
}
function progress(what, share) { if ($('prepStep').textContent !== what) $('prepStep').textContent = what; $('prepFill').style.transform = `scaleX(${share})`; $('prepFill').parentNode.setAttribute('aria-valuenow', Math.round(share * 100)); }
function problem(message) { back(); $('pickError').textContent = message; }
function ready(info) {
  about = info; file = { size: info.rawSize, wire: info.size };
  const canvas = $('screen').cloneNode(); $('screen').replaceWith(canvas); // a fresh canvas and observer for every file
  $('name').textContent = about.name; $('size').textContent = formatBytes(about.rawSize); $('start').textContent = 'Start sending';
  view('setup'); renderer = window.visionWire = new Renderer(canvas, worker); renderer.onresize = draw;
  $('fast').checked = false; if (!measure()) describe(); worker.postMessage({ meta: metaNow() }); // the screen may have been turned meanwhile
  renderer.onrefresh = (v) => { hz = v; $('fastRow').hidden = hz < FAST_HZ; if (hz >= FAST_HZ) { worker.postMessage({ meta: metaNow() }); if (renderer.level?.setup) { renderer.level = null; draw(); } } };
  renderer.start();
}

/** Speeds for this screen; keeps the chosen one when the screen is turned. */
function measure() {
  const size = stageSize(); if (size.join() === screenSize.join() && speed) return false;
  screenSize = size; levels = speedLevels(...size);
  if (!speed) { $('mod').value = 1; $('fps').value = FPS; setSpeed(defaultSpeed(levels, ...size)); } else if (levels[speed - 1]) setSpeed(Math.min(speed, levels.length)); else describe();
  return true;
}
function setSpeed(n) { speed = Math.max(1, Math.min(levels.length, n)); $('cell').value = levels[speed - 1].cellPx; $('mod').value = 1; $('fps').value = FPS; describe(); }
const metaNow = () => buildMeta({ ...about, w: screenSize[0], h: screenSize[1], fast: hz >= FAST_HZ });
const isFast = () => hz >= FAST_HZ && $('fast').checked && +$('fps').value === FPS;
const chosen = () => ({ cellPx: Math.max(2, Math.min(60, Math.round(+$('cell').value) || 4)), mod: +$('mod').value });
function describe() {
  const { cellPx, mod } = chosen(), fps = +$('fps').value, custom = cellPx !== levels[speed - 1]?.cellPx || mod !== 1 || fps !== FPS;
  const rate = isFast() ? topRate(gridFor(...screenSize, cellPx), mod, hz / fastHold(hz)) * 0.8 : topRate(gridFor(...screenSize, cellPx), mod, fps) * 0.65; // what usually remains after shutter seams and start-up
  $('speed').textContent = custom ? 'Custom' : speed; $('speed').classList.toggle('custom', custom);
  if ($('speed').dataset.was !== $('speed').textContent) { $('speed').dataset.was = $('speed').textContent; $('speed').animate?.([{ transform: 'scale(.86)' }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,1.6,.4,1)' }); }
  $('slower').disabled = !custom && speed <= 1; $('faster').disabled = !custom && speed >= levels.length;
  if (!file) return;
  $('rate').textContent = rate ? `Takes about ${formatTime(file.wire / rate)} if the camera keeps up.` : 'These cells are too large for this screen.';
}
function draw() { if (!renderer) return; renderer.fps = +$('fps').value; renderer.fast = isFast(); renderer.set(document.body.dataset.view === 'live' ? chosen() : { setup: true }); }

function view(name) {
  document.body.dataset.view = name; $('pick').hidden = name !== 'pick'; $('prep').hidden = name !== 'prep'; $('setup').hidden = name !== 'setup' && name !== 'live'; scrollTo(0, 0);
}
function start() {
  view('live'); draw(); const c = $('code');
  (c.requestFullscreen ? c.requestFullscreen({ navigationUI: 'hide' }) : c.webkitRequestFullscreen ? Promise.resolve(c.webkitRequestFullscreen()) : Promise.resolve()).catch(() => {});
  $('toast').classList.remove('show'); void $('toast').offsetWidth; $('toast').classList.add('show');
}
/** Back to the setup code. The receiver keeps what it has, so Start simply carries on. */
function pause() { if (document.body.dataset.view !== 'live') return; view('setup'); if (document.fullscreenElement) document.exitFullscreen(); draw(); $('start').textContent = 'Continue sending'; }
function leave() { renderer?.stop(); renderer = null; worker?.terminate(); worker = file = null; wake?.release?.(); wake = null; if (document.fullscreenElement) document.exitFullscreen(); view('pick'); $('file').value = $('photo').value = ''; }
/** Every way back goes through the browser history, so the button on the page and the one on the phone do the same. */
function back() { if (history.state?.sending) { leave(); history.back(); } else leave(); }
async function keepAwake() { wake = await navigator.wakeLock?.request('screen').catch(() => null); }

$('file').onchange = $('photo').onchange = (e) => e.target.files[0] && send(e.target.files[0]);
$('textForm').onsubmit = (e) => { e.preventDefault(); const t = $('text').value; if (t) send(new File([t], 'message.txt', { type: 'text/plain' })); else $('pickError').textContent = 'Type or paste some text first.'; };
$('slower').onclick = () => setSpeed(speed - ($('speed').classList.contains('custom') ? 0 : 1)); $('faster').onclick = () => setSpeed(speed + ($('speed').classList.contains('custom') ? 0 : 1));
for (const id of ['cell', 'mod', 'fps', 'fast']) $(id).onchange = describe;
$('start').onclick = start; $('change').onclick = $('cancel').onclick = back;
$('back').onclick = (e) => { if (document.body.dataset.view !== 'pick') { e.preventDefault(); back(); } };
addEventListener('popstate', () => { if (document.body.dataset.view === 'live') { pause(); history.pushState({ sending: true }, ''); } else if (worker) leave(); });
if (history.state?.sending) history.replaceState(null, ''); // reloaded: the file is gone
$('code').onclick = pause;
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) pause(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') pause(); });
addEventListener('resize', () => { if (worker && document.body.dataset.view === 'setup' && measure()) { worker.postMessage({ meta: metaNow() }); renderer.level = null; draw(); } });
const drop = $('drop');
addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
addEventListener('dragleave', () => drop.classList.remove('over'));
addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f && !$('pick').hidden) send(f); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && worker) keepAwake(); });
