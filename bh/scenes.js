/* 9種類の場面と、groma に渡す操作（use / start / stop / resize / setActive） */
(function () {
'use strict';
const X = window.GromaBlackHoles, E = X._;
const { PI, BC, VS, HEAD, GL, Shared } = E;
const RAD = PI / 180, frac = x => x - Math.floor(x), clamp = (x, a, b) => Math.min(Math.max(x, a), b);

/* 画面の決めごと。数字は groma と同じ位置（合計時間が中央の少し上、人数が中央の約72px下） */
function view(ctx, D, shadowCss, cx, cy, roll) {
  const s = ctx.scale, S = shadowCss * s / (2 * Math.tan(E.criticalAngle(D) / 2));
  return { uC: [ctx.w / 2 + cx * s, ctx.h / 2 - cy * s], uS: S, uD: D, uInv: 1 / Math.sqrt(1 - 2 / D), uRoll: [Math.cos(roll || 0), Math.sin(roll || 0)] };
}

/* 星の一覧。明るさは暗い星ほど多く、色は表面温度から決める */
function starField(g, n, seed, opt = {}) {
  const gl = g.gl, r = E.rng(seed), a = new Float32Array(n * 8), sky = opt.density;
  for (let i = 0; i < n; i++) {
    let x, y, z;
    for (let k = 0; k < 60; k++) { z = 2 * r() - 1; const p = 2 * PI * r(), q = Math.sqrt(1 - z * z); x = q * Math.cos(p); y = q * Math.sin(p); if (!sky || r() < sky(x, y, z)) break; }
    const u = r(), f = Math.min((opt.faint || .05) * Math.pow(1 - u * .99995, -(opt.slope || .8)), 40), t = r();
    const T = (t < .5 ? 3.4 + 2.2 * r() : t < .85 ? 5.6 + 3 * r() : 9 + 12 * r()) * (opt.heat || 1), c = E.bbRGB(T), m = Math.max(...c), sat = .72;
    const o = i * 8; a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = f; for (let k = 0; k < 3; k++) a[o + 4 + k] = 1 - sat + sat * c[k] / m; a[o + 7] = r();
  }
  const vao = gl.createVertexArray(), vb = gl.createBuffer(); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16); gl.bindVertexArray(null);
  return { vao, vb, n };
}
function drawStars(g, prog, st, u, images) {
  const gl = g.gl; gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  for (const k of images) { g.use(prog, Object.assign({ uImg: k }, u)); gl.bindVertexArray(st.vao); gl.drawArrays(gl.POINTS, 0, st.n); }
  gl.bindVertexArray(null); gl.disable(gl.BLEND);
}

/* 明るい所のにじみ。動きをならした絵から一度だけ作る */
function glow(g, w, h, draw) {
  const gl = g.gl, W = Math.max(48, Math.round(w / 8)), H = Math.max(48, Math.round(h / 8));
  const t = g.tex(W, H, ['RGBA8', 'RGBA', 'UNSIGNED_BYTE'], null), f = g.target(t); g.bind(f); draw([w / W, h / H]);
  const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); g.drop(f, t);
  const src = new Float32Array(W * H * 3); for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) { const v = px[i * 4 + c] / 255; src[i * 3 + c] = v * v * 24; }
  const out = new Float32Array(W * H * 4), unit = Math.min(W, H) / 100;
  for (const [sig, wt] of [[1.4 * unit, .62], [4.5 * unit, .28], [13 * unit, .10]]) {
    const R = Math.ceil(sig * 2.6), k = []; let s = 0; for (let i = -R; i <= R; i++) { const v = Math.exp(-i * i / (2 * sig * sig)); k.push(v); s += v; }
    const a = new Float32Array(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let r = 0, gg = 0, b = 0; for (let i = -R; i <= R; i++) { const q = (y * W + clamp(x + i, 0, W - 1)) * 3, v = k[i + R]; r += src[q] * v; gg += src[q + 1] * v; b += src[q + 2] * v; } const o = (y * W + x) * 3; a[o] = r / s; a[o + 1] = gg / s; a[o + 2] = b / s; }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let r = 0, gg = 0, b = 0; for (let i = -R; i <= R; i++) { const q = (clamp(y + i, 0, H - 1) * W + x) * 3, v = k[i + R]; r += a[q] * v; gg += a[q + 1] * v; b += a[q + 2] * v; } const o = (y * W + x) * 4; out[o] += wt * r / s; out[o + 1] += wt * gg / s; out[o + 2] += wt * b / s; }
  }
  return g.tex(W, H, ['RGBA16F', 'RGBA', 'FLOAT'], out, { linear: true });
}

/* 重い計算は横長の帯に分けて描き、1回に約22ミリ秒ずつに抑える（GPUを長く止めない） */
async function strips(g, ctx, target, use) {
  const gl = g.gl; let y = 0, n = Math.max(4, Math.round(ctx.h / 48));
  while (y < ctx.h && ctx.alive()) {
    g.bind(target); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, y, ctx.w, n); use(); g.tri(); gl.disable(gl.SCISSOR_TEST); y += n;
    if (ctx.sync) continue; const t = performance.now(), s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
    for (;;) { await new Promise(r => setTimeout(r, 2)); if (gl.isContextLost()) return; if (gl.clientWaitSync(s, 0, 0) !== gl.TIMEOUT_EXPIRED) break; } gl.deleteSync(s);
    n = clamp(Math.round(n * clamp(22 / (performance.now() - t), .4, 2.5)), 2, ctx.h);
  }
}
/* 表の計算も、長くなるものは画面を止めないよう途中で手を離す */
function pacer(ctx) { let last = performance.now(); return async () => { if (!ctx.sync && performance.now() - last > 12) { await ctx.breathe(); last = performance.now(); } return ctx.alive(); }; }

/* ---------------------------------------------------------------- */
/* 円盤の場面（1 真横・2 真上）                                      */
/* ---------------------------------------------------------------- */
class DiskScene {
  constructor(g, sh, P) {
    this.g = g; this.sh = sh; this.P = P; this.maps = [];
    this.pMap = g.program(VS, E.FS_DISKMAP); this.pDisk = g.program(VS, E.FS_DISK); this.pAvg = g.program(VS, E.FS_DISKAVG); this.pStar = g.program(E.VS_STAR, E.FS_STAR);
    this.need = [this.pMap, this.pDisk, this.pAvg, this.pStar, sh.pNoise];
  }
  profile() {
    if (this.prof) return this.prof;
    const P = this.P, N = 1024, L0 = Math.log(P.rIn), L1 = Math.log(P.rOut), a = P.spin || 0, d = new Float32Array(N * 4); let mx = 0; const T = [];
    for (let i = 0; i < N; i++) { const r = Math.exp(L0 + (L1 - L0) * (i + .5) / N), F = Math.pow(E.pageThorne(r, a), .25); T.push(F); mx = Math.max(mx, F); }
    for (let i = 0; i < N; i++) {
      const r = Math.exp(L0 + (L1 - L0) * (i + .5) / N), s = (x, a, b) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
      d[i * 4] = T[i] / mx; d[i * 4 + 1] = s(r, P.rIn, P.rIn * 1.10) * Math.pow(1 - s(r, P.rFade, P.rOut * .995), 1.5);
      d[i * 4 + 2] = (1 + a * Math.pow(r, -1.5)) / Math.sqrt(Math.max(1 - 3 / r + 2 * a * Math.pow(r, -1.5), .02)); d[i * 4 + 3] = 1;
    }
    return this.prof = this.g.tex(N, 1, ['RGBA16F', 'RGBA', 'FLOAT'], d, { linear: true });
  }
  async build(ctx) {
    const { g, P, sh } = this, gl = g.gl; this.free(); this.ctx = ctx;
    const L = P.layout(ctx.cw, ctx.ch); this.V = view(ctx, P.D, L.shadow, L.cx || 0, L.cy || 0, (L.roll || 0) * RAD); const inc = L.inc * RAD;
    this.base = Object.assign({}, this.V, { uCI: Math.cos(inc), uSI: Math.sin(inc), uL0: Math.log(P.rIn), uL1: Math.log(P.rOut), uSpin: P.spin || 0, uLzK: Math.sin(inc), uT0: P.D });
    const ray = sh.ray(P.D);
    for (let k = 0; k < 3; k++) { const t = g.tex(ctx.w, ctx.h, ['RGBA32UI', 'RGBA_INTEGER', 'UNSIGNED_INT'], null), f = g.target(t); this.maps.push(t); await strips(g, ctx, f, () => g.use(this.pMap, Object.assign({ uRay: ray, uOrder: { int: k } }, this.base))); gl.deleteFramebuffer(f.fb); if (!ctx.alive()) return; }
    this.lk = Object.assign({}, P, L);
    this.glow = glow(g, ctx.w, ctx.h, step => { g.use(this.pAvg, Object.assign(this.uni(0), { uM0: this.maps[0], uM1: this.maps[1], uStep: step, uTau: [0, 0, 0, 0] })); g.tri(); });
    if (P.stars && !this.st) this.st = starField(g, P.stars, 11);
  }
  uni(t) {
    const P = this.lk, m = t * P.rate, p = m / P.life, k1 = Math.floor(p), k2 = Math.floor(p + .5), f1 = p - k1, f2 = p + .5 - k2, q = (k, s) => frac(Math.sin(k * 12.9898 + s * 78.233) * 43758.5453);
    return Object.assign({}, this.base, {
      uNoise: this.sh.noise(P.noise || E.NOISE), uWind: P.wind || 0, uDim: P.dim || 0, uProf: this.profile(), uTau: [P.age + f1 * P.life, P.age + f2 * P.life, Math.sin(PI * f1), Math.sin(PI * f2)],
      uOff1: [q(k1, 1), q(k1, 2), q(k1, 3), q(k1, 4)], uOff2: [q(k2, 5), q(k2, 6), q(k2, 7), q(k2, 8)],
      uRef: E.bbRGB(P.T0)[0], uHue: P.hue || 1, uDisk: [P.T0, P.sigma, P.tau, P.expo], uLook: [P.doppler, P.comp, P.fine, P.sT]
    });
  }
  draw(t, frame) {
    const { g, ctx } = this, gl = g.gl, P = this.lk; g.bind(null, ctx.w, ctx.h); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    if (this.st) { const S = this.sh.sky(P.D); drawStars(g, this.pStar, this.st, Object.assign({}, this.V, { uInvT: S.inv, uPM: S.t.PMAX, uIN: S.t.N, uThC: S.t.thetaC, uRot: E.colMajor(E.mul3(E.rotX(-.5), E.rotY(1.1 + t * 2e-4))), uRes: [ctx.w, ctx.h], uMag: P.starMag, uPx: ctx.scale * .62, uMaxM: 12 }), [0, 1]); }
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.SRC_ALPHA);
    g.use(this.pDisk, Object.assign(this.uni(t), { uM0: this.maps[0], uM1: this.maps[1], uM2: this.maps[2] || this.maps[0], uM3: this.maps[3] || this.maps[0], uMaps: { int: this.maps.length }, uLate: this.late ? clamp((performance.now() - this.late) / 1500, 0, 1) : 1, uGlow: this.glow, uRes: [ctx.w, ctx.h], uFrame: frame % 64, uGlowK: P.glowK })); g.tri(); gl.disable(gl.BLEND);
  }
  free() { this.g.drop(...this.maps, ...(this.raw || []), this.glow); this.maps = []; this.raw = []; this.glow = null; }
}

