// Draws frames on the sender's screen: whole device pixels only, evenly paced.
import { gridFor } from './encoder.js';
import { setupGrid, fastHold } from './settings.js';

export class Renderer {
  constructor(canvas, worker) {
    Object.assign(this, { canvas, worker, ctx: canvas.getContext('2d', { alpha: false }), queue: [], asked: 0, tag: 0, fps: 30, level: null, shown: 0 });
    this.small = document.createElement('canvas'); this.sctx = this.small.getContext('2d');
    worker.onmessage = ({ data }) => {
      if (data.ready) { this.onready?.(); return; }
      if (data.tag !== this.tag) return;
      this.asked--; this.queue.push(data);
    };
    new ResizeObserver(([e]) => {
      const b = e.devicePixelContentBoxSize?.[0], dpr = devicePixelRatio || 1;
      this.w = b ? b.inlineSize : Math.round(e.contentRect.width * dpr); this.h = b ? b.blockSize : Math.round(e.contentRect.height * dpr);
      this.onresize?.();
    }).observe(canvas);
  }
  /** setting: { cellPx, mod }, or { setup: true } for the still setup code. The grid follows from the space there is. */
  set(setting) {
    this.setting = setting; if (!this.w || !this.h) return;
    let level;
    if (setting.setup) level = { ...(setupGrid(this.w, this.h) ?? { tx: 3, ty: 3, cellPx: Math.max(1, Math.floor(Math.min(this.w, this.h) / 120)) }), mod: 1, setup: true };
    else {
      let { cellPx } = setting, g = gridFor(this.w, this.h, cellPx);
      while ((g.tx < 2 || g.ty < 2 || g.tx * g.ty < 8) && cellPx > 1) g = gridFor(this.w, this.h, --cellPx);
      level = { ...g, mod: setting.mod, setup: false };
    }
    if (this.level && ['tx', 'ty', 'cellPx', 'mod', 'setup'].every((k) => this.level[k] === level[k])) { if (level.setup && this.still) this.show(this.still); this.dirty = true; return; }
    this.level = level; this.still = null; this.tag++; this.queue = []; this.asked = 0; this.dirty = true; this.fill();
  }
  fill() {
    const { tx, ty, mod, setup } = this.level, want = setup ? (this.still ? 0 : 1) : 5;
    while (this.queue.length + this.asked < want) { this.asked++; this.worker.postMessage({ tx, ty, mod, setup, tag: this.tag }); }
  }
  start() {
    if (this.running) return; this.running = true; let last = 0, prev = 0, refresh = 16.7; const first = [];
    const tick = (t) => {
      if (!this.running) return; requestAnimationFrame(tick);
      const dt = t - prev; prev = t;
      if (dt > 3 && dt < 40) refresh += (dt - refresh) * 0.05;
      if (first.length < 60 && dt < 100 && first.push(dt) === 60) { refresh = first.sort((a, b) => a - b)[30]; this.onrefresh?.(1000 / refresh); }
      // Hold every 8th frame one refresh longer. Otherwise a 30 fps camera can stay in step with
      // the screen and photograph the change-over between two frames at the same spot forever.
      const hold = this.shown % 8 === 0 && this.fps < 60 ? refresh : 0;
      const stay = this.fast ? fastHold(1000 / refresh) * refresh : 1000 / this.fps + hold;
      if (t - last < stay - refresh / 2 || !this.level) return;
      const f = this.queue.shift(); if (!f) return;
      last = t; if (this.level.setup) this.still = f;
      this.show(f); this.fill();
    };
    requestAnimationFrame(tick);
  }
  stop() { this.running = false; }
  show(f) {
    const { canvas, ctx, small, sctx, w, h } = this, c = this.level.cellPx;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; this.dirty = true; }
    if (this.dirty || this.level.setup) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); this.dirty = false; }
    if (small.width !== f.cols || small.height !== f.rows) { small.width = f.cols; small.height = f.rows; }
    sctx.putImageData(new ImageData(f.px, f.cols, f.rows), 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, (w - f.cols * c) >> 1, (h - f.rows * c) >> 1, f.cols * c, f.rows * c);
    this.shown++;
  }
}
