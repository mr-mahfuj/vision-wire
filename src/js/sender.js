import { Renderer } from './renderer.js';
import { buildMeta, dataTiles, MODS } from './protocol.js';
import { PAYLOAD } from './fec.js';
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

function listLevels() {
  const sel = $('level'), old = sel.value, all = renderer.levels();
  sel.replaceChildren(...all.map((g) => new Option(`${g.tx}×${g.ty}`, `${g.tx}×${g.ty}`)));
  if (!all.length) { $('rate').textContent = 'This window is too small. Enlarge it or go full screen.'; return; }
  // One steady default: cells of about 1/384 of the screen width, which most phone cameras resolve.
  const usual = all.filter((g) => g.cellPx >= renderer.w / 384).pop() ?? all[0];
  sel.value = [...sel.options].some((o) => o.value === old) ? old : `${usual.tx}×${usual.ty}`;
  apply();
}
function apply() {
  const mod = +$('mod').value, v = $('level').value;
  renderer.fps = +$('fps').value;
  const g = renderer.levels().find((l) => `${l.tx}×${l.ty}` === v); renderer.setLevel({ ...g, mod });
  $('rate').textContent = `Up to ${formatBytes(dataTiles(g.tx, g.ty) * MODS[mod].planes * PAYLOAD * renderer.fps)}/s · ${g.cellPx} px cells`;
}
function stop() {
  renderer?.stop(); worker?.terminate(); worker = null; wake?.release?.(); wake = null;
  if (document.fullscreenElement) document.exitFullscreen(); $('stage').classList.remove('full'); $('stage').hidden = true; $('pick').hidden = false; $('file').value = '';
}

$('file').onchange = (e) => e.target.files[0] && send(e.target.files[0]);
$('textForm').onsubmit = (e) => { e.preventDefault(); const t = $('text').value; if (t) send(new File([t], 'message.txt', { type: 'text/plain' })); else $('pickError').textContent = 'Type some text first.'; };
for (const id of ['level', 'mod', 'fps']) $(id).onchange = apply;
$('stop').onclick = stop;
$('full').onclick = () => { const s = $('stage'); if (s.requestFullscreen) s.requestFullscreen().catch(() => s.classList.add('full')); else s.classList.add('full'); }; // iPhone has no element fullscreen
$('stage').addEventListener('click', (e) => { if (e.target.id !== 'screen') return; if (document.fullscreenElement) document.exitFullscreen(); else $('stage').classList.remove('full'); });
const drop = $('drop');
addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
addEventListener('dragleave', () => drop.classList.remove('over'));
addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f && !$('pick').hidden) send(f); });
document.addEventListener('visibilitychange', async () => { if (!document.hidden && worker) wake = await navigator.wakeLock?.request('screen').catch(() => null); });