const portrait = (w, h) => h > w * 1.15;
E.variant('edge', '真横', (g, sh) => new DiskScene(g, sh, {
  D: 160, rIn: 6, rFade: 9.5, rOut: 30, T0: 1.8, sigma: 1.05, tau: 4.5, expo: 1.3, doppler: .85, comp: .34, fine: .55, sT: .25, hue: 1.7, rate: 6, life: 150, age: 14, glowK: .11, stars: 4000, starMag: .8,
  layout: (w, h) => portrait(w, h) ? { shadow: .395 * w, inc: 85.7, cy: -8 } : { shadow: Math.max(128, .205 * h), inc: 85.0, cy: -7 }
}));
// 斜めに傾けた円盤。穴に寄って大きく見せ、数字と人数は円盤より上の影の中に入れる
E.variant('tilt', '斜め', (g, sh) => new DiskScene(g, sh, {
  D: 120, rIn: 6, rFade: 11, rOut: 32, T0: 2.9, sigma: 1.25, tau: 4.5, expo: 1.65, doppler: .6, comp: .45, fine: .6, sT: .22, hue: 1.7, rate: 5, life: 160, age: 15, glowK: .13, stars: 5000, starMag: .9,
  layout: (w, h) => portrait(w, h) ? { shadow: .405 * w, inc: 84.6, roll: 30, cy: 66 } : { shadow: Math.max(152, .245 * h), inc: 84.2, roll: 20, cy: 62 }
}));
E.variant('face', '真上', (g, sh) => new DiskScene(g, sh, {
  D: 80, rIn: 6, rFade: 18, rOut: 44, T0: 6, sigma: 1.42, tau: 3, expo: 2.4, doppler: 1, comp: .7, fine: .62, sT: .3, hue: 1.8, wind: 8.4, dim: 2.6, rate: 5.5, life: 110, age: 8, glowK: .10, stars: 0, starMag: .5,
  noise: { A: [7, 3, .4, .86], B: [17, 5, 1, .9] },
  layout: (w, h) => portrait(w, h) ? { shadow: .345 * w, inc: 27, roll: 28, cy: 24 } : { shadow: Math.max(133, .211 * h), inc: 27, roll: -14, cy: 18, dim: 3.1 }
}));

/* ---------------------------------------------------------------- */
/* 星空（3 星空だけ・6 の土台）                                      */
/* ---------------------------------------------------------------- */
// 天の川の全天図。銀河の3次元モデルを視線に沿って積分して作った画像で、写真ではない
function loadSky(sh, base) {
  if (sh.skyP) return sh.skyP;
  return sh.skyP = new Promise((ok, ng) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => ng(new Error('sky.webp が読み込めません')); im.src = (base || '') + 'sky.webp'; }).then(im => {
    const g = sh.g, gl = g.gl, t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t); const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    let src = im; if (im.width > max) { src = document.createElement('canvas'); src.width = max; src.height = max / 2; src.getContext('2d').drawImage(im, 0, 0, max, max / 2); }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, src); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (g.aniso) gl.texParameterf(gl.TEXTURE_2D, g.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    const c = document.createElement('canvas'); c.width = 512; c.height = 256; const q = c.getContext('2d', { willReadFrequently: true }); q.drawImage(im, 0, 0, 512, 256); const d = q.getImageData(0, 0, 512, 256).data, m = new Float32Array(512 * 256);
    for (let i = 0; i < m.length; i++) m[i] = Math.pow((d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 765, 1.6);
    // 星の多さは天の川の明るさに合わせる
    const density = (x, y, z) => { const u = Math.min(511, Math.floor((Math.atan2(y, x) / (2 * PI) + .5) * 512)), v = Math.min(255, Math.floor((.5 - Math.asin(z) / PI) * 256)); return .10 + .9 * m[v * 512 + u]; };
    return { tex: { tex: t }, density };
  });
}
const FS_SKY = HEAD + E.G_HASH + E.G_COLOR + E.G_CAM + `
uniform sampler2D uSky,uFwd; uniform mat3 uInvRot; uniform float uThC,uFM,uFrame,uSkyE,uSkyP,uUp; uniform vec3 uTint; uniform vec2 uHalo; out vec4 o; // uUp=1: 穴に背を向けて見上げる
float psiOf(float th){ float e=max(th-uThC,1e-6); float x=clamp(log(e/1e-6)/log((PI-uThC)/1e-6),0.,.99999)*(uFM-1.); int i=int(x); return mix(texelFetch(uFwd,ivec2(i,0),0).r,texelFetch(uFwd,ivec2(i+1,0),0).r,x-float(i)); }
void main(){ vec4 a=toRay(gl_FragCoord.xy); if(uUp>.5) a.w=PI-a.w; float e=(a.w-uThC)*uS; vec3 hal=uTint*uHalo.x*(exp(-abs(e)/uHalo.y)+.35*exp(-abs(e)/(uHalo.y*4.))); if(e<-1.){ o=vec4(dither(tone(hal),gl_FragCoord.xy,uFrame),1.); return; }
  float P=psiOf(a.w); vec3 w=uInvRot*vec3(sin(P)*a.xy,cos(P)); vec3 dx=dFdx(w),dy=dFdy(w); float h=max(w.x*w.x+w.y*w.y,1e-5), c=sqrt(h);
  vec2 uv=vec2(atan(w.y,w.x)/(2.*PI)+.5,.5-asin(clamp(w.z,-1.,1.))/PI);
  vec2 gx=vec2((w.x*dx.y-w.y*dx.x)/h/(2.*PI),-dx.z/c/PI), gy=vec2((w.x*dy.y-w.y*dy.x)/h/(2.*PI),-dy.z/c/PI);
  // 影の縁では、縁までの距離に反比例して空の広い範囲が1画素に入る
  vec3 s=e>4.?textureGrad(uSky,uv,clamp(gx,-.5,.5),clamp(gy,-.5,.5)).rgb:textureLod(uSky,uv,log2(4096./(2.*PI*max(e,.2)))).rgb; float l=max(dot(s,vec3(.3,.55,.15)),1e-5); s=mix(vec3(l),s,.74)*uTint*pow(l,uSkyP-1.); // 濃淡を強め、わずかに寒色へ寄せる
  s*=uSkyE*smoothstep(-.6,.9,e); o=vec4(dither(tone(s+hal),gl_FragCoord.xy,uFrame),1.); }`;

class SkyScene {
  constructor(g, sh, P) { this.g = g; this.sh = sh; this.P = P; this.pSky = g.program(VS, FS_SKY); this.pStar = g.program(E.VS_STAR, E.FS_STAR); this.need = [this.pSky, this.pStar]; }
  async build(ctx) {
    this.ctx = ctx; const P = this.P, L = P.layout(ctx.cw, ctx.ch); this.L = L; this.V = view(ctx, P.D, L.shadow, L.cx || 0, L.cy || 0, 0);
    this.sky = await loadSky(this.sh, ctx.base); if (!ctx.alive()) return; if (!this.st) this.st = starField(this.g, P.stars, 23, this.sky); this.S = this.sh.sky(P.D);
  }
  // 空の向き。天の川に沿ってゆっくり流れる
  rot(t) { const P = this.P, L = this.L, M0 = [0, -1, 0, 0, 0, 1, -1, 0, 0]; return E.mul3(E.rotZ(L.tilt * RAD), E.mul3(E.rotX(L.lat * RAD), E.mul3(M0, E.rotZ((P.lon + P.drift * (t - 40)) * RAD)))); }
  sky0(t, frame) {
    const { g, ctx, P, S } = this, gl = g.gl, R = this.rot(t), T = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
    g.bind(null, ctx.w, ctx.h); g.use(this.pSky, Object.assign({ uSky: this.sky.tex, uFwd: S.fwd, uInvRot: E.colMajor(T), uThC: S.t.thetaC, uFM: S.t.M, uFrame: frame % 64, uSkyE: P.skyE, uSkyP: P.skyP, uUp: 0, uTint: [.94, .93, 1.12], uHalo: [0, 1] }, this.V)); g.tri();
    drawStars(g, this.pStar, this.st, Object.assign({}, this.V, { uInvT: S.inv, uPM: S.t.PMAX, uIN: S.t.N, uThC: S.t.thetaC, uRot: E.colMajor(R), uRes: [ctx.w, ctx.h], uMag: P.starMag, uPx: ctx.scale * .60, uMaxM: 14 }), [0, 1]);
  }
  draw(t, frame) { this.sky0(t, frame); }
  free() {}
}
E.SkyScene = SkyScene;
const SKY = {
  D: 26, stars: 30000, starMag: 1.6, skyE: .62, skyP: 2.6, lon: -16, drift: .42,
  layout: (w, h) => portrait(w, h) ? { shadow: .385 * w, tilt: 62, lat: -14, cy: 20, turn: -50 } : { shadow: Math.max(138, .22 * h), tilt: 32, lat: -14, cy: 18 }
};
E.variant('sky', '星空だけ', (g, sh) => new SkyScene(g, sh, Object.assign({}, SKY)));

