import { Renderer } from './renderer.js';
import { buildMeta } from './protocol.js';
import { gridFor } from './encoder.js';
import { speedLevels, defaultSpeed, topRate } from './settings.js';
import { crc32, formatBytes } from './utils.js';

const $ = (id) => document.getElementById(id);
let worker, renderer, wake;

async function send(file) {
  $('pickError').textContent = '';
  try {
    const raw = new Uint8Array(await file.arrayBuffer());
    if (!raw.length) throw new Error('That file is empty.');
    if (raw.length > 500e6) throw new Error('That file is larger than 500 MB, which is too much for a browser tab to encode.');
    let bytes = raw, gzip = false;
    if (raw.length > 200 && typeof CompressionStream !== 'undefined') {
      const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
      if (z.length < raw.length * 0.97) { bytes = z; gzip = true; }
    }
    const meta = buildMeta({ size: bytes.length, rawSize: raw.length, crc: crc32(bytes), gzip, name: file.name || 'file', type: file.type });
    worker?.terminate(); worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onerror = (e) => { $('pickError').textContent = `Could not start the encoder: ${e.message}`; stop(); };
    const canvas = $('screen').cloneNode(); $('screen').replaceWith(canvas); // fresh canvas + observer per transfer
    $('pick').hidden = true; $('stage').hidden = false; $('name').textContent = `${file.name || 'file'} · ${formatBytes(raw.length)}${gzip ? ` (${formatBytes(bytes.length)} packed)` : ''}`;
    renderer?.stop(); renderer = new Renderer(canvas, worker); renderer.fps = +$('fps').value; window.visionWire = renderer;
    const both = () => { if (renderer.w && renderer.isReady) { listLevels(); renderer.start(); } };
    renderer.onresize = both; renderer.onready = () => { renderer.isReady = true; both(); };
    worker.postMessage({ job: 'encode', bytes, meta, session: (crc32(meta) ^ (Math.random() * 65536)) & 0xffff });
    wake = await navigator.wakeLock?.request('screen').catch(() => null);
  } catch (e) { $('pickError').textContent = e.message; }
}

let levels = [];
function listLevels() {
  levels = speedLevels(renderer.w, renderer.h);
  if (!levels.length) { $('rate').textContent = 'This window is too small. Enlarge it or go full screen.'; return; }
  const old = +$('speed').value; $('speed').replaceChildren(...levels.map((l) => new Option(l.speed, l.speed)));
  $('speed').value = levels.some((l) => l.speed === old) ? old : defaultSpeed(levels, renderer.w, renderer.h);
  if ($('customise').open) apply(); else fromSpeed();
}
/** Speed fills in the custom fields, so opening them shows what the number stands for. */
function fromSpeed() {
  $('cell').value = levels[$('speed').value - 1].cellPx; $('mod').value = 1; $('fps').value = 30; apply();
}
function apply() {
  const cellPx = Math.max(2, Math.min(60, Math.round(+$('cell').value) || 4)), mod = +$('mod').value, g = gridFor(renderer.w, renderer.h, cellPx);
  renderer.fps = +$('fps').value; renderer.set({ cellPx, mod });
  $('rate').textContent = `${renderer.level.tx}×${renderer.level.ty} tiles, up to ${formatBytes(topRate(g, mod, renderer.fps))}/s`;
}
function stop() {
  renderer?.stop(); worker?.terminate(); worker = null; wake?.release?.(); wake = null;
  if (document.fullscreenElement) document.exitFullscreen(); $('stage').classList.remove('full'); $('stage').hidden = true; $('pick').hidden = false; $('file').value = '';
}

$('file').onchange = (e) => e.target.files[0] && send(e.target.files[0]);
$('textForm').onsubmit = (e) => { e.preventDefault(); const t = $('text').value; if (t) send(new File([t], 'message.txt', { type: 'text/plain' })); else $('pickError').textContent = 'Type some text first.'; };
$('speed').onchange = fromSpeed;
for (const id of ['cell', 'mod', 'fps']) $(id).onchange = apply;
$('stop').onclick = stop;
$('full').onclick = () => { const s = $('stage'); if (s.requestFullscreen) s.requestFullscreen().catch(() => s.classList.add('full')); else s.classList.add('full'); }; // iPhone has no element fullscreen
$('stage').addEventListener('click', (e) => { if (e.target.id !== 'screen') return; if (document.fullscreenElement) document.exitFullscreen(); else $('stage').classList.remove('full'); });
const drop = $('drop');
addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
addEventListener('dragleave', () => drop.classList.remove('over'));
addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f && !$('pick').hidden) send(f); });
document.addEventListener('visibilitychange', async () => { if (!document.hidden && worker) wake = await navigator.wakeLock?.request('screen').catch(() => null); });
