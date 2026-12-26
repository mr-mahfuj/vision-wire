// Camera access and the WebGL sampler. The GPU reads the full-resolution video and hands
// back only what the decoder needs: a small luma image, marker patches, one pixel per cell.
import { T } from './protocol.js';

const VERT = `#version 300 es
void main(){ vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2); gl_Position = vec4(p*2.-1.,0,1); }`;
const LUMA = `#version 300 es
precision highp float; uniform sampler2D img; uniform vec2 size; out vec4 o;
float l(float x){ vec2 p = (vec2(floor(gl_FragCoord.x)*4.+x+.5, gl_FragCoord.y))/size, d=.25/size; const vec3 w=vec3(.299,.587,.114);
  return dot(w, texture(img,p+d).rgb+texture(img,p-d).rgb+texture(img,p+vec2(d.x,-d.y)).rgb+texture(img,p+vec2(-d.x,d.y)).rgb)/4.; }
void main(){ o = vec4(l(0.),l(1.),l(2.),l(3.)); }`;
const GRID = `#version 300 es
precision highp float; precision highp int; uniform sampler2D img; uniform vec2 size, grid; uniform float h[8], k, px[10], py[10], origin, stepv; uniform int per; out vec4 o;
vec2 project(vec2 c){
  float w = h[6]*c.x+h[7]*c.y+1.; vec2 q = vec2(h[0]*c.x+h[1]*c.y+h[2], h[3]*c.x+h[4]*c.y+h[5])/w;
  float r = dot(q,q); q *= 1.-k*r+3.*k*k*r*r;
  float a = c.x/grid.x*2.-1., b = c.y/grid.y*2.-1.;
  float t[10]; t[0]=1.; t[1]=a; t[2]=b; t[3]=a*a; t[4]=a*b; t[5]=b*b; t[6]=a*a*a; t[7]=a*a*b; t[8]=a*b*b; t[9]=b*b*b;
  for(int i=0;i<10;i++) q += vec2(px[i],py[i])*t[i];
  return vec2((q.x+1.)*.5, (q.y*size.x*.5+size.y*.5)/size.y); }
void main(){
  ivec2 i = ivec2(gl_FragCoord.xy), tile = i/per; vec2 c = vec2(tile)*${T}.+origin+vec2(i-tile*per)*stepv; float q = stepv*.22;
  o = (texture(img,project(c+vec2(-q,-q)))+texture(img,project(c+vec2(q,-q)))+texture(img,project(c+vec2(-q,q)))+texture(img,project(c+vec2(q,q))))*.25; o.a = 1.; }`;

export class GlSampler {
  constructor() {
    const canvas = typeof OffscreenCanvas === 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(16, 16);
    const gl = this.gl = canvas.getContext('webgl2', { antialias: false, depth: false, alpha: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser has no WebGL 2, which the receiver needs.');
    const prog = (fs) => {
      const p = gl.createProgram();
      for (const [t, s] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, fs]]) { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); gl.attachShader(p, sh); }
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Shader: ${gl.getProgramInfoLog(p)}`);
      return { p, u: (n) => gl.getUniformLocation(p, n) };
    };
    this.pLuma = prog(LUMA); this.pGrid = prog(GRID); this.targets = new Map();
    this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, a, b);
    gl.bindVertexArray(gl.createVertexArray()); gl.disable(gl.DITHER); gl.disable(gl.BLEND);
  }
  upload(video) {
    const gl = this.gl; this.W = video.videoWidth; this.H = video.videoHeight;
    gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, video);
  }
  target(name, w, h) {
    const gl = this.gl; let t = this.targets.get(name);
    if (!t) { t = { fb: gl.createFramebuffer(), tex: gl.createTexture() }; this.targets.set(name, t); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    if (t.w !== w || t.h !== h) {
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0); t.w = w; t.h = h;
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
    }
    gl.viewport(0, 0, w, h);
  }
  luma() {
    const gl = this.gl, w = Math.min(960, this.W) & ~3, h = Math.round((this.H * w) / this.W);
    this.target('luma', w / 4, h); gl.useProgram(this.pLuma.p); gl.uniform2f(this.pLuma.u('size'), w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const data = new Uint8Array(w * h); gl.readPixels(0, 0, w / 4, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return { data, w, h };
  }
  draw(name, m, pass) {
    const gl = this.gl, { p, u } = this.pGrid; this.target(name, pass.w, pass.h); gl.useProgram(p);
    gl.uniform2f(u('size'), this.W, this.H); gl.uniform2f(u('grid'), m.cols, m.rows); gl.uniform1fv(u('h'), m.h.slice(0, 8)); gl.uniform1f(u('k'), m.k);
    gl.uniform1fv(u('px'), m.poly ? m.poly.subarray(0, 10) : new Float32Array(10)); gl.uniform1fv(u('py'), m.poly ? m.poly.subarray(10, 20) : new Float32Array(10));
    gl.uniform1f(u('origin'), pass.origin); gl.uniform1f(u('stepv'), pass.step); gl.uniform1i(u('per'), pass.per);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  sample(m, pass) {
    this.draw('patch', m, pass); const data = new Uint8Array(pass.w * pass.h * 4);
    this.gl.readPixels(0, 0, pass.w, pass.h, this.gl.RGBA, this.gl.UNSIGNED_BYTE, data); return data;
  }
  /** Same as sample() but without stalling the page while the GPU finishes. */
  async sampleAsync(m, pass) {
    const gl = this.gl, buf = gl.createBuffer(), size = pass.w * pass.h * 4; this.draw('cells', m, pass);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
    gl.readPixels(0, 0, pass.w, pass.h, gl.RGBA, gl.UNSIGNED_BYTE, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
    for (let i = 0; i < 200; i++) { const s = gl.clientWaitSync(sync, 0, 0); if (s === gl.ALREADY_SIGNALED || s === gl.CONDITION_SATISFIED) break; await new Promise((r) => setTimeout(r, 1)); }
    gl.deleteSync(sync); const data = new Uint8Array(size);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); gl.deleteBuffer(buf);
    return data;
  }
}

export const QUALITIES = {
  auto: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, // then 60 fps, if that costs no pixels
  '1080p30': { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
  '4k30': { width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30 } },
  '720p30': { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
};
export async function openCamera(quality, deviceId) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(isSecureContext ? 'This browser cannot open a camera.' : 'Phones only allow the camera on https:// pages. Open this page over https.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...QUALITIES[quality], ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }) } });
  const track = stream.getVideoTracks()[0], caps = track.getCapabilities?.() ?? {};
  if (caps.focusMode?.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  if (quality === 'auto' && (caps.frameRate?.max ?? 0) >= 50) await setRate(track, 60);
  return { stream, track, caps };
}
/** Changes the pictures per second. Undone when the camera would pay for it with a smaller picture. */
export async function setRate(track, fps) {
  const { width, height } = track.getSettings(), size = { width: { ideal: width }, height: { ideal: height } };
  try {
    await track.applyConstraints({ ...size, frameRate: { ideal: fps } }); const s = track.getSettings();
    if (s.width * s.height < 0.95 * width * height) await track.applyConstraints({ ...size, frameRate: { ideal: 30 } });
  } catch { /* the camera keeps its rate */ }
}
/** Calls fn once per camera frame until the returned function is called. */
export function eachFrame(video, fn) {
  let on = true, last = -1;
  const tick = () => {
    if (!on) return;
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(tick); else requestAnimationFrame(tick);
    if (video.readyState >= 2 && (video.requestVideoFrameCallback || video.currentTime !== last)) { last = video.currentTime; fn(); }
  };
  tick(); return () => { on = false; };
}