/* 4 高速自転。光の道筋を画素ごとに Kerr–Schild 座標で解く。計算は帯に分けて、GPUを長く止めない */
class KerrScene extends DiskScene {
  constructor(g, sh, P) { super(g, sh, P); this.pK1 = g.program(VS, E.FS_KERR1); this.pK2 = g.program(VS, E.FS_KERR2); this.need = [this.pK1, this.pK2, this.pDisk, this.pAvg, this.pStar, sh.pNoise]; }
  async build(ctx) {
    const { g, P } = this, gl = g.gl; this.free(); this.ctx = ctx; const L = P.layout(ctx.cw, ctx.ch), inc = L.inc * RAD;
    // 影の中心は回転で横へずれるので、その分だけ画面をずらして数字を影の中に入れる
    const pxM = L.shadow / BC; this.V = view(ctx, P.D, L.shadow, (L.cx || 0) - L.shift * pxM, L.cy || 0, (L.roll || 0) * RAD);
    this.base = Object.assign({}, this.V, { uCI: Math.cos(inc), uSI: Math.sin(inc), uL0: Math.log(P.rIn), uL1: Math.log(P.rOut), uSpin: P.spin, uLzK: Math.sin(inc), uT0: P.D });
    const K = Object.assign({ uA: -P.spin, uRH: (1 + Math.sqrt(1 - P.spin * P.spin)) * 1.004 }, this.base), U = () => g.tex(ctx.w, ctx.h, ['RGBA32UI', 'RGBA_INTEGER', 'UNSIGNED_INT'], null);
    const k0 = U(), k1 = U(), f = g.target(k0, k1), ctr = [this.V.uC[0] + L.shift * pxM * ctx.scale, this.V.uC[1]]; this.raw = [k0, k1]; this.late = 0; await strips(g, ctx, f, () => g.use(this.pK1, K)); gl.deleteFramebuffer(f.fb);
    const refine = async k => { const t = U(), q = g.target(t); this.raw.push(t); await strips(g, ctx, q, () => g.use(this.pK2, Object.assign({ uK0: k0, uK1: k1, uOrder: { int: k }, uCtr: ctr }, K))); gl.deleteFramebuffer(q.fb); return t; };
    for (let k = 0; k < 2 && ctx.alive(); k++) { const t = await refine(k); this.maps.push(t); this.raw.splice(this.raw.indexOf(t), 1); } if (!ctx.alive()) return;
    this.lk = Object.assign({}, P, L);
    this.glow = glow(g, ctx.w, ctx.h, step => { g.use(this.pAvg, Object.assign(this.uni(0), { uM0: this.maps[0], uM1: this.maps[1], uStep: step, uTau: [0, 0, 0, 0] })); g.tri(); });
    // 影の縁の細い輪は計算が重い。先に絵を出し、輪は計算がすんでから浮かび上がらせる
    if (!ctx.sync) ctx.early(); const c = []; for (let k = 2; k < 4 && ctx.alive(); k++) c.push(await refine(k)); if (!ctx.alive()) return;
    if (!ctx.sync) this.late = performance.now(); for (const t of c) { this.maps.push(t); this.raw.splice(this.raw.indexOf(t), 1); } if (!P.keepRaw) { g.drop(k0, k1); this.raw = []; }
  }
}
E.variant('spin', '高速自転', (g, sh) => new KerrScene(g, sh, {
  spin: .998, D: 60, rIn: 1.25, rFade: 2.6, rOut: 9.5, T0: 8, sigma: 1.1, tau: .85, expo: 2.7, doppler: .92, comp: .38, fine: .55, sT: .25, hue: 1.6, dim: 1.0, rate: 4, life: 60, age: 6, glowK: .13, stars: 0, starMag: .5, smallPixels: 2.2e6,
  layout: (w, h) => portrait(w, h) ? { shadow: .435 * w, inc: 82.5, shift: 1.6, cy: -4 } : { shadow: Math.max(178, .29 * h), inc: 82.5, shift: 1.6, cy: -4 }
}));

