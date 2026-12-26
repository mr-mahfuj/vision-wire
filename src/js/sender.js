import { Renderer } from './renderer.js';
import { buildMeta } from './protocol.js';
import { gridFor } from './encoder.js';
import { speedLevels, defaultSpeed, topRate, FPS } from './settings.js';
import { crc32, formatBytes, formatTime } from './utils.js';

const $ = (id) => document.getElementById(id);
let worker, renderer, wake, file, about; // about: what buildMeta needs
let screenSize = [0, 0], levels = [], speed = 0;

/** Pixels the code will have once it fills the screen. iPhones cannot go full screen, so there it is the window. */
function stageSize() {
  const full = document.fullscreenEnabled || document.webkitFullscreenEnabled; let [w, h] = full ? [screen.width, screen.height] : [innerWidth, innerHeight];
  if (navigator.maxTouchPoints > 0 && (w > h) !== (innerWidth > innerHeight)) [w, h] = [h, w]; // iPads report the size unrotated
  return [w, h].map((v) => Math.min(65535, Math.round(v * (devicePixelRatio || 1))));
}

async function send(f) {
  $('pickError').textContent = '';
  try {
    const raw = new Uint8Array(await f.arrayBuffer());
    if (!raw.length) throw new Error('That file is empty. Choose another one.');
    if (raw.length > 500e6) throw new Error('That file is larger than 500 MB, the most a browser tab can handle here.');
    let bytes = raw, gzip = false;
    if (raw.length > 200 && typeof CompressionStream !== 'undefined') {
      const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
      if (z.length < raw.length * 0.97) { bytes = z; gzip = true; }
    }
    file = { size: raw.length, wire: bytes.length };
    about = { size: bytes.length, rawSize: raw.length, crc: crc32(bytes), gzip, name: f.name || 'file', type: f.type };
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onerror = (e) => { leave(); $('pickError').textContent = `The encoder did not start (${e.message || 'unknown reason'}). Reload the page and try again.`; };
    const canvas = $('screen').cloneNode(); $('screen').replaceWith(canvas); // a fresh canvas and observer for every file
    $('name').textContent = about.name; $('size').textContent = formatBytes(raw.length);
    view('setup'); renderer = window.visionWire = new Renderer(canvas, worker);
    speed = 0; measure(); const meta = buildMeta({ ...about, w: screenSize[0], h: screenSize[1] });
    renderer.onready = () => { renderer.isReady = true; draw(); renderer.start(); };
    renderer.onresize = () => { if (renderer.isReady) draw(); };
    worker.postMessage({ job: 'encode', bytes, meta, session: (crc32(meta) ^ (Math.random() * 65536)) & 0xffff });
    keepAwake();
  } catch (e) { $('pickError').textContent = e.message; }
}

/** Speeds for this screen; keeps the chosen one when the screen is turned. */
function measure() {
  const size = stageSize(); if (size.join() === screenSize.join() && speed) return false;
  screenSize = size; levels = speedLevels(...size);
  if (!speed) { $('mod').value = 1; $('fps').value = FPS; setSpeed(defaultSpeed(levels, ...size)); } else if (levels[speed - 1]) setSpeed(Math.min(speed, levels.length)); else describe();
  return true;
}
function setSpeed(n) { speed = Math.max(1, Math.min(levels.length, n)); $('cell').value = levels[speed - 1].cellPx; $('mod').value = 1; $('fps').value = FPS; describe(); }
const chosen = () => ({ cellPx: Math.max(2, Math.min(60, Math.round(+$('cell').value) || 4)), mod: +$('mod').value });
function describe() {
  const { cellPx, mod } = chosen(), fps = +$('fps').value, custom = cellPx !== levels[speed - 1]?.cellPx || mod !== 1 || fps !== FPS;
  const rate = topRate(gridFor(...screenSize, cellPx), mod, fps) * 0.65; // what usually remains after shutter seams and start-up
  $('speed').textContent = custom ? 'Custom' : speed; $('speed').classList.toggle('custom', custom);
  if ($('speed').dataset.was !== $('speed').textContent) { $('speed').dataset.was = $('speed').textContent; $('speed').animate?.([{ transform: 'scale(.86)' }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,1.6,.4,1)' }); }
  $('slower').disabled = !custom && speed <= 1; $('faster').disabled = !custom && speed >= levels.length;
  $('rate').textContent = rate ? `Takes about ${formatTime(file.wire / rate)} if the camera keeps up.` : 'These cells are too large for this screen.';
}
function draw() { renderer.fps = +$('fps').value; renderer.set(document.body.dataset.view === 'live' ? chosen() : { setup: true }); }

function view(name) { document.body.dataset.view = name; $('pick').hidden = name !== 'pick'; $('setup').hidden = name === 'pick'; }
function start() {
  view('live'); draw(); const c = $('code');
  (c.requestFullscreen ? c.requestFullscreen({ navigationUI: 'hide' }) : c.webkitRequestFullscreen ? Promise.resolve(c.webkitRequestFullscreen()) : Promise.resolve()).catch(() => {});
  $('toast').classList.remove('show'); void $('toast').offsetWidth; $('toast').classList.add('show');
}
/** Back to the setup code. The receiver keeps what it has, so Start simply carries on. */
function pause() { if (document.body.dataset.view !== 'live') return; view('setup'); if (document.fullscreenElement) document.exitFullscreen(); draw(); }
function leave() { renderer?.stop(); worker?.terminate(); worker = null; wake?.release?.(); wake = null; if (document.fullscreenElement) document.exitFullscreen(); view('pick'); $('file').value = ''; }
async function keepAwake() { wake = await navigator.wakeLock?.request('screen').catch(() => null); }

$('file').onchange = (e) => e.target.files[0] && send(e.target.files[0]);
$('textForm').onsubmit = (e) => { e.preventDefault(); const t = $('text').value; if (t) send(new File([t], 'message.txt', { type: 'text/plain' })); else $('pickError').textContent = 'Type or paste some text first.'; };
$('slower').onclick = () => setSpeed(speed - ($('speed').classList.contains('custom') ? 0 : 1)); $('faster').onclick = () => setSpeed(speed + ($('speed').classList.contains('custom') ? 0 : 1));
for (const id of ['cell', 'mod', 'fps']) $(id).onchange = describe;
$('start').onclick = start; $('change').onclick = leave; $('code').onclick = pause;
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) pause(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') pause(); });
addEventListener('resize', () => { if (worker && document.body.dataset.view === 'setup' && measure()) { worker.postMessage({ meta: buildMeta({ ...about, w: screenSize[0], h: screenSize[1] }) }); renderer.level = null; if (renderer.isReady) draw(); } });
const drop = $('drop');
addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
addEventListener('dragleave', () => drop.classList.remove('over'));
addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f && !$('pick').hidden) send(f); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && worker) keepAwake(); });
