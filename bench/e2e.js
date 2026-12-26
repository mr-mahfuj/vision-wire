// End-to-end test with the real pages in real Chrome:
//   sender.html draws frames -> simulated screen/camera (channel.js) -> video file ->
//   Chrome's fake webcam -> receiver.html -> received bytes compared with the original.
// usage: node bench/e2e.js [camera] [cellPx] [fileKB] [frames]     needs Google Chrome
// MODE=60 films at 60 fps; MODE=120 also uses a 120 Hz screen in the sender's 60 fps mode.
// THROTTLE=6 slows the receiving page down.
// ADVICE=1 stops at the first tip shown during the transfer.
// GPU='--use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist' uses real graphics hardware (Linux);
// REUSE=1 OUT=dir replays the previous camera video.
import { spawn, fork } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { Channel, CAMERAS } from './channel.js';
const self = import.meta.filename, tmp = process.env.OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'vw-'));
if (process.argv[2] === '--render') { // child: simulate some camera frames
  const { cam, ks, count, opts, camFps, txFps } = JSON.parse(process.argv[3]), ch = new Channel({ ...CAMERAS[cam], ...opts, chroma420: false, seed: ks[0] + 1 }), { W, H } = ch;
  const get = (i) => fs.readFileSync(path.join(tmp, `tx${Math.max(0, Math.min(count - 1, i))}.rgba`));
  for (const k of ks) {
    const { data } = ch.capture(get, 0.004 + k / camFps, txFps), out = Buffer.alloc(W * H * 1.5), w = W / 2;
    for (let i = 0; i < W * H; i++) out[i] = 16 + 0.257 * data[i * 4] + 0.504 * data[i * 4 + 1] + 0.098 * data[i * 4 + 2] + 0.5;
    for (let y = 0; y < H / 2; y++) for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0; for (const o of [0, 1, W, W + 1]) { const i = (y * 2 * W + x * 2 + o) * 4; r += data[i] / 4; g += data[i + 1] / 4; b += data[i + 2] / 4; }
      out[W * H + y * w + x] = 128 - 0.148 * r - 0.291 * g + 0.439 * b + 0.5; out[W * H * 1.25 + y * w + x] = 128 + 0.439 * r - 0.368 * g - 0.071 * b + 0.5;
    }
    fs.writeFileSync(path.join(tmp, `cam${k}.yuv`), out);
  }
  process.exit(0);
}
const [cam = '1080p good', cell = '4', kb = '400', nf = '36'] = process.argv.slice(2), SETUP = 75, count = +nf + SETUP, MODE = +process.env.MODE || 30, camFps = MODE > 30 ? 60 : 30, txFps = MODE === 120 ? 40 : 30, TXSETUP = Math.floor((SETUP * txFps) / camFps), TX = Math.ceil((count * txFps) / camFps) + 2, PORT = 8123, kids = [];
const done = (code) => { kids.forEach((k) => k.kill()); process.exit(code); }; process.on('uncaughtException', (e) => { console.error(e); done(1); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function chrome(port, url, size, extra = []) {
  const p = spawn('google-chrome', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${tmp}/prof${port}`, `--window-size=${size}`, '--no-first-run', '--hide-scrollbars', '--enable-unsafe-swiftshader', ...(process.env.GPU ?? '').split(' ').filter(Boolean), ...extra, url], { stdio: 'ignore' }); kids.push(p);
  let t; for (let i = 0; i < 100 && !t; i++) { await sleep(150); t = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === 'page' && x.url.startsWith('http'))).catch(() => null); }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); let id = 0; const wait = new Map();
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') console.log('PAGE ERROR', m.params.exceptionDetails.exception?.description); };
  const cmd = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  await cmd('Runtime.enable');
  const ev = async (expression) => { const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
  const shot = async (name) => fs.writeFileSync(path.join(tmp, name), Buffer.from((await cmd('Page.captureScreenshot')).result.data, 'base64'));
  return { cmd, ev, shot, p };
}
kids.push(spawn(process.execPath, ['serve.js', '--http'], { env: { ...process.env, PORT }, stdio: 'ignore' })); await sleep(400);
let data = Buffer.from(Array.from({ length: +kb * 1000 }, (_, i) => (Math.imul(i + 7, 0x9e3779b1) ^ (i * i)) >>> 13)); for (let i = 0; i < data.length; i++) data[i] ^= Math.random() * 256;
if (process.env.REUSE) data = fs.readFileSync(path.join(tmp, 'sample.bin')); else fs.writeFileSync(path.join(tmp, 'sample.bin'), data);

const reuse = process.env.REUSE && fs.existsSync(path.join(tmp, 'cam.y4m')); // replay the previous camera video
if (!reuse) {
const tx = await chrome(9331, `http://localhost:${PORT}/sender.html`, '1920,1080');
await tx.cmd('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, screenWidth: 1920, screenHeight: 1080, deviceScaleFactor: 1, mobile: false });
if (MODE === 120) { await tx.cmd('Page.enable'); await tx.cmd('Page.addScriptToEvaluateOnNewDocument', { source: 'let n=0;window.requestAnimationFrame=(f)=>{n=Math.max(n+1000/120,performance.now());return setTimeout(()=>f(n),n-performance.now())}' }); await tx.cmd('Page.reload'); } // a 120 Hz screen
await sleep(700); while (await tx.ev('document.readyState') !== 'complete') await sleep(100);
const root = (await tx.cmd('DOM.getDocument')).result.root.nodeId, node = (await tx.cmd('DOM.querySelector', { nodeId: root, selector: '#file' })).result.nodeId;
await tx.cmd('DOM.setFileInputFiles', { nodeId: node, files: [path.join(tmp, 'sample.bin')] });
await sleep(1500); await tx.shot('sender.png');
const grab = async (i) => { const b = Buffer.from(await tx.ev(`(()=>{const c=visionWire.canvas,o=document.createElement('canvas');o.width=1920;o.height=1080;const x=o.getContext('2d');x.fillStyle='#777';x.fillRect(0,0,1920,1080);const r=c.getBoundingClientRect();x.drawImage(c,Math.round(r.left),Math.round(r.top));const d=x.getImageData(0,0,1920,1080).data;let s='';for(let i=0;i<d.length;i+=32768)s+=String.fromCharCode.apply(null,d.subarray(i,i+32768));return btoa(s)})()`), 'base64'); if (b.length !== 1920 * 1080 * 4) throw new Error(`canvas is ${b.length} bytes`); fs.writeFileSync(path.join(tmp, `tx${i}.rgba`), b); };
await grab(0); for (let i = 1; i < TXSETUP; i++) fs.copyFileSync(path.join(tmp, 'tx0.rgba'), path.join(tmp, `tx${i}.rgba`));
if (+cell) await tx.ev(`document.getElementById('cell').value=${+cell};document.getElementById('cell').dispatchEvent(new Event('change'))`);
if (MODE === 120) { console.log('60 fps switch offered:', await tx.ev(`!document.getElementById('fastRow').hidden`), await tx.ev(`document.getElementById('rate').textContent`)); await tx.ev(`document.getElementById('fast').click()`); await tx.shot('sender-fast.png'); console.log('switched on:', await tx.ev(`document.getElementById('rate').textContent`)); }
await tx.ev(`document.getElementById('start').click()`); await sleep(900);
console.log('sender', await tx.ev(`JSON.stringify(visionWire.level)`), (await tx.ev(`(async()=>{const a=visionWire.shown,t=performance.now();await new Promise(r=>setTimeout(r,2000));return (visionWire.shown-a)*1000/(performance.now()-t)})()`)).toFixed(1), 'frames/s'); console.log('stage', await tx.ev(`[innerWidth,innerHeight,visionWire.w,visionWire.h,screen.width,screen.height].join()`)); await tx.shot('sender-full.png'); await tx.ev('visionWire.stop()');
for (let i = TXSETUP; i < TX; i++) { await tx.ev(`(async()=>{const r=visionWire;while(!r.queue.length)await new Promise(f=>setTimeout(f,5));r.show(r.queue.shift());r.fill()})()`); await grab(i); }
tx.p.kill(); console.log('captured', TX, 'sender frames');
const J = 7; await Promise.all(Array.from({ length: J }, (_, j) => new Promise((r, x) => fork(self, ['--render', JSON.stringify({ cam, camFps, txFps, count: TX, ks: Array.from({ length: count }, (_, k) => k).filter((k) => (k < 4 || k >= SETUP - 3 ? k % J === j : false)), opts: { readout: camFps === 60 ? 0.014 : 0.022, exposure: 0.01, slip: MODE === 120 ? 0 : 8, scan: MODE === 120 ? 1 / 120 : 1 / 60 } })], { env: { ...process.env, OUT: tmp } }).on('exit', (c) => (c ? x(new Error('render failed')) : r())))));
for (let k = 4; k < SETUP - 3; k++) fs.copyFileSync(path.join(tmp, `cam${k % 4}.yuv`), path.join(tmp, `cam${k}.yuv`)); // the setup code stands still
const { W, H } = CAMERAS[cam], fd = fs.openSync(path.join(tmp, 'cam.y4m'), 'w'); fs.writeSync(fd, `YUV4MPEG2 W${W} H${H} F${camFps}:1 Ip A1:1 C420jpeg\n`);
for (let k = 0; k < count; k++) { fs.writeSync(fd, 'FRAME\n'); fs.writeSync(fd, fs.readFileSync(path.join(tmp, `cam${k}.yuv`))); } fs.closeSync(fd);
console.log('camera video ready');
}
const y4m = path.join(tmp, 'cam.y4m');
const rx = await chrome(9332, `http://localhost:${PORT}/receiver.html`, '390,844', ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${y4m}`]);
await rx.cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await sleep(500); await rx.shot('rx-intro.png');
if (process.env.THROTTLE) await rx.cmd('Emulation.setCPUThrottlingRate', { rate: +process.env.THROTTLE }); // a slow phone
if (cam.startsWith('4K')) await rx.ev(`document.getElementById('quality').value='4k30'`);
await rx.ev(`document.getElementById('start').click()`);
let last, seen, run; console.log('GPU:', await rx.ev(`(()=>{const g=document.createElement('canvas').getContext('webgl2');const e=g.getExtension('WEBGL_debug_renderer_info');return g.getParameter(e?e.UNMASKED_RENDERER_WEBGL:g.RENDERER)})()`));
for (let i = 0; i < 150; i++) {
  await sleep(200); if (!seen && (seen = await rx.ev(`document.getElementById('suggest').hidden?'':'suggests Speed '+document.getElementById('number').textContent+' | '+document.getElementById('say').textContent+' | '+document.getElementById('estimate').textContent`))) { console.log(seen); await rx.shot('rx-suggest.png'); } if (!run && (run = await rx.ev(`document.getElementById('percent').textContent>'2'`))) await rx.shot('rx-live.png');
  if (await rx.ev('!!window.visionWireResult')) {
    console.log(last);
    const r = JSON.parse(await rx.ev(`(async()=>{const r=visionWireResult,h=new Uint8Array(await crypto.subtle.digest('SHA-256',r.bytes));return JSON.stringify({name:r.name,secs:r.secs,n:r.bytes.length,h:[...h].map(x=>x.toString(16).padStart(2,'0')).join('')})})()`));
    const { createHash } = await import('node:crypto'), ok = r.h === createHash('sha256').update(data).digest('hex'); await rx.shot('rx-done.png');
    console.log(ok ? 'PASS' : 'FAIL: bytes differ', r.name, r.n, 'bytes in', r.secs.toFixed(2), 's =', Math.round(r.n / r.secs / 1000), 'KB/s'); done(ok ? 0 : 1);
  }
  const tip = process.env.ADVICE && await rx.ev(`document.getElementById('advice').hidden?'':document.getElementById('advice').textContent`); if (tip) { console.log('ADVICE', tip); await rx.shot('rx-advice.png'); done(0); }
  last = (await rx.ev(`document.getElementById('hint').textContent+' '+document.getElementById('advice').textContent+' | '+document.getElementById('percent').textContent+' '+document.getElementById('speed').textContent+' | '+document.getElementById('error').textContent+document.getElementById('detail').textContent.replaceAll('\\n',' ; ')`));
}
await rx.shot('rx-fail.png'); console.log(last,'FAIL: timed out'); done(1);