/* ---------------------------------------------------------------- */
/* 5 いつまでも着かない落下                                          */
/* ---------------------------------------------------------------- */
// 落ちる粒の道筋を解き、観測者に光が届く時刻ごとに「どこに、どれだけ赤く見えるか」を表にする。
// 粒は自分の時計では地平面を通り過ぎるが、届く光は地平面の手前で止まって見え、赤く暗くなり続ける。
// gen() は粒ごとの { a: 始めの向き, c: 進む向き, E: エネルギー, L: 角運動量, inf: 無限遠から来るか } を返す。
async function infallTracks(D, o, gen, pace) {
  const { RAY, rayTable } = E, tb = rayTable(D), dat = tb.data, NP = RAY.NP, NB = RAY.NI + RAY.NO, K = o.K, NT = o.tracks, IM = o.images;
  const out = new Float32Array(NT * IM * K * 4), rowB = new Float64Array(NB); for (let i = 0; i < NB; i++) rowB[i] = i < RAY.NI ? BC - RAY.D0 * Math.pow(BC / RAY.D0, 1 - i / (RAY.NI - 1)) : BC + RAY.D0 * Math.pow((RAY.BMAX - BC) / RAY.D0, (i - RAY.NI) / (RAY.NO - 1));
  const f = Math.sqrt(1 - 2 / D), M0 = 220, CAP = 1400, l0 = Math.log(o.r0 / 2 - 1), l1 = Math.log(1e-8), F = () => new Float64Array(CAP);
  const rad = F(), lx = F(), tO = F(), pos = F(), rs = F(), Q = F(), vv = new Float64Array(CAP * 4), X = [0, 0, 0], V = [0, 0, 0]; let made = 0, tries = 0;
  while (made < NT && tries++ < NT * 8) {
    if (!await pace()) return null; const g = gen(made); if (!g) continue; const { a, c, E: E0, L } = g, L2 = L * L, fQ = u => Math.sqrt(Math.max(E0 * E0 - (1 - 2 * u) * (1 + L2 * u * u), 1e-6));
    let ph = 0, rest = 0, uu = 1 / o.r0, good = true, M = 0;
    if (g.inf) for (let k = 0; k < 60; k++) ph += L / fQ((k + .5) / 60 * uu) * uu / 60;
    for (let i = 0; i < M0; i++) {
      const l = l0 + (l1 - l0) * i / (M0 - 1), u1 = 1 / (2 + 2 * Math.exp(l)); let n = 1;
      if (i) { let s = 0; for (let k = 0; k < 6; k++) s += L / fQ(uu + (k + .5) / 6 * (u1 - uu)); n = Math.min(Math.ceil(s / 6 * (u1 - uu) / .05), CAP - M - (M0 - i)); if (n < 1) n = 1; } // 何周も巻く所は細かく刻む
      const ua = uu; for (let j = 1; j <= n; j++) { const ue = j === n ? u1 : ua + (u1 - ua) * j / n, h = (ue - uu) / 6; if (i) for (let k = 0; k < 6; k++) { const u = uu + (k + .5) * h, w = fQ(u); ph += L / w * h; rest += (1 + L2 * u * u) / (w * (E0 + w)) / (u * u) * h; } uu = ue; rad[M] = 1 / ue; lx[M] = j === n ? l : Math.log(.5 / ue - 1); pos[M] = ph; rs[M] = rest; Q[M] = fQ(ue); M++; }
    }
    for (let im = 0; im < IM && good; im++) {
      for (let i = 0; i < M; i++) {
        const cs = Math.cos(pos[i]), sn = Math.sin(pos[i]); for (let k = 0; k < 3; k++) { X[k] = a[k] * cs + c[k] * sn; V[k] = -a[k] * sn + c[k] * cs; }
        const sp = Math.hypot(X[0], X[1]), psi0 = Math.atan2(sp, X[2]); if (sp < o.axis) { good = false; break; }
        const psi = im === 0 ? psi0 : im === 1 ? 2 * PI - psi0 : 2 * PI + psi0, sg = im === 1 ? -1 : 1, u = 1 / rad[i];
        // 表の中から、この粒を通って観測者に届く光（衝突径数 b）を探す
        const xx = Math.min(psi / RAY.PSI, .99999) * (NP - 1), ix = Math.floor(xx), fx = xx - ix; let lo = 0, hi = NB - 1;
        const at = m => { const k = (m * NP + ix) * 2; return dat[k] * (1 - fx) + dat[k + 2] * fx; };
        while (hi - lo > 1) { const m = (lo + hi) >> 1; if (at(m) > u) lo = m; else hi = m; }
        const ua = at(lo), ub = at(hi), g0 = clamp((ua - u) / ((ua - ub) || 1), 0, 1), ka = (lo * NP + ix) * 2, kb = (hi * NP + ix) * 2, fr = 1 - 2 * u;
        const du = ((dat[ka + 2] - dat[ka]) * (1 - g0) + (dat[kb + 2] - dat[kb]) * g0) * (NP - 1) / RAY.PSI, ub1 = (ub - ua) / (rowB[hi] - rowB[lo]), way = du >= 0 ? 1 : -1, tq = k => dat[k + 1] + (dat[k] > 1e-3 ? way / dat[k] - way / u : 0); // 時間は ±r の分を除いてから補間する
        let b = rowB[lo] + (rowB[hi] - rowB[lo]) * g0, T = (tq(ka) * (1 - fx) + tq(ka + 2) * fx) * (1 - g0) + (tq(kb) * (1 - fx) + tq(kb + 2) * fx) * g0, dbdp = Math.abs(du / ub1);
        if (im === 0 && psi < .9 && du > 0) { // 正面に近い光は表の角度の刻みが粗いので、積分で直接解き直す
          const uD = 1 / D, n = 24, h = (u - uD) / n; let I2 = 0, dq = 1;
          for (let it = 0; it < 8; it++) { let q = 0; dq = 0; I2 = 0; for (let k = 0; k < n; k++) { const x = uD + (k + .5) * h, w = Math.sqrt(Math.max(1 - (1 - 2 * x) * b * b * x * x, 1e-9)); q += b / w * h; dq += h / (w * w * w); I2 += b * b / (w * (1 + w)) * h; } const e = (psi - q) / dq; b = Math.max(b + e, b * .3); if (Math.abs(e) < 1e-9) break; }
          T = D - rad[i] + I2; dbdp = 1 / dq;
        }
        const ca = Math.sqrt(Math.max(1 - fr * b * b * u * u, 1e-4)), dpsi = (im === 1 ? -1 : 1) * (X[2] * (X[0] * V[0] + X[1] * V[1]) / sp - sp * V[2]);
        // 赤方偏移 1/g = -k・u（du>=0 なら光は外向きに出て、そうでなければ一度内側を回って届く）
        const inv = du >= 0 ? (E0 + ca * Q[i]) / fr : (1 + L2 * u * u) / (E0 + Q[i]) + Q[i] * (1 - ca) / fr, lg = -Math.log(Math.max(inv + b * L * u * u * dpsi, 1e-3));
        const mu = clamp(b / (rad[i] * Math.max(sp, .02)) * dbdp / (rad[i] * Math.max(ca, .1)), 0, 40), qd = 2 * Math.tan(Math.asin(Math.min(b * f / D, .999)) / 2);
        tO[i] = rs[i] - rad[i] - 4 * lx[i] + T; vv[i * 4] = qd * X[0] / sp * sg; vv[i * 4 + 1] = qd * X[1] / sp * sg; vv[i * 4 + 2] = lg; vv[i * 4 + 3] = Math.log(mu + 1e-6);
      }
      if (!good) break; const T0 = tO[0]; let j = 0;
      for (let k = 0; k < K; k++) { const t = T0 + o.P * k / (K - 1); while (j < M - 2 && tO[j + 1] < t) j++; const w = clamp((t - tO[j]) / (tO[j + 1] - tO[j] || 1), 0, 1); for (let q = 0; q < 4; q++) out[((made * IM + im) * K + k) * 4 + q] = vv[j * 4 + q] * (1 - w) + vv[(j + 1) * 4 + q] * w; }
    }
    if (good) made++;
  }
  return { data: out, w: K, h: NT * IM, n: made };
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => { const l = Math.hypot(...a); return a.map(x => x / l); };
// 5 で使う粒: ある向きから、ほぼ止まった状態で一様に降ってくる
function rain(o, n) {
  const r = E.rng(5), E0 = 1 / Math.sqrt(1 - o.v * o.v), e1 = unit(cross(Math.abs(n[1]) < .9 ? [0, 1, 0] : [1, 0, 0], n)), e2 = cross(n, e1);
  return () => { const q = Math.sqrt(r()) * o.bmax, a = 2 * PI * r(), L = q * E0 * o.v; if (L > o.Lmax) return null; return { a: n.map(x => -x), c: e1.map((x, i) => x * Math.cos(a) + e2[i] * Math.sin(a)), E: E0, L, inf: true }; };
}
const VS_FALL = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D uTrk; uniform vec2 uRes,uC; uniform float uS,uF0,uP,uPx,uNT,uSeg,uK2; uniform int uN0,uImg,uIM;
uniform vec4 uLen; // 筋の長さ(光の時間): 最小, 最大, 偏り, 太さ
uniform vec4 uCol; // 粒の温度(千K), 赤くなる速さ, 暗くなる速さ, 明るさ
uniform vec4 uAmp; // 暗い粒の明るさ, 偏り, 上限, 2つ目の像の明るさ
out vec2 vU; out vec3 vC;
` + E.G_PCG + E.G_BB + `
float K; vec4 trk(float tau,int row){ // 表のあいだは3次でつなぐ（曲がり角を出さない）
  float x=clamp(tau/uP,0.,.99999)*(K-1.); int i=int(x),n=int(K)-1; float f=x-float(i),f2=f*f,f3=f2*f; vec4 a=texelFetch(uTrk,ivec2(max(i-1,0),row),0),b=texelFetch(uTrk,ivec2(i,row),0),c=texelFetch(uTrk,ivec2(i+1,row),0),d=texelFetch(uTrk,ivec2(min(i+2,n),row),0);
  return b+.5*(f*(c-a)+f2*(2.*a-5.*b+4.*c-d)+f3*(3.*b-a-3.*c+d)); }
vec2 rnd(uint a,uint b){ return vec2(pcg(uvec2(a,b)))*2.3283064e-10; }
void main(){ K=float(textureSize(uTrk,0).x); uint id=uint(gl_InstanceID); float ph=rnd(id,77u).x+uF0; int cyc=uN0; if(ph>=1.){ ph-=1.; cyc++; } uint cy=uint(cyc&0xffff);
  vec2 a=rnd(id*3u+1u,cy*5u+2u),b=rnd(id*3u+2u,cy*5u+9u); int row=int(a.x*uNT)*uIM+uImg;
  float len=uLen.x*pow(uLen.y/uLen.x,pow(a.y,uLen.z)), tau=ph*(uP+len), v=float(gl_VertexID>>1)/uSeg, side=float(gl_VertexID&1)*2.-1., t0=tau-len*v;
  vec4 q=trk(t0,row),q1=trk(t0+.4,row),q0=trk(t0-.4,row); vec2 d=(q1.xy-q0.xy)*uS; float dl=length(d); d=dl>1e-4?d/dl:vec2(0.,-1.);
  float amp=min(uAmp.x*pow(1.-b.x*.9998,-uAmp.y),uAmp.z), W=uLen.w*uPx*(1.+.30*log2(1.+amp))*(uImg==0?1.:.8), R=W*2.3;
  vec2 p=uC+q.xy*uS+d*(v<.001?R:(v>.999?-R:0.))+vec2(-d.y,d.x)*side*R;
  float g=exp(q.z), w=smoothstep(0.,9.,t0)*(1.-smoothstep(uP*.86,uP*.985,t0));
  vec3 c=blackbody(max(uCol.x*(.72+.62*b.y)*pow(g,uCol.y),.75)); c/=max(max(c.r,1e-20),max(c.g,c.b));
  float mu=uImg==0?exp(clamp(.5*q.w,-3.,.9)):min(exp(q.w),1.5)*uAmp.w;
  vC=c*amp*pow(min(g,2.),uCol.z)*mu*w*uCol.w; vU=vec2(v,side*2.3);
  gl_Position=vec4(p/uRes*2.-1.,0.,1.); }`;
const FS_FALL = HEAD + `
in vec2 vU; in vec3 vC; out vec4 o; uniform float uDirect; // uDirect: 浮動小数の保存先が使えない端末では、画面へ直接足し込む
void main(){ vec3 c=vC*exp(-vU.y*vU.y*1.5)*pow(4.*vU.x*(1.-vU.x)+.02,.8)*(1.35-.7*vU.x); if(uDirect>.5) c=pow(1.-exp(-c),vec3(1./1.8)); o=vec4(c,0.); }`;
const FS_TONE = HEAD + E.G_HASH + E.G_COLOR + `
uniform sampler2D uAcc,uGlow; uniform vec2 uRes; uniform float uFrame,uGlowK; out vec4 o;
void main(){ vec3 c=texelFetch(uAcc,ivec2(gl_FragCoord.xy),0).rgb+texture(uGlow,gl_FragCoord.xy/uRes).rgb*uGlowK; o=vec4(dither(tone(c),gl_FragCoord.xy,uFrame),1.); }`;
const FS_MEAN = HEAD + `
uniform sampler2D uAcc; uniform vec2 uRes; uniform float uK,uLod; out vec4 o; void main(){ o=vec4(sqrt(clamp(textureLod(uAcc,gl_FragCoord.xy/uRes,uLod).rgb*uK/24.,0.,1.)),1.); }`;
class FallScene {
  constructor(g, sh, P) {
    this.g = g; this.sh = sh; this.P = P; const gl = g.gl; this.pL = g.program(VS_FALL, FS_FALL); this.pT = g.program(VS, FS_TONE); this.pM = g.program(VS, FS_MEAN); this.need = [this.pL, this.pT, this.pM];
    g.floatOK = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')); this.vao = gl.createVertexArray();
  }
  async build(ctx) {
    const { g, P } = this, gl = g.gl; this.free(); this.ctx = ctx; const L = P.layout(ctx.cw, ctx.ch); this.lk = Object.assign({}, P, L); this.V = view(ctx, P.D, L.shadow, L.cx || 0, L.cy || 0, 0);
    const a = (L.tilt || 0) * RAD, k = this.lk.back * RAD, dir = [Math.sin(a) * Math.cos(k), -Math.cos(a) * Math.cos(k), Math.sin(k)];
    const t = await infallTracks(P.D, this.lk, rain(this.lk, dir), pacer(ctx)); if (!t) return; this.n = t.n; this.trk = g.tex(t.w, t.h, ['RGBA32F', 'RGBA', 'FLOAT'], t.data);
    if (!g.floatOK) return; this.acc = g.tex(ctx.w, ctx.h, ['RGBA16F', 'RGBA', 'HALF_FLOAT'], null); this.fb = g.target(this.acc);
    // にじみ: いろいろな時刻の絵を重ねて平均する
    const hw = ctx.w >> 1, hh = ctx.h >> 1, m = g.tex(hw, hh, ['RGBA16F', 'RGBA', 'HALF_FLOAT'], null, { linear: true, mip: true }), mf = g.target(m), NN = 10; g.bind(mf); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    for (let i = 0; i < NN; i++) this.lines((i + .5) / NN * P.P / P.rate, .5, hw, hh); gl.bindTexture(gl.TEXTURE_2D, m.tex); gl.generateMipmap(gl.TEXTURE_2D);
    this.glow = glow(g, ctx.w, ctx.h, step => { g.use(this.pM, { uAcc: m, uRes: [ctx.w / step[0], ctx.h / step[1]], uK: 1 / NN, uLod: 2 }); g.tri(); }); g.drop(mf, m);
  }
  lines(t, k, w, h) {
    const { g, ctx } = this, gl = g.gl, P = this.lk, c = t * P.rate / P.P, N0 = Math.floor(c);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    for (let im = 0; im < P.images; im++) { g.use(this.pL, { uTrk: this.trk, uRes: [w, h], uC: this.V.uC.map(x => x * k), uS: this.V.uS * k, uF0: c - N0, uN0: { int: N0 & 0xffff }, uP: P.P, uPx: ctx.scale * k, uNT: this.n, uSeg: P.seg, uImg: { int: im }, uIM: { int: P.images }, uLen: P.len, uCol: [P.T0, P.q, P.p, P.expo], uAmp: P.amp, uDirect: g.floatOK ? 0 : 1 }); gl.bindVertexArray(this.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (P.seg + 1), P.n); }
    gl.bindVertexArray(null); gl.disable(gl.BLEND);
  }
  draw(t, frame) {
    const { g, ctx } = this, gl = g.gl, P = this.lk; g.bind(g.floatOK ? this.fb : null, ctx.w, ctx.h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); this.lines(t, 1, ctx.w, ctx.h); if (!g.floatOK) return;
    g.bind(null, ctx.w, ctx.h); g.use(this.pT, { uAcc: this.acc, uGlow: this.glow, uRes: [ctx.w, ctx.h], uFrame: frame % 64, uGlowK: P.glowK }); g.tri();
  }
  free() { this.g.drop(this.trk, this.fb, this.acc, this.glow); this.trk = this.fb = this.acc = this.glow = null; }
}
E.variant('fall', '着かない落下', (g, sh) => new FallScene(g, sh, {
  D: 120, tracks: 800, images: 2, K: 256, P: 170, r0: 46, v: .12, bmax: 18, Lmax: 2.2, axis: .05, back: 26, n: 4600, seg: 24, len: [.5, 14, 1.3, .68], T0: 7, q: .8, p: .3, expo: 1.05, amp: [.10, .55, 3, .3], rate: 1.2, glowK: .07,
  layout: (w, h) => portrait(w, h) ? { shadow: .42 * w, tilt: 10, cx: -4, cy: 4, bmax: 14, r0: 25, P: 135, n: 4000 } : { shadow: Math.max(156, .25 * h), tilt: 52, back: 28, bmax: 20, Lmax: 2.3, cx: -36, cy: -8, r0: 38, P: 165 }
}));

/* ---------------------------------------------------------------- */
/* 6 押している間だけ                                                */
/* ---------------------------------------------------------------- */
// 誰も押していなければ 3 と同じ暗い穴。一人が押すと光の糸が一本、穴を巻きながら落ちていく。
// 離すとそこで糸が切れ、尾が落ちきって暗い穴に戻る。糸の本数は「今」押している人数で、合計時間とは関係しない。
const VS_THREAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D uTrk,uIv; uniform vec2 uRes,uC; uniform float uS,uP,uPx,uSeg,uPat0,uPatK,uHalo; uniform int uImg,uIM,uSub,uNs;
uniform vec4 uCol; uniform vec3 uWid; uniform float uIn,uFine; // uFine: 1本の糸を作る細い筋の数  uWid: 糸の太さ, にじみの太さ, にじみの明るさ
out float vY,vS; flat out uint vId; out vec3 vC;
` + E.G_PCG + E.G_BB + `
float K; vec4 trk(float tau,int row){ float x=clamp(tau/uP,0.,.99999)*(K-1.); int i=int(x),n=int(K)-1; float f=x-float(i),f2=f*f,f3=f2*f; vec4 a=texelFetch(uTrk,ivec2(max(i-1,0),row),0),b=texelFetch(uTrk,ivec2(i,row),0),c=texelFetch(uTrk,ivec2(i+1,row),0),d=texelFetch(uTrk,ivec2(min(i+2,n),row),0);
  return b+.5*(f*(c-a)+f2*(2.*a-5.*b+4.*c-d)+f3*(3.*b-a-3.*c+d)); }
void main(){ K=float(textureSize(uTrk,0).x); int e=uHalo>.5?gl_InstanceID:gl_InstanceID/uNs, sub=uHalo>.5?0:gl_InstanceID%uNs; vec4 iv=texelFetch(uIv,ivec2(e,0),0); int slot=int(iv.x); float uAge=fract(iv.x)*2.; // iv: 糸の番号+現れ具合/2, 切れた所, 頭, 消え具合
  uint id=uint(slot*uSub+sub); vec2 r=vec2(pcg(uvec2(id,31u)))*2.3283064e-10, r2=vec2(pcg(uvec2(id,57u)))*2.3283064e-10; int row=(slot*uSub+sub)*uIM+uImg;
  float gone=iv.w*iv.w*(3.-2.*iv.w), cut=iv.y+r.x*4.-2., tail=iv.w>=1.?max(cut-7.,0.):0., head=min(iv.z-r.y*4.,uP), v=float(gl_VertexID>>1)/uSeg, side=float(gl_VertexID&1)*2.-1., tau=mix(tail,max(head,tail),v);
  vec4 q=trk(tau,row),q1=trk(tau+.3,row),q0=trk(tau-.3,row); vec2 d=(q1.xy-q0.xy)*uS; float dl=length(d); d=dl>1e-4?d/dl:vec2(0.,1.);
  float amp=(.35+1.5*r2.x*r2.x)*clamp(uFine-float(sub),0.,1.), W=(uHalo>.5?uWid.y:uWid.x*(.8+.5*r2.x))*uPx, R=W*2.3; vec2 p=uC+q.xy*uS+vec2(-d.y,d.x)*side*R;
  float g=exp(q.z), w=smoothstep(0.,uIn,tau)*smoothstep(0.,6.,head-tau)*uAge*mix(1.,smoothstep(-6.,6.,tau-cut),gone)*(1.-smoothstep(uP*.86,uP*.99,tau));
  vec3 c=blackbody(max(uCol.x*(.85+.3*r2.y)*pow(g,uCol.y),.75)); c/=max(max(c.r,1e-20),max(c.g,c.b)); float mu=uImg==0?exp(clamp(.5*q.w,-3.,.6)):min(exp(q.w),1.2);
  vC=c*(uHalo>.5?uWid.z:amp)*pow(min(g,2.),uCol.z)*mu*w*uCol.w; vY=side*2.3; vS=uPat0-tau*uPatK+r.y*512.; vId=id; gl_Position=vec4(p/uRes*2.-1.,0.,1.); }`;
const FS_THREAD = HEAD + E.G_PCG + `
in float vY,vS; flat in uint vId; in vec3 vC; out vec4 o; uniform float uDirect,uHalo;
float n1(float x,uint k){ float i=floor(x),f=x-i; f=f*f*(3.-2.*f); uint a=uint(int(i))&4095u,b=(a+1u)&4095u; return mix(float(pcg(uvec2(a,vId*7u+k)).x),float(pcg(uvec2(b,vId*7u+k)).x),f)*4.6566e-10-1.; } // 糸の濃淡。糸と一緒に落ちていく
void main(){ vec3 c=vC*exp(-vY*vY*1.5); if(uHalo<.5){ float w=fwidth(vS); float n=.75*n1(vS,1u)/(1.+w*w*4.)+.6*n1(vS*4.,2u)/(1.+w*w*64.); c*=exp(1.35*n-.25); } if(uDirect>.5) c=pow(1.-exp(-c*.55),vec3(1./1.8)); o=vec4(c,0.); }`;
class PressScene extends SkyScene {
  constructor(g, sh, P) {
    super(g, sh, P); const gl = g.gl; this.pL = g.program(VS_THREAD, FS_THREAD); this.pT = g.program(VS, FS_TONE); this.need = [this.pSky, this.pStar, this.pL, this.pT];
    g.floatOK = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')); this.vao = gl.createVertexArray();
    this.iv = []; for (let i = 0; i < P.slots; i++) this.iv.push({ on: null, off: null, on2: null, off2: null }); this.live = []; this.buf = new Float32Array(P.slots * 2 * 4);
  }
  async build(ctx) {
    this.drop(); await super.build(ctx); if (!ctx.alive()) return; const { g, P } = this;
    // 糸ごとに、落ちる面の傾きと入ってくる向きを変える。角度は黄金比で割り振るので、何人でも偏らない
    const r = E.rng(9), G = PI * (3 - Math.sqrt(5)); let k = 0; const base = [];
    for (let i = 0; i < P.slots; i++) base.push({ tilt: (P.tilt[0] + (P.tilt[1] - P.tilt[0]) * frac(i * .618034 + .2)) * RAD, az: i * G * 1.7 + 1.1, ph: i * G + 2.2 + (this.L.turn || 0) * RAD, L: P.L[0] + (P.L[1] - P.L[0]) * frac(i * .7548777 + .35) });
    const t = await infallTracks(P.D, { K: P.K, P: P.P, r0: P.r0, images: P.images, tracks: P.slots * P.sub, axis: .02 }, m => {
      const b = base[Math.floor(m / P.sub)], q = () => r() + r() - 1, th = b.tilt + q() * P.fan * .6, az = b.az + q() * P.fan * 2, n = [Math.sin(th) * Math.cos(az), Math.sin(th) * Math.sin(az), Math.cos(th)], e1 = unit(cross([0, 1, 0], n)), e2 = cross(n, e1), ph = b.ph + q() * P.fan;
      return { a: e1.map((x, i) => x * Math.cos(ph) + e2[i] * Math.sin(ph)), c: e1.map((x, i) => -x * Math.sin(ph) + e2[i] * Math.cos(ph)), E: 1, L: Math.min(b.L + q() * P.dL, 3.99) };
    }, pacer(ctx)); if (!t) return;
    this.trk = g.tex(t.w, t.h, ['RGBA32F', 'RGBA', 'FLOAT'], t.data); this.ivT = g.tex(P.slots * 2, 1, ['RGBA32F', 'RGBA', 'FLOAT'], this.buf); if (g.floatOK) { this.acc = g.tex(ctx.w, ctx.h, ['RGBA16F', 'RGBA', 'HALF_FLOAT'], null); this.fb = g.target(this.acc); this.zero = g.tex(1, 1, ['RGBA8', 'RGBA', 'UNSIGNED_BYTE'], new Uint8Array(4)); }
  }
  // 今押している人数。増えた分は新しい糸が落ち始め、減った分は古い糸から切れる
  setActive(n, now) {
    n = Math.min(Math.max(0, Math.round(n) || 0), this.P.max); const { iv, live, P } = this;
    while (live.length > n) { const s = live.shift(); iv[s].off = now; }
    while (live.length < n) { let best = -1, bt = Infinity; for (let i = 0; i < P.slots; i++) if (!live.includes(i)) { const e = iv[i], q = e.on === null ? -1e9 + i : e.off; if (q < bt) { bt = q; best = i; } } const e = iv[best]; if (e.on !== null) { e.on2 = e.on; e.off2 = e.off; } e.on = now; e.off = null; live.push(best); }
  }
  // 撮影用: n 人がずっと押している状態にする
  warm(t, n) { for (const e of this.iv) e.on = e.off = e.on2 = e.off2 = null; this.live = []; this.setActive(n, t - 1e4); }
  draw(t, frame) {
    this.sky0(t, frame); const { g, ctx, P, buf } = this, gl = g.gl; let m = 0;
    let many = 0; const ease = x => x * x * (3 - 2 * x);
    this.iv.forEach((e, s) => { for (const [on, off] of [[e.on, e.off], [e.on2, e.off2]]) {
      if (on === null || on === undefined || t < on) continue; const cut = off === null ? 0 : P.lead + (t - off) * P.rate; if (cut > P.P) continue;
      const a = ease(clamp((t - on) / 1.6, 0, 1)), z = off === null ? 0 : clamp((t - off) / 1.8, 0, 1); many += a * (off === null ? 1 : 1 - ease(clamp((cut - P.lead) / 70, 0, 1)));
      buf.set([s + a * .499, cut, Math.min(P.lead + (t - on) * P.rate, P.P + 9), z], m++ * 4);
    } });
    if (!m) return; many = Math.max(many, 1); const fine = clamp(P.lines / many, P.subMin, P.sub), nsub = Math.ceil(fine); // 人が増えたら1本ごとの筋を減らし、数字が埋もれないようにする
    gl.bindTexture(gl.TEXTURE_2D, this.ivT.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, P.slots * 2, 1, gl.RGBA, gl.FLOAT, buf);
    const F = g.floatOK, pat = t * P.rate * P.pat, dim = Math.pow(many, -P.share); g.bind(F ? this.fb : null, ctx.w, ctx.h); if (F) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); } gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.bindVertexArray(this.vao);
    const U = { uTrk: this.trk, uIv: this.ivT, uRes: [ctx.w, ctx.h], uC: this.V.uC, uS: this.V.uS, uP: P.P, uPx: ctx.scale, uSeg: P.seg, uPat0: pat % 4096, uPatK: P.pat, uIM: { int: P.images }, uSub: { int: P.sub }, uNs: { int: nsub }, uFine: fine, uCol: [P.T0, P.q, P.p, P.expo * dim], uWid: P.wid, uIn: P.fadeIn, uDirect: F ? 0 : 1 };
    for (let im = 0; im < P.images; im++) for (const halo of [0, 1]) { g.use(this.pL, Object.assign({ uImg: { int: im }, uHalo: halo }, U)); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (P.seg + 1), halo ? m : m * nsub); }
    if (F) { gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR); g.bind(null, ctx.w, ctx.h); g.use(this.pT, { uAcc: this.acc, uGlow: this.zero, uRes: [ctx.w, ctx.h], uFrame: frame % 64, uGlowK: 0 }); g.tri(); }
    gl.bindVertexArray(null); gl.disable(gl.BLEND);
  }
  drop() { this.g.drop(this.trk, this.ivT, this.fb, this.acc, this.zero); this.trk = this.ivT = this.fb = this.acc = this.zero = null; }
  free() { this.drop(); }
}
E.variant('press', '押している間', (g, sh) => new PressScene(g, sh, Object.assign({}, SKY, {
  slots: 64, max: 40, sub: 12, images: 2, K: 400, P: 205, r0: 24, lead: 47, fadeIn: 26, tilt: [12, 36], L: [3.80, 3.97], dL: .05, fan: .05, seg: 260, rate: 2.8, T0: 6.5, q: .8, p: 1.15, expo: 1.4, share: .3, lines: 150, subMin: 4, pat: .22, wid: [.62, 9, .035]
})));

