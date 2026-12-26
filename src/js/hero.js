// The one big animation: a small picture leaves the laptop cell by cell and builds up on the phone.
const canvas = document.getElementById('hero'), g = canvas.getContext('2d'), still = matchMedia('(prefers-reduced-motion: reduce)');
const N = 16, COLOURS = { s: '#22c7f2', y: '#ffd43b', m: '#e43dc1', b: '#2b3fe0', g: '#1fc98b', w: '#ffffff', r: '#ff4d5e' };
const PICTURE = ['ssssssssssssssss', 'sssssssssssyyyss', 'ssswwsssssyyyyys', 'sswwwwwsssyyyyys', 'ssssssssssyyyyys', 'sssssmssssyyyyss', 'ssssmmmssssssmss', 'sssmmmmmsssmmmms', 'ssmmwmmmmsmmmmmm', 'smmmmmmbmmmbmmmm', 'mmmmmbbbbbbbbmmm', 'bbbbbbbbbbbbbbbb', 'ggggbbbggggggbbb', 'gggggggggggggggg', 'ggrggggggrgggggg', 'gggggrggggggggrg'];
const cells = PICTURE.flatMap((row, y) => [...row].map((c, x) => ({ x, y, c: COLOURS[c], delay: Math.random() * 0.75, bend: Math.random() - 0.5, noise: Object.values(COLOURS)[(Math.random() * 7) | 0] })));
const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2), LOOP = 9000;
let W, H, ink, surface, line;
function measure() {
  const d = Math.min(devicePixelRatio || 1, 2); W = canvas.clientWidth; H = canvas.clientHeight; canvas.width = W * d; canvas.height = H * d; g.setTransform(d, 0, 0, d, 0, 0);
  const s = getComputedStyle(document.documentElement); [ink, surface, line] = ['--ink', '--surface', '--line'].map((v) => s.getPropertyValue(v).trim());
}
const box = (x, y, w, h, r, fill) => { g.fillStyle = fill; g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); g.fill(); };
function draw(t) { // t in ms within one loop
  const u = Math.min(W / 30, H / 21), ox = (W - 29 * u) / 2, oy = (H - 19 * u) / 2, A = u, B = u * 0.42, ax = ox + u, ay = oy + u, bx = ox + 21 * u, by = oy + 7.4 * u;
  g.clearRect(0, 0, W, H);
  box(ax - u * 0.6, ay - u * 0.6, 17.2 * u, 16.2 * u + u, u * 0.6, ink); box(ox - u * 0.9, oy + 17.4 * u, 19.8 * u, u, u * 0.5, line); box(ax, ay, 16 * u, 16 * u, 0, surface);
  box(bx - u * 0.45, by - u * 1.3, 16 * B + u * 0.9, 16 * B + u * 4, u * 0.9, ink); box(bx, by, 16 * B, 16 * B + u * 1.7, 0, surface);
  const p = Math.max(0, Math.min(1, (t - 900) / 5200)), flying = [];
  for (const c of cells) {
    const k = Math.max(0, Math.min(1, (p - c.delay) / 0.25));
    if (k < 1) { g.fillStyle = t > 500 && t < 6400 && k === 0 && (((t / 160) | 0) + c.x * 3 + c.y * 5) % 4 === 0 ? c.noise : c.c; if (k === 0) g.fillRect(ax + c.x * A, ay + c.y * A, A + 0.5, A + 0.5); }
    if (k === 1) { g.fillStyle = c.c; g.fillRect(bx + c.x * B, by + c.y * B, B + 0.5, B + 0.5); } else if (k > 0) flying.push([c, ease(k)]);
  }
  for (const [c, k] of flying) {
    const x0 = ax + c.x * A, y0 = ay + c.y * A, x1 = bx + c.x * B, y1 = by + c.y * B, z = A + (B - A) * k;
    g.fillStyle = c.c; g.fillRect(x0 + (x1 - x0) * k, y0 + (y1 - y0) * k + Math.sin(k * Math.PI) * c.bend * 9 * u, z, z);
  }
  if (t > 8300) { g.globalAlpha = (t - 8300) / 700; g.fillStyle = surface; g.fillRect(bx, by, 16 * B + 0.5, 16 * B + 0.5); for (const c of cells) { g.fillStyle = c.c; g.fillRect(ax + c.x * A, ay + c.y * A, A + 0.5, A + 0.5); } g.globalAlpha = 1; }
}
let raf, seen = true;
const tick = (now) => { draw(now % LOOP); raf = seen && !still.matches ? requestAnimationFrame(tick) : 0; };
function restart() { cancelAnimationFrame(raf); measure(); if (still.matches) draw(3400); else raf = requestAnimationFrame(tick); }
new ResizeObserver(restart).observe(canvas); still.addEventListener('change', restart);
new MutationObserver(restart).observe(document.documentElement, { attributeFilter: ['data-theme'] });
new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) restart(); }).observe(canvas);
