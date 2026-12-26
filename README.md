# vision-wire

Send a file from a screen to a camera. One device shows a moving colour grid, the other films it.
No network, no pairing, no app: two static web pages.

## Run it

```bash
npm start
```

This starts an https server (phones only allow camera access over https) and prints the address to
open on the phone. The certificate is self-made, so the browser warns once. There are no
dependencies and no build step. Hosting `src/` on any https static host, such as GitHub Pages, works too.

1. Sender: open **Send**, choose a file, press **Full screen**, turn screen brightness up.
2. Phone: open **Receive**, start the camera, hold it sideways so all four corner squares are in view.
3. The sender starts on **Auto** and cycles through grids from coarse to fine. The receiver names the
   fastest one for its camera; choose that grid on the sender. Nothing received so far is lost.

## How it works

| Layer | Choice | Why |
|---|---|---|
| Cells | 8 colours, 3 bits per cell | Most decoded bytes on every simulated camera (`bench/modulation.js`) |
| Colour | 3×3×RGB equaliser, relearned on every frame from known cells | Undoes blur, chroma subsampling, white balance and screen differences without calibration |
| Alignment | 4 finders, then a marker in every tile; fits perspective and lens distortion | Dense grids need alignment to a fraction of a cell |
| Tiles | 40×40 cells, each with its own packets and checksums | A photo that shows parts of two frames still yields packets from both |
| Inner code | LDPC, rate 3/4, soft decisions, WebAssembly SIMD (JS fallback) | Repairs noisy cells |
| Outer code | Fountain code, under 2% overhead above 20 KB | Any packets will do, in any order, from any grid. Missed frames are never resent |
| Pacing | 30 fps, every 8th frame held one refresh longer | Stops camera and screen locking in step on the change-over between frames |

`src/js`: `protocol` (layout, packets) · `ldpc`, `fec` · `encoder`, `renderer`, `sender` ·
`camera` (WebGL sampler), `locator`, `decoder`, `kernel` (WASM), `receiver` · `worker`.

## Results

**All numbers come from a simulated screen and camera** (`bench/channel.js`: blur, noise, perspective, lens
distortion, 4:2:0 chroma, rolling shutter, LCD response). Real phones add hand shake, glare, autofocus and
their own image processing, so expect less.

Real pages in Chrome on a laptop with Intel UHD graphics, 1920×1080 sender, timed from the first captured
frame, every file compared byte for byte (`bench/e2e.js`):

| Simulated camera | Grid | File | Whole transfer |
|---|---|---|---|
| 1080p, sharp | 16×9 | 4 MB | 0.89–1.0 MB/s |
| 720p, soft and noisy | 9×5 | 400 KB | 325 KB/s |
| 480p, soft, noisy, distorted | 6×3 | 150 KB | 113 KB/s |
| 4K, sharp | 24×13 | 2.4 MB | about 0.6 MB/s, limited by this laptop's CPU |

Colour against black and white at the same grid: three times the speed on every camera, as long as a cell
covers about 2.5 camera pixels or more. Below that, choose a coarser grid or black and white.

Not tested yet: real phones, Safari, Firefox. The receiver needs WebGL 2.

## Tests

```bash
npm test                                   # codec self-tests, 2 s
node bench/e2e.js '1080p good' 3 1300 42   # real pages in Chrome with a simulated camera feed, ~1 min
node bench/sweep.js density                # grid sizes x cameras, ~1.5 min
node bench/seam.js                         # sender pacing, ~1 min
```