/* ---------------------------------------------------------------- */
/* 7 光の波紋                                                        */
/* ---------------------------------------------------------------- */
// 穴を真上から見た見取り図。遠くから来た平らな光の波が、穴のまわりで曲がり、遅れ、裏で重なる。
// 線の1本1本は「同じ瞬間に出た光」が今いる場所。位置 (r,θ) に光が届く時刻は T(r,θ) = -r* + ∫b dθ で、
// b(r,θ) は光の道筋 u'' = -u + 3u² を無限遠から解いて求める。
async function arrivalTable(o, pace) {
  const { NR, NT, R0, R1, TMAX } = o, ri = i => 2 + R0 * Math.pow((R1 - 2) / R0, i / (NR - 1)), us = new Float64Array(NR); for (let i = 0; i < NR; i++) us[i] = 1 / ri(i); // 外ほど u は小さい
  const lists = Array.from({ length: NR }, () => [[], []]), bs = [], BM = R1 * 1.25;
  for (let i = 1; i <= 160; i++) bs.push(BC * .985 * i / 160); for (let i = 1; i <= 150; i++) bs.push(BC - BC * .015 * Math.pow(1e-6, i / 150)); for (let i = 150; i >= 0; i--) bs.push(BC + .1 * Math.pow(1e-6, i / 150)); for (let i = 1; i <= 260; i++) bs.push(BC + .1 + (BM - BC - .1) * Math.pow(i / 260, 1.25));
  for (const b of bs) {
    if (!await pace()) return null; let u = 0, w = 1 / b, ps = 0, j = NR - 1, leg = 0; const h0 = .012 * Math.min(1, b);
    while (ps < TMAX + .05) {
      const h = h0, a1 = -u + 3 * u * u, u2 = u + .5 * h * w, w2 = w + .5 * h * a1, a2 = -u2 + 3 * u2 * u2, u3 = u + .5 * h * w2, w3 = w + .5 * h * a2, a3 = -u3 + 3 * u3 * u3, u4 = u + h * w3, w4 = w + h * a3, a4 = -u4 + 3 * u4 * u4;
      const un = u + h / 6 * (w + 2 * w2 + 2 * w3 + w4), wn = w + h / 6 * (a1 + 2 * a2 + 2 * a3 + a4);
      const hit = i => { let s = (us[i] - u) / (un - u); for (let k = 0; k < 3; k++) { const s2 = s * s, s3 = s2 * s, v = (2 * s3 - 3 * s2 + 1) * u + (s3 - 2 * s2 + s) * h * w + (3 * s2 - 2 * s3) * un + (s3 - s2) * h * wn - us[i], d = (6 * s2 - 6 * s) * (u - un) + (3 * s2 - 4 * s + 1) * h * w + (3 * s2 - 2 * s) * h * wn; s = clamp(s - v / (d || 1e-9), 0, 1); } lists[i][leg].push([ps + s * h, b]); };
      if (leg === 0) { while (j >= 0 && us[j] <= un) hit(j--); if (wn < 0) { leg = 1; j++; while (j < NR && us[j] > un) { if (us[j] <= u) { hit(j); } j++; } } }
      else while (j < NR && us[j] > un) { if (us[j] <= u) hit(j); j++; }
      u = un; w = wn; ps += h; if (u > .5 || u <= 0 || (leg && j >= NR)) break;
    }
  }
  // その半径がちょうど最接近点になる光も加える（そこで b が最大になる）
  for (let i = 0; i < NR; i++) { const r = ri(i); if (r < 3.02) continue; let u = 1 / r, w = 0, ps = 0; for (let k = 0; k < 4000; k++) { const h = .01, a1 = -u + 3 * u * u, u2 = u + .5 * h * w, w2 = w + .5 * h * a1, a2 = -u2 + 3 * u2 * u2, u3 = u + .5 * h * w2, w3 = w + .5 * h * a2, a3 = -u3 + 3 * u3 * u3, u4 = u + h * w3, w4 = w + h * a3, a4 = -u4 + 3 * u4 * u4, un = u + h / 6 * (w + 2 * w2 + 2 * w3 + w4); if (un <= 0) { ps += h * u / (u - un); break; } w += h / 6 * (a1 + 2 * a2 + 2 * a3 + a4); u = un; ps += h; } lists[i][0].push([ps, r / Math.sqrt(1 - 2 / r)]); }
  const out = new Float32Array(NR * NT * 2), dT = TMAX / (NT - 1);
  for (let i = 0; i < NR; i++) {
    const r = ri(i), L = [[0, 0], ...lists[i][0].sort((a, b) => a[0] - b[0]), ...lists[i][1].sort((a, b) => a[0] - b[0])]; let k = 0, T = -r, pb = 0; // T には 2ln(r/2-1) を足した形で持つ
    for (let j = 0; j < NT; j++) { const th = j * dT; while (k < L.length - 2 && L[k + 1][0] < th) k++; const a = L[k], c = L[k + 1] || a, f = clamp((th - a[0]) / ((c[0] - a[0]) || 1), 0, 1), b = a[1] + (c[1] - a[1]) * f; if (j) T += .5 * (pb + b) * dT; pb = b; const o2 = (i * NT + j) * 2; out[o2] = T; out[o2 + 1] = b; }
  }
  return { data: out, w: NT, h: NR };
}
const FS_WMAP = HEAD + `
uint pack3(vec3 a){ uvec3 q=uvec3(a*1023.+.5); return (1u<<30)|(q.x<<20)|(q.y<<10)|q.z; } // 0 は「穴の中」に取っておく
uniform sampler2D uTab; uniform vec2 uC,uDir; uniform float uM,uR0,uR1,uTM; out uvec4 o; // uM: 1M あたりの画素
vec2 tab(float r,float th){ vec2 z=vec2(textureSize(uTab,0)); float y=clamp(log(max(r-2.,uR0)/uR0)/log((uR1-2.)/uR0),0.,1.)*(z.y-1.),x=clamp(th/uTM,0.,1.)*(z.x-1.); ivec2 i=ivec2(min(vec2(x,y),z-2.)); vec2 f=vec2(x,y)-vec2(i);
  return mix(mix(texelFetch(uTab,i,0).xy,texelFetch(uTab,i+ivec2(1,0),0).xy,f.x),mix(texelFetch(uTab,i+ivec2(0,1),0).xy,texelFetch(uTab,i+ivec2(1,1),0).xy,f.x),f.y); }
void main(){ vec2 d=(gl_FragCoord.xy-uC)/uM; float r=length(d); if(r<=2.+uR0){ o=uvec4(0u); return; } float th=acos(clamp(-dot(d/r,uDir),-1.,1.)); // θ=0 が光の来る側
  float A[3]; float T[3]; for(int k=0;k<3;k++){ float s=k==0?th:(k==1?2.*PI-th:2.*PI+th); vec2 q=tab(r,s); float e=.02*(r-2.)+.002, db=(tab(r+e,s).y-tab(max(r-e,2.+uR0),s).y)/(r+e-max(r-e,2.+uR0)); // 光の強さ = |∂b/∂r| / sinθ（光の束の断面積の比）
    T[k]=q.x-2.*log(r*.5-1.); A[k]=abs(db)/max(abs(sin(s)),.04); if(s<.05) A[k]=1.; }
  o=uvec4(floatBitsToUint(T[0]),floatBitsToUint(T[1]),floatBitsToUint(T[2]),pack3(sqrt(clamp(vec3(A[0],A[1],A[2])/8.,0.,1.)))); }`;
