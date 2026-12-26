// Draws frames on the sender's screen: whole device pixels only, evenly paced.
import { gridFor } from './encoder.js';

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
  /** All usable cell sizes for this screen, coarsest first. */
  levels() {
    const out = [];
    for (let c = 40; c >= 2; c--) {
      const g = gridFor(this.w, this.h, c); if (g.tx < 3 || g.ty < 2 || g.tx * g.ty < 8 || g.tx * g.ty > 420) continue;
      if (out.length && out[out.length - 1].tx === g.tx && out[out.length - 1].ty === g.ty) continue; // same grid, larger cells win
      out.push(g);
    }
    return out;
  }
  setLevel(level) { // { tx, ty, cellPx, mod }
    if (this.level && ['tx', 'ty', 'cellPx', 'mod'].every((k) => this.level[k] === level[k])) return;
    this.level = level; this.tag++; this.queue = []; this.asked = 0; this.dirty = true; this.fill();
  }
  fill() { while (this.queue.length + this.asked < 5) { this.asked++; this.worker.postMessage({ tx: this.level.tx, ty: this.level.ty, mod: this.level.mod, tag: this.tag }); } }
  start() {
    if (this.running) return; this.running = true; let last = 0, prev = 0, refresh = 16.7;
    const tick = (t) => {
      if (!this.running) return; requestAnimationFrame(tick);
      const dt = t - prev; prev = t;
      if (dt > 3 && dt < 40) refresh += (dt - refresh) * 0.05;
      // Hold every 8th frame one refresh longer. Otherwise a 30 fps camera can stay in step with
      // the screen and photograph the change-over between two frames at the same spot forever.
      const hold = this.shown % 8 === 0 && this.fps < 60 ? refresh : 0;
      if (t - last < 1000 / this.fps + hold - refresh / 2 || !this.level) return;
      const f = this.queue.shift(); if (!f) return;
      last = t; this.show(f); this.fill();
    };
    requestAnimationFrame(tick);
  }
  stop() { this.running = false; }
  show(f) {
    const { canvas, ctx, small, sctx, w, h } = this, c = this.level.cellPx;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; this.dirty = true; }
    if (this.dirty) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); this.dirty = false; }
    if (small.width !== f.cols || small.height !== f.rows) { small.width = f.cols; small.height = f.rows; }
    sctx.putImageData(new ImageData(f.px, f.cols, f.rows), 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, (w - f.cols * c) >> 1, (h - f.rows * c) >> 1, f.cols * c, f.rows * c);
    this.shown++;
  }
}