const FS_WAVE = HEAD + E.G_HASH + E.G_COLOR + `
uniform usampler2D uMap; uniform sampler2D uHist; uniform vec2 uC,uRes,uLit; uniform float uM,uLam,uFrame,uBase,uSheen; uniform vec4 uLook,uAmp; uniform vec2 uFall; uniform int uK0; out vec4 o;
vec3 rd(ivec2 q){ return uintBitsToFloat(texelFetch(uMap,clamp(q,ivec2(0),ivec2(uRes)-1),0).xyz); }
void main(){ ivec2 q=ivec2(gl_FragCoord.xy); uvec4 v=texelFetch(uMap,q,0); vec2 d=(gl_FragCoord.xy-uC)/uM; float r=length(d); if(v.w==0u){ o=vec4(0.,0.,0.,1.); return; }
  vec3 T=uintBitsToFloat(v.xyz), A=vec3((v.w>>20)&1023u,(v.w>>10)&1023u,v.w&1023u)/1023.; A=A*A*8.; vec3 X=rd(q+ivec2(1,0))-rd(q-ivec2(1,0)),Y=rd(q+ivec2(0,1))-rd(q-ivec2(0,1)); float f=1.-2./r; vec2 s=vec2(0.); // s: (銀の線, 金の線)
  for(int j=0;j<3;j++){ if(A[j]<.03) continue; vec2 g=.5*vec2(X[j],Y[j])/uLam; float gl=length(g); vec2 gn=gl>1e-6?g/gl:vec2(1.,0.); if(gl>4.) gl=4.; float p=T[j]/uLam-uBase, k=floor(p+.5), x=p-k; int c=int(k)+uK0; // c は線の番号。流れても変わらない
    float I=clamp(A[j],0.,2.2); I=pow(I,uLook.x)*(j==0?1.:smoothstep(.06,.7,I)); float w0=uLook.y,w=sqrt(w0*w0+.30*gl*gl),wg=sqrt(.09+.30*gl*gl); vec2 e=vec2(0.);
    for(int n=-1;n<=1;n++){ vec2 hu=texelFetch(uHist,ivec2((c+n)&511,0),0).rg; float h=hu.x,u=hu.y,y=x-float(n),l=exp(-y*y/(w*w))*w0/w+uAmp.w*exp(-y*y/(wg*wg))*.3/wg; e+=l*vec2((uAmp.x+uAmp.y*pow(u,uAmp.z))*(1.-.7*min(h*2.,1.)),h*(.55+1.1*u*u)); }
    s+=I*e*mix(1.,.30+1.5*pow(abs(dot(gn,uLit)),4.),uSheen); }
  s*=uLook.z*pow(f,uLook.w)*mix(1.,uFall.y,smoothstep(3.,uFall.x,r))*smoothstep(0.,3.,(r-2.)*uM); float m=smoothstep(.0,.62,f);
  vec3 col=s.x*mix(vec3(1.,.62,.32),vec3(.93,.97,1.),m)+s.y*mix(vec3(1.,.40,.12),vec3(1.,.72,.36),m); o=vec4(dither(tone(col),gl_FragCoord.xy,uFrame),1.); }`;
let arrival = null;
class WaveScene {
  constructor(g, sh, P) { this.g = g; this.P = P; this.pM = g.program(VS, FS_WMAP); this.pW = g.program(VS, FS_WAVE); this.need = [this.pM, this.pW]; this.ev = []; this.buf = new Uint8Array(1024); this.key = ''; const r = E.rng(77); for (let i = 0; i < 512; i++) this.buf[i * 2 + 1] = Math.floor(256 * r()); } // buf: 線ごとの (押していたか, 明るさのばらつき)
  async build(ctx) {
    const { g, P } = this, gl = g.gl; this.free(); this.ctx = ctx; const L = Object.assign({}, P, P.layout(ctx.cw, ctx.ch)), s = ctx.scale; this.L = L;
    if (!arrival) arrival = await arrivalTable(P.tab, pacer(ctx)); if (!arrival) return; const tab = g.tex(arrival.w, arrival.h, ['RG32F', 'RG', 'FLOAT'], arrival.data);
    const a = L.dir * RAD; this.U = { uC: [ctx.w / 2 + (L.cx || 0) * s, ctx.h / 2 - (L.cy || 0) * s], uDir: [Math.cos(a), Math.sin(a)], uM: L.hole * s / 2, uRes: [ctx.w, ctx.h] };
    this.map = g.tex(ctx.w, ctx.h, ['RGBA32UI', 'RGBA_INTEGER', 'UNSIGNED_INT'], null); const f = g.target(this.map); g.bind(f); g.use(this.pM, Object.assign({ uTab: tab, uR0: P.tab.R0, uR1: P.tab.R1, uTM: P.tab.TMAX }, this.U)); g.tri(); gl.deleteFramebuffer(f.fb); g.drop(tab);
    this.hist = g.tex(512, 1, ['RG8', 'RG', 'UNSIGNED_BYTE'], this.buf); this.key = '';
    const re = (Math.abs(Math.cos(a)) * ctx.w + Math.abs(Math.sin(a)) * ctx.h) / 2 / s / (L.hole / 2); this.edge = -re - 2 * Math.log(re / 2 - 1); // 画面の端に光が届く時刻
  }
  // 誰かが押している間に端を通った線だけが金色になる
  setActive(n, now) { const e = this.ev, l = e[e.length - 1]; if (l && l.n === n) return; if (l && now <= l.t) l.n = n; else e.push({ t: now, n }); if (e.length > 400) e.splice(0, 100); }
  warm(t, n) { const L = this.L, r = E.rng(3); this.ev = []; let x = t - 260; while (x < t) { const on = 5 + 16 * r(), off = 4 + 14 * r(); this.ev.push({ t: x, n }, { t: x + on, n: 0 }); x += on + off; } this.key = ''; }
  level(t0, t1) { let m = 0; for (let i = 0; i < this.ev.length; i++) { const e = this.ev[i], z = i + 1 < this.ev.length ? this.ev[i + 1].t : Infinity; if (e.t < t1 && z > t0) m = Math.max(m, e.n); } return m <= 0 ? 0 : Math.min(1, .62 + .08 * Math.log2(m)); }
  draw(t, frame) {
    const { g, ctx, L, buf } = this, gl = g.gl, per = L.lam / L.rate, c = t / per, k = Math.floor(c), li = (L.lit || 0) * RAD, first = Math.floor(this.edge / L.lam - c);
    const key = first + ':' + this.ev.length + ':' + (this.ev.length ? this.ev[this.ev.length - 1].n : 0);
    if (key !== this.key) { this.key = key; for (let i = 0; i < 400; i++) { const id = first + i, t0 = (this.edge / L.lam - id - 1) * per; buf[(((id % 512) + 512) % 512) * 2] = Math.round(255 * this.level(t0, Math.min(t0 + per, t))); } for (let i = 1; i < 100; i++) buf[((((first - i) % 512) + 512) % 512) * 2] = 0; gl.bindTexture(gl.TEXTURE_2D, this.hist.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 1, gl.RG, gl.UNSIGNED_BYTE, buf); }
    g.bind(null, ctx.w, ctx.h); g.use(this.pW, Object.assign({ uMap: this.map, uHist: this.hist, uLam: L.lam, uBase: c - k, uK0: { int: -k | 0 }, uFrame: frame % 64, uLook: L.look, uAmp: L.amp, uFall: L.fall, uSheen: L.sheen, uLit: [Math.cos(li), Math.sin(li)] }, this.U)); g.tri();
  }
  free() { this.g.drop(this.map, this.hist); this.map = this.hist = null; }
}
E.variant('wave', '光の波紋', (g, sh) => new WaveScene(g, sh, {
  tab: { NR: 260, NT: 1400, R0: .002, R1: 26, TMAX: 3 * PI }, lam: .26, rate: .26, look: [.6, .06, 1.2, .7], amp: [.07, .95, 6, .045], fall: [9, .55], sheen: .85, lit: 150,
  layout: (w, h) => portrait(w, h) ? { hole: .335 * w, dir: -90, cy: 10, lit: -58, fall: [6.5, .5] } : { hole: Math.max(130, .2 * h), dir: 0, cy: 8 }
}));

/* ---------------------------------------------------------------- */
/* 8 井戸の底                                                        */
/* ---------------------------------------------------------------- */
// 地平面のすぐ外（r0 が 2 をわずかに超える所）で止まり、穴に背を向けて見上げる。空全体が丸い窓に縮み、
// 外の時間は 1/√(1-2/r0) 倍の速さで進む。誰かが押している間は少し深く沈み、窓が縮んで外がさらに速くなる。
// 外から来る光の道筋は u'' = -u + 3u² を無限遠から解いたもの。深さごとの向きを表にして、毎フレームはその間をつなぐ。
const WELL = { NB: 420, ND: 72, U0: 1 / 2.6, U1: 1 / 2.004 };
let wellRays = null;
function wellTable() {
  if (wellRays) return wellRays; const { NB, ND, U0, U1 } = WELL, b = new Float64Array(NB), P = new Float32Array(NB * ND);
  for (let i = 0; i < NB; i++) {
    b[i] = i < 140 ? BC * .97 * (i + .5) / 140 : BC - BC * .03 * Math.pow(1e-8, (i - 140) / (NB - 141));
    let u = 0, w = 1 / b[i], ps = 0, d = 0; const h = .008 * Math.min(1, b[i]);
    while (d < ND) {
      const a1 = -u + 3 * u * u, u2 = u + .5 * h * w, w2 = w + .5 * h * a1, a2 = -u2 + 3 * u2 * u2, u3 = u + .5 * h * w2, w3 = w + .5 * h * a2, a3 = -u3 + 3 * u3 * u3, u4 = u + h * w3, w4 = w + h * a3, a4 = -u4 + 3 * u4 * u4;
      const un = u + h / 6 * (w + 2 * w2 + 2 * w3 + w4); while (d < ND && U0 + (U1 - U0) * d / (ND - 1) <= un) { P[d * NB + i] = ps + h * (U0 + (U1 - U0) * d / (ND - 1) - u) / (un - u); d++; }
      w += h / 6 * (a1 + 2 * a2 + 2 * a3 + a4); u = un; ps += h; if (ps > 40) { for (; d < ND; d++) P[d * NB + i] = 40; }
    }
  }
  return wellRays = { b, P };
}
const VS_TRAIL = `#version 300 es
precision highp float; precision highp sampler2D;
#define PI 3.14159265358979
layout(location=0) in vec4 aDir; layout(location=1) in vec4 aCol;
uniform mat3 uRot; uniform vec2 uRes,uC; uniform float uS,uImg,uMag,uPx,uArc,uSeg,uCalm; out vec3 vC; out vec2 vU; // uCalm: 数字のまわりの星を暗くする割合
` + E.G_SKYPOS + `
// 空の向き → 窓の中の位置（画素）と明るさの倍率
vec3 place(float al){ float c=cos(al),s=sin(al); vec3 d=uRot*vec3(c*aDir.x-s*aDir.y,s*aDir.x+c*aDir.y,aDir.z); float psi=acos(clamp(d.z,-1.,1.)); vec2 n=length(d.xy)>1e-6?normalize(d.xy):vec2(1.,0.);
  float P=uImg<.5?psi:(uImg<1.5?2.*PI-psi:2.*PI+psi); if(uImg>.5&&uImg<1.5) n=-n; float th=PI-thetaOf(P),e=.01,dt=abs(thetaOf(P+e)-thetaOf(max(P-e,0.)))/(P<e?e+P:2.*e); return vec3(uC+uS*2.*tan(th*.5)*n,dt*sin(th)/max(sin(psi),.02)); }
float off(float al){ float c=cos(al),s=sin(al); vec3 d=uRot*vec3(c*aDir.x-s*aDir.y,s*aDir.x+c*aDir.y,aDir.z); return length(d.xy); }
void main(){ float A=min(uArc,2.2*min(off(0.),min(off(-uArc*.5),off(-uArc)))); // 真裏や真上を通る星は向きが急に変わるので、筋を短くする
  float v=float(gl_VertexID>>1)/uSeg,side=float(gl_VertexID&1)*2.-1.,al=-A*v; vec3 q=place(al),q1=place(al+.004),q0=place(al-.004),h=place(0.),m=place(-A*.5),z=place(-A); vec2 d=q1.xy-q0.xy; float dl=length(d); d=dl>1e-4?d/dl:vec2(1.,0.);
  float len=length(h.xy-m.xy)+length(m.xy-z.xy), f=aDir.w*min(h.z*uMag,40.), W=uPx*(.34+.17*clamp(log2(1.+f),0.,3.)), R=W*2.3; vec2 p=q.xy+d*(v<.001?R:(v>.999?-R:0.))+vec2(-d.y,d.x)*side*R;
  float I=f/(1.+.07*len/W), calm=mix(uCalm,1.,smoothstep(.75,1.35,length((q.xy-uRes*.5+vec2(0.,22.*uPx))/vec2(150.,95.)/uPx))); if(I<.006||len>uS*1.2){ gl_Position=vec4(2.,2.,0.,1.); return; } vC=aCol.rgb*I*calm; vU=vec2(v,side*2.3); gl_Position=vec4(p/uRes*2.-1.,0.,1.); }`;
const FS_TRAIL = HEAD + `
in vec3 vC; in vec2 vU; out vec4 o; void main(){ vec3 c=vC*exp(-vU.y*vU.y*1.5)*(1.-vU.x)*(1.-vU.x*.5); c=1.-exp(-c*1.8); o=vec4(pow(c,vec3(1./2.)),0.); }`;
class WellScene extends SkyScene {
  constructor(g, sh, P) { super(g, sh, P); const gl = g.gl; this.pTr = g.program(VS_TRAIL, FS_TRAIL); this.need = [this.pSky, this.pTr]; this.ev = []; this.N = 1024; this.invA = new Float32Array(this.N); this.fwdA = new Float32Array(this.N); }
  async build(ctx) {
    const { g, P } = this, gl = g.gl; this.ctx = ctx; this.L = P.layout(ctx.cw, ctx.ch); this.free(); this.sky = await loadSky(this.sh, ctx.base); if (!ctx.alive()) return; wellTable();
    if (!this.st) { // 外の光は青方偏移して届くので、星の温度を上げて色を決める
      const st = this.st = starField(g, P.stars, 23, Object.assign({ heat: P.heat }, this.sky)); gl.bindVertexArray(st.vao); gl.vertexAttribDivisor(0, 1); gl.vertexAttribDivisor(1, 1); gl.bindVertexArray(null);
    }
    this.inv = g.tex(this.N, 1, ['R32F', 'RED', 'FLOAT'], this.invA); this.fwd = g.tex(this.N, 1, ['R32F', 'RED', 'FLOAT'], this.fwdA);
  }
  setActive(n, now) { const e = this.ev, l = e[e.length - 1]; if (l && l.n === n) return; const x = this.sunk(now); this.ev = [{ t: now, n, x }]; }
  warm(t, n) { this.ev = [{ t: t - 1e4, n, x: 0 }]; }
  // どれだけ沈んでいるか（0 から 1）。押し始めと離した後は、ゆっくり動く
  sunk(t) { const e = this.ev[0]; if (!e) return 0; const goal = e.n > 0 ? Math.min(1, .72 + .05 * Math.log2(e.n)) : 0; return goal + (e.x - goal) * Math.exp(-Math.max(t - e.t, 0) / 4); }
  // 外の時間の進み。沈み方が変わっても途切れないよう、速さを積分して求める
  outside(t) { const e = this.ev[0], P = this.P, k = z => 1 / Math.sqrt(1 - 2 / this.depth(z)); if (!e) return t * k(0); if (this.oe !== e) { this.o0 = this.oe ? this.outA(e.t, this.oe, this.o0) : e.t * k(0); this.oe = e; } return this.outA(t, e, this.o0); }
  outA(t, e, o0) { const n = 24, T = Math.max(t - e.t, 0), k = x => 1 / Math.sqrt(1 - 2 / this.depth(x)), goal = e.n > 0 ? Math.min(1, .72 + .05 * Math.log2(e.n)) : 0, A = Math.min(T, 40); let s = 0; for (let i = 0; i < n; i++) s += k(goal + (e.x - goal) * Math.exp(-(i + .5) / n * A / 4)); return o0 + s * A / n + (T - A) * k(goal); }
  depth(x) { const P = this.P; return 2 + (P.r0 - 2) * Math.pow((P.r1 - 2) / (P.r0 - 2), x); }
  draw(t, frame) {
    const { g, ctx, P, L, N, invA, fwdA } = this, gl = g.gl, { NB, ND, U0, U1 } = WELL, W = wellTable(), r0 = this.depth(this.sunk(t)), f = Math.sqrt(1 - 2 / r0), y = clamp((1 / r0 - U0) / (U1 - U0), 0, .99999) * (ND - 1), d = Math.floor(y), fy = y - d, ang = b => Math.asin(Math.min(b * f / r0, 1)), te = ang(BC), thC = PI - te, PM = 3 * PI;
    const psi = i => W.P[d * NB + i] * (1 - fy) + W.P[(d + 1) * NB + i] * fy; let j = 0;
    for (let i = 0; i < N; i++) { const p = i / (N - 1) * PM; while (j < NB - 2 && psi(j + 1) < p) j++; const a = j === 0 && p < psi(0) ? 0 : psi(j), c = j === 0 && p < psi(0) ? psi(0) : psi(j + 1), ta = j === 0 && p < psi(0) ? 0 : ang(W.b[j]), tc = j === 0 && p < psi(0) ? ang(W.b[0]) : ang(W.b[j + 1]); invA[i] = PI - (ta + (tc - ta) * clamp((p - a) / (c - a || 1), 0, 1)); }
    j = 0; for (let i = N - 1; i >= 0; i--) { const e = 1e-6 * Math.pow(te / 1e-6, i / (N - 1)), b = Math.sin(te - e) * r0 / f; while (j < NB - 2 && W.b[j + 1] < b) j++; const lo = b < W.b[0] ? 0 : W.b[j], hi = b < W.b[0] ? W.b[0] : W.b[j + 1], pa = b < W.b[0] ? 0 : psi(j), pc = b < W.b[0] ? psi(0) : psi(j + 1), q = hi >= BC * .97 && lo > BC * .97 - .1 ? (Math.log(BC - lo) - Math.log(Math.max(BC - b, 1e-12))) / (Math.log(BC - lo) - Math.log(Math.max(BC - hi, 1e-12))) : (b - lo) / (hi - lo || 1); fwdA[i] = pa + (pc - pa) * clamp(q, 0, 1); }
    for (const [x, a] of [[this.inv, invA], [this.fwd, fwdA]]) { gl.bindTexture(gl.TEXTURE_2D, x.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, 1, gl.RED, gl.FLOAT, a); }
    const s = ctx.scale, S = L.win * s / (2 * Math.tan(Math.asin(BC * Math.sqrt(1 - 2 / P.r0) / P.r0) / 2)), z = S * 2 * Math.tan(te / 2) / (L.win * s), V = { uC: [ctx.w / 2 + L.cx * s * z, ctx.h / 2 - L.ay * s - (L.cy - L.ay) * s * z], uS: S, uD: 1, uInv: 1, uRoll: [1, 0] }; // 窓は (0, ay) に向かって縮む
    const spin = (this.outside(t) * P.drift + P.lon) * RAD, R = E.mul3(E.rotZ(L.az * RAD), E.mul3(E.rotX(P.lean * RAD), E.rotZ(spin))), T = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
    g.bind(null, ctx.w, ctx.h); g.use(this.pSky, Object.assign({ uSky: this.sky.tex, uFwd: this.fwd, uInvRot: E.colMajor(T), uThC: thC, uFM: N, uFrame: frame % 64, uSkyE: P.skyE, uSkyP: P.skyP, uUp: 1, uTint: P.tint, uHalo: [P.halo[0], P.halo[1] * s] }, V)); g.tri();
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); for (const k of [0, 1, 2]) { g.use(this.pTr, Object.assign({ uInvT: this.inv, uPM: PM, uIN: N, uRot: E.colMajor(R), uRes: [ctx.w, ctx.h], uMag: P.starMag, uPx: s, uArc: P.drift / f * P.expose * RAD, uSeg: P.seg, uImg: k, uCalm: P.calm }, V)); gl.bindVertexArray(this.st.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (P.seg + 1), k ? Math.min(this.st.n, 5000) : this.st.n); } gl.bindVertexArray(null); gl.disable(gl.BLEND);
  }
  free() { this.g.drop(this.inv, this.fwd); this.inv = this.fwd = null; }
}
E.variant('well', '井戸の底', (g, sh) => new WellScene(g, sh, {
  r0: 2.12, r1: 2.075, stars: 9000, starMag: 4, heat: 4.2, skyE: 1.15, skyP: 2.3, tint: [.46, .68, 1.25], halo: [.012, 16], lon: 0, lean: 68, drift: .42, expose: 6, seg: 14, calm: .3,
  layout: (w, h) => portrait(w, h) ? { win: Math.min(.41 * w, .19 * h), az: 20, cx: 0, cy: -.268 * h, ay: -.268 * h } : { win: Math.max(230, .4 * h), az: 20, cx: -20, cy: -.118 * h, ay: 22 }
}));

/* ---------------------------------------------------------------- */
/* groma から使う入口                                                */
/* ---------------------------------------------------------------- */
X.create = function (box, opt = {}) {
  const cv = document.createElement('canvas'); cv.setAttribute('aria-hidden', 'true'); cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block'; box.appendChild(cv);
  const g = new GL(cv); if (!g.gl) { cv.remove(); return null; }
  const sh = new Shared(g), scenes = {}; let cur = null, want = null, token = 0, running = false, raf = 0, frame = 0, active = 0, t0 = 0, held = 0, size = '', quality = opt.quality || 1, busy = false, slow = 0, fps = 0, last = 0;
  const breathe = () => opt.sync ? Promise.resolve() : new Promise(r => setTimeout(r, 0));
  function measure(s) {
    const r = box.getBoundingClientRect(), cw = Math.max(1, r.width || innerWidth), ch = Math.max(1, r.height || innerHeight);
    const small = Math.min(cw, ch) < 600, cap = opt.maxPixels || (small && s && s.P && s.P.smallPixels) || 3.4e6, dpr = Math.min(opt.dpr || window.devicePixelRatio || 1, 3), scale = Math.min(dpr, Math.sqrt(cap / (cw * ch))) * quality;
    return { cw, ch, scale, w: Math.round(cw * scale), h: Math.round(ch * scale), breathe, base: opt.base, sync: opt.sync };
  }
  // 端末の都合で描画の権利が切れても（スマホを長く裏に回したときなど）、戻ったら作り直す
  cv.addEventListener('webglcontextlost', e => { e.preventDefault(); token++; cur = null; });
  cv.addEventListener('webglcontextrestored', () => { const n = new GL(cv); Object.assign(g, { par: n.par, aniso: n.aniso, vao: n.vao, progs: n.progs }); sh.cache = {}; sh.skyP = null; for (const k in scenes) delete scenes[k]; if (want) prepare(want); });
  const now = () => (held || performance.now()) / 1000 - t0;
  let line = Promise.resolve(); // 計算は一つずつ。途中で別の種類や大きさに変わったら、古い計算はやめる
  async function prepare(id) {
    const my = ++token, alive = () => my === token; want = id; const s = scenes[id] || (scenes[id] = E.VARIANTS[id](g, sh));
    await g.ready(s.need); if (!alive()) return;
    return new Promise((ok, ng) => { line = line.then(async () => {
      if (!alive()) return; const show = () => { if (s.setActive) s.setActive(active, clock()); cur = s; paint(); ok(); }; let shown = false;
      const m = Object.assign(measure(s), { alive, early: () => { shown = true; show(); } }); size = m.w + 'x' + m.h; if (cur && cur !== s && cur.free) cur.free(); cur = null;
      if (cv.width !== m.w || cv.height !== m.h) { cv.width = m.w; cv.height = m.h; }
      busy = true; try { await s.build(m); } finally { busy = false; slow = 0; } if (!alive()) { if (cur === s) cur = null; s.free(); return; }
      if (!shown) show();
    }).then(ok, ng); });
  }
  const clock = () => now() + (opt.offset === undefined ? 40 : opt.offset); // 場面の時刻
  function paint(t) { if (cur) cur.draw(t === undefined ? clock() : t, frame++); }
  function tick(ts) {
    if (!running) return; raf = requestAnimationFrame(tick);
    if (last) { const d = ts - last; fps = fps ? fps * .95 + 50 / Math.max(d, 1) : 1000 / Math.max(d, 1);
      // 実機で重いときだけ、描く細かさを一段下げて作り直す
      if (cur && !opt.sync && !busy) { slow = d > 34 ? slow + 1 : Math.max(0, slow - .5); if (slow > 50 && quality > .5) { slow = 0; quality *= .75; prepare(want); } } }
    last = ts; paint();
  }
  const api = {
    canvas: cv, list: X.list,
    use: id => prepare(id),
    start() { if (running) return; running = true; last = 0; slow = 0; if (held) { t0 += (performance.now() - held) / 1000; held = 0; } raf = requestAnimationFrame(tick); },
    stop() { if (!running) return; running = false; cancelAnimationFrame(raf); held = performance.now(); },
    resize() { const m = measure(want && scenes[want]); if (want && m.w + 'x' + m.h !== size) return prepare(want); },
    setActive(n) { active = n; if (cur && cur.setActive) cur.setActive(n, clock()); },
    fps: () => fps, quality: () => quality, renderAt: t => paint(t), scene: () => cur, gl: g
  };
  t0 = performance.now() / 1000; held = performance.now();
  return api;
};
})();
