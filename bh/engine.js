/*
  groma のブラックホール背景エンジン（WebGL2・外部ライブラリなし）

  使い方:
    const bh = GromaBlackHoles.create(containerElement);
    bh.use('edge');      // 種類を選ぶ（GromaBlackHoles.list に一覧）
    bh.start(); bh.stop(); bh.resize();
    bh.setActive(3);     // 今押している人数

  単位は G = M = c = 1（長さも時間も GM/c² で測る）。
  光の道筋は最初に一度だけ解いて表に保存し、毎フレームは模様の動きだけを描く。
*/
(function () {
'use strict';

const PI = Math.PI;
const BC = 3 * Math.sqrt(3);            // 自転なしの影の半径 5.196…

/* ------------------------------------------------------------------ */
/* 1. 測地線を数値で解いて表にする（自転なし）                          */
/* ------------------------------------------------------------------ */
// 光の軌道は u = 1/r として u'' = -u + 3u²（' は中心から見た角度 ψ での微分）。
// 観測者（距離 D）から逆向きにたどり、各 ψ での u と、光が届くまでの時間を記録する。
const RAY = { NI: 320, NO: 960, NP: 640, PSI: 3.35 * PI, D0: 1e-5, BMAX: 64 };

function rowToB(row) {
  const { NI, NO, D0, BMAX } = RAY;
  if (row < NI) return BC - D0 * Math.pow(BC / D0, 1 - row / (NI - 1));
  return BC + D0 * Math.pow((BMAX - BC) / D0, (row - NI) / (NO - 1));
}

const rayCache = new Map();
function rayTable(D) {
  if (rayCache.has(D)) return rayCache.get(D);
  const { NI, NO, NP, PSI } = RAY, NB = NI + NO, SUB = 2;
  const out = new Float32Array(NB * NP * 2);
  const h = PSI / (NP - 1) / SUB, uD = 1 / D;
  for (let row = 0; row < NB; row++) {
    const b = Math.max(rowToB(row), 1e-4), ib = 1 / b;
    let u = uD, w = Math.sqrt(Math.max(ib * ib - uD * uD * (1 - 2 * uD), 0)), T = 0;
    let mode = 0, us = 0, k0 = 0, Tend = 0;           // 1: 逃げた  2: 吸い込まれた
    // T は地平面でも発散しない形（光の時間 + 2 ln|r/2-1|）で積分する
    const dT = (u, w) => (w * w * (1 + 2 * u) + u * u) / (u * u * (ib + 2 * u * w));
    let o = row * NP * 2;
    for (let k = 0; k < NP; k++, o += 2) {
      if (mode === 1) { out[o] = us * (k - k0); out[o + 1] = Tend; continue; }
      if (mode === 2) { out[o] = 1.2; out[o + 1] = Tend; continue; }
      out[o] = u; out[o + 1] = T;
      for (let s = 0; s < SUB; s++) {
        const a1 = -u + 3 * u * u, u2 = u + .5 * h * w, w2 = w + .5 * h * a1;
        const a2 = -u2 + 3 * u2 * u2, u3 = u + .5 * h * w2, w3 = w + .5 * h * a2;
        const a3 = -u3 + 3 * u3 * u3, u4 = u + h * w3, w4 = w + h * a3, a4 = -u4 + 3 * u4 * u4;
        const un = u + h / 6 * (w + 2 * w2 + 2 * w3 + w4), wn = w + h / 6 * (a1 + 2 * a2 + 2 * a3 + a4);
        if (un <= 1e-4) { mode = 1; us = wn * h * SUB; k0 = k + u / Math.max(-w * h * SUB, 1e-9); Tend = T; break; }
        if (un >= 1.2) { mode = 2; Tend = T; break; }
        T += h / 6 * (dT(u, w) + 2 * dT(u2, w2) + 2 * dT(u3, w3) + dT(u4, w4));
        u = un; w = wn;
      }
    }
  }
  const t = { data: out, width: NP, height: NB, D };
  rayCache.set(D, t);
  return t;
}

// 視線の角度 θ（穴の中心から）と、光が最後に向かう空の角度 Ψ の対応。Ψ から θ を引く表。
// 観測者は距離 D で静止。inside=true なら穴のすぐそば（D<3）から外を見上げる場合。
const skyCache = new Map();
function sweep(D, th) {
  // 角度 θ の光を逆にたどり、無限遠までに回る角度を返す。吸い込まれたら Infinity
  const f = Math.sqrt(1 - 2 / D), b = Math.abs(D * Math.sin(th) / f), ib = 1 / Math.max(b, 1e-9);
  let u = 1 / D, w = Math.sqrt(Math.max(ib * ib - u * u * (1 - 2 * u), 0)) * (Math.cos(th) >= 0 ? 1 : -1), psi = 0;
  if (b < 1e-7) return Math.cos(th) > 0 ? Infinity : 0;
  for (let n = 0; n < 200000; n++) {
    const h = Math.min(.02, .02 / Math.max(Math.abs(w) / Math.max(u, .02), 1));
    const a1 = -u + 3 * u * u, u2 = u + .5 * h * w, w2 = w + .5 * h * a1, a2 = -u2 + 3 * u2 * u2, u3 = u + .5 * h * w2, w3 = w + .5 * h * a2;
    const a3 = -u3 + 3 * u3 * u3, u4 = u + h * w3, w4 = w + h * a3, a4 = -u4 + 3 * u4 * u4;
    const un = u + h / 6 * (w + 2 * w2 + 2 * w3 + w4), wn = w + h / 6 * (a1 + 2 * a2 + 2 * a3 + a4);
    if (un <= 0) return psi + h * u / (u - un);
    if (un >= .5) return Infinity;
    u = un; w = wn; psi += h;
  }
  return Infinity;
}
// 臨界の角度 θc（影の縁）
function criticalAngle(D) {
  const s = BC * Math.sqrt(1 - 2 / D) / D;
  return D >= 3 ? Math.asin(s) : PI - Math.asin(s);
}
function skyTable(D, N = 2048, PMAX = 3 * PI) {
  const key = D + ':' + N; if (skyCache.has(key)) return skyCache.get(key);
  const tc = criticalAngle(D), K = 1400, th = new Float64Array(K), ps = new Float64Array(K);
  // θ = θc + ε を ε の対数で細かく取る（縁の近くで光は何周もするため）
  for (let i = 0; i < K; i++) {
    const q = i / (K - 1), e = 1e-7 * Math.pow((PI - tc) / 1e-7, 1 - q);
    th[i] = tc + e; ps[i] = i === 0 ? 0 : sweep(D, th[i]);
  }
  const out = new Float32Array(N); let j = 0;
  for (let i = 0; i < N; i++) {
    const p = i / (N - 1) * PMAX;
    while (j < K - 2 && ps[j + 1] < p) j++;
    const f = Math.min(Math.max((p - ps[j]) / (ps[j + 1] - ps[j]), 0), 1);
    out[i] = th[j] + (th[j + 1] - th[j]) * f;
  }
  // 逆向き: θ → Ψ（画面の1画素ごとに空の向きを引く）。ε の対数で並べる
  const M = 2048, fwd = new Float32Array(M); let l = K - 1;
  for (let i = 0; i < M; i++) {
    const e = 1e-6 * Math.pow((PI - tc) / 1e-6, i / (M - 1)), t = tc + e;
    while (l > 1 && th[l - 1] < t) l--;
    const f = Math.min(Math.max((Math.log(e) - Math.log(th[l] - tc)) / (Math.log(th[l - 1] - tc) - Math.log(th[l] - tc)), 0), 1);
    fwd[i] = ps[l] + (ps[l - 1] - ps[l]) * f;
  }
  const t = { inv: out, fwd, thetaC: tc, PMAX, N, M, D };
  skyCache.set(key, t); return t;
}

// 円盤の明るさ（Page–Thorne の薄い円盤。最内安定軌道で応力ゼロ）
function isco(a) {
  const z1 = 1 + Math.cbrt(1 - a * a) * (Math.cbrt(1 + a) + Math.cbrt(1 - a)), z2 = Math.sqrt(3 * a * a + z1 * z1);
  return 3 + z2 - Math.sign(a || 1) * Math.sqrt((3 - z1) * (3 + z1 + 2 * z2));
}
function pageThorne(r, a) {
  a = Math.abs(a) < 1e-4 ? 1e-4 : a;
  const x = Math.sqrt(r), x0 = Math.sqrt(isco(a)); if (x <= x0) return 0;
  const c = Math.acos(a) / 3, x1 = 2 * Math.cos(c - PI / 3), x2 = 2 * Math.cos(c + PI / 3), x3 = -2 * Math.cos(c);
  const t = (p, q, s) => 3 * (p - a) ** 2 / (p * (p - q) * (p - s)) * Math.log((x - p) / (x0 - p));
  const f = 1 / (x * x * (x ** 3 - 3 * x + 2 * a)) * (x - x0 - 1.5 * a * Math.log(x / x0) - t(x1, x2, x3) - t(x2, x1, x3) - t(x3, x1, x2));
  return Math.max(f / (x * x), 0);
}

/* ------------------------------------------------------------------ */
/* 2. WebGL2 の小道具                                                   */
/* ------------------------------------------------------------------ */
const VS = `#version 300 es
void main(){ vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2)); gl_Position=vec4(p*2.-1.,0.,1.); }`;

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp usampler2D;
#define PI 3.14159265358979
#define BC 5.19615242270663
`;

const G_PCG = `
uvec2 pcg(uvec2 v){ v=v*1664525u+1013904223u; v.x+=v.y*1664525u; v.y+=v.x*1664525u; v^=v>>16u; v.x+=v.y*1664525u; v.y+=v.x*1664525u; v^=v>>16u; return v; }
`;
const G_HASH = G_PCG + `
float ign(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
`;

// 黒体の色（温度 T は千K）。6500K を白とする
const G_BB = `
vec3 blackbody(float T){ const vec3 c=vec3(23.587,26.160,30.942); const vec3 n=vec3(36.66,54.94,115.8); return n/(exp(min(c/max(T,.05),vec3(80.)))-1.); }
`;
const G_COLOR = G_BB + `
vec3 tone(vec3 c){ c=1.-exp(-c); return pow(c,vec3(1./2.2)); }
vec3 dither(vec3 c,vec2 p,float s){ return c+(ign(p+5.588238*s)-.5)/255.; }
`;

class GL {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) return;
    this.par = gl.getExtension('KHR_parallel_shader_compile');
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.progs = new Map();
  }
  // 同じソースは一度だけ翻訳する。翻訳は裏で進め、終わるまで画面を止めない
  program(vs, fs) {
    const key = vs + fs; if (this.progs.has(key)) return this.progs.get(key);
    const gl = this.gl, p = gl.createProgram(), sh = [];
    for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); gl.attachShader(p, o); sh.push(o); }
    gl.linkProgram(p);
    const P = { p, sh, loc: {}, ok: false }; this.progs.set(key, P); return P;
  }
  async ready(list) {
    const gl = this.gl;
    for (const P of list) {
      if (P.ok) continue;
      if (this.par) while (!gl.isContextLost() && !gl.getProgramParameter(P.p, this.par.COMPLETION_STATUS_KHR)) await new Promise(r => setTimeout(r, 12));
      if (!gl.getProgramParameter(P.p, gl.LINK_STATUS)) throw new Error('shader: ' + (P.sh.map(s => gl.getShaderInfoLog(s)).join('\n') || gl.getProgramInfoLog(P.p)));
      P.ok = true;
    }
  }
  use(P, u) {
    const gl = this.gl; gl.useProgram(P.p); this.cur = P; let unit = 0;
    for (const k in u) {
      let l = P.loc[k]; if (l === undefined) l = P.loc[k] = gl.getUniformLocation(P.p, k); if (l === null) continue;
      const v = u[k];
      if (typeof v === 'number') gl.uniform1f(l, v);
      else if (v.tex) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v.tex); gl.uniform1i(l, unit++); }
      else if (v.int !== undefined) gl.uniform1i(l, v.int);
      else if (v.length === 2) gl.uniform2fv(l, v); else if (v.length === 3) gl.uniform3fv(l, v); else if (v.length === 4) gl.uniform4fv(l, v);
      else if (v.length === 9) gl.uniformMatrix3fv(l, false, v);
    }
  }
  tri() { this.gl.bindVertexArray(this.vao); this.gl.drawArrays(this.gl.TRIANGLES, 0, 3); }
  // fmt: [internal, format, type]
  tex(w, h, fmt, data, o = {}) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl[fmt[0]], w, h, 0, gl[fmt[1]], gl[fmt[2]], data || null);
    const f = o.linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, o.mip ? gl.LINEAR_MIPMAP_LINEAR : f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, o.repeatX ? gl.REPEAT : gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, o.repeatY ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    if (o.mip && this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(o.aniso || 8, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    return { tex: t, w, h, fmt };
  }
  target(...T) {
    const gl = this.gl, f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    T.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t.tex, 0));
    gl.drawBuffers(T.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    return { fb: f, w: T[0].w, h: T[0].h, ok: gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE };
  }
  bind(t, w, h) { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fb : null); gl.viewport(0, 0, t ? t.w : w, t ? t.h : h); }
  drop(...L) { const gl = this.gl; for (const o of L) if (o) { if (o.tex) gl.deleteTexture(o.tex); if (o.fb) gl.deleteFramebuffer(o.fb); } }
}

/* ------------------------------------------------------------------ */
/* 3. 円盤の筋の素材（ゆらぎの場）                                      */
/* ------------------------------------------------------------------ */
// 横 = 円盤の角度（一周でつながる）、縦 = 半径の対数。平均0・分散1の正規ゆらぎと、その2乗を持つ。
// 2乗を持つのは、縮小されてつぶれた分の明るさを正しく戻すため（遠くや裏側でざらつかない）。
const NOISE = { A: [4, 7, .8, .86], B: [9, 17, 1, .9] };
const FS_NOISE = HEAD + G_HASH + `
out vec4 o; uniform vec2 uRes; uniform vec4 uA,uB; // (横の数, 縦の数, 最初の重み, 減り方)
vec4 bs(float f){ float g=1.-f; return vec4(g*g*g, 3.*f*f*f-6.*f*f+4., -3.*f*f*f+3.*f*f+3.*f+1., f*f*f)/6.; }
float lat(ivec2 c,ivec2 per,uint s){ c=c-per*ivec2(floor(vec2(c)/vec2(per))); uvec2 h=pcg(uvec2(c)+s*uvec2(7919u,104729u)); return float(h.x)*4.6566129e-10-1.; }
float bn(vec2 x,ivec2 per,uint s){ ivec2 i=ivec2(floor(x)); vec2 f=x-vec2(i); vec4 a=bs(f.x),b=bs(f.y); float v=0.;
  for(int j=0;j<4;j++){ float r=0.; for(int k=0;k<4;k++) r+=a[k]*lat(i+ivec2(k-1,j-1),per,s); v+=b[j]*r; } return v*3.615; }
float field(vec2 uv,vec2 p0,float gx,float gy,float a0,float gain,int n,uint s){ float v=0.,a=a0,w=0.; vec2 p=p0; for(int i=0;i<n;i++){ ivec2 q=ivec2(floor(p+.5)); v+=a*bn(uv*vec2(q),q,s+uint(i)*17u); w+=a*a; a=i==0?1.:a*gain; p*=vec2(gx,gy);} return v/sqrt(w); }
void main(){ vec2 uv=gl_FragCoord.xy/uRes;
  float A=field(uv,uA.xy,2.,2.,uA.z,uA.w,7,3u);
  float B=field(uv,uB.xy,2.,2.,uB.z,uB.w,6,91u);
  vec4 c=vec4(A/8.+.5, A*A/16., B/8.+.5, B*B/16.);
  o=c+(ign(gl_FragCoord.xy)-.5)/255.; }`;

/* ------------------------------------------------------------------ */
/* 4. 円盤の写り方の地図（画面サイズごとに一度だけ描く）                */
/* ------------------------------------------------------------------ */
// 1画素 = [半径(対数)と角度 | 覆う割合と光の時間 | 画素の広がり×2]。整数の32ビットで持つので、
// 浮動小数の保存先が使えない端末でもそのまま動く。
const G_RAY = `
uniform sampler2D uRay;
const float R_NI=${RAY.NI}.,R_NO=${RAY.NO}.,R_NP=${RAY.NP}.,R_PSI=${RAY.PSI.toFixed(8)},R_D0=${RAY.D0},R_BM=${RAY.BMAX}.;
// 衝突径数 b の光が角度 psi まで来たときの (1/r, 時間, 内向きなら+1)
vec3 rayAtD(float d,float psi){ float y; // d = b - 影の半径（引き算の桁落ちを避けるため差で渡す）
  if(d<0.) y=min((1.-log(max(-d,R_D0)/R_D0)/log(BC/R_D0))*(R_NI-1.),R_NI-1.001); else y=R_NI+min(log(max(d,R_D0)/R_D0)/log((R_BM-BC)/R_D0),.99999)*(R_NO-1.);
  float x=clamp(psi/R_PSI,0.,.99999)*(R_NP-1.); ivec2 i=ivec2(floor(vec2(x,max(y,0.)))); vec2 f=vec2(x,max(y,0.))-vec2(i);
  vec2 a=texelFetch(uRay,i,0).xy,c=texelFetch(uRay,i+ivec2(1,0),0).xy,e=texelFetch(uRay,i+ivec2(0,1),0).xy,g=texelFetch(uRay,i+ivec2(1,1),0).xy;
  vec2 m=mix(mix(a,c,f.x),mix(e,g,f.x),f.y); return vec3(m,sign(mix(c.x-a.x,g.x-e.x,f.y))); }
vec3 rayAt(float b,float psi){ return rayAtD(b-BC,psi); }
`;
const G_CAM = `
uniform vec2 uC; uniform float uS,uD,uInv; uniform vec2 uRoll; // uS: 1ラジアンあたりの画素（ステレオ投影）
vec4 toRay(vec2 px){ vec2 d=(px-uC)/uS; d=vec2(d.x*uRoll.x+d.y*uRoll.y,-d.x*uRoll.y+d.y*uRoll.x); float q=max(length(d),1e-7); float th=2.*atan(q*.5); return vec4(d/q,uD*sin(th)*uInv,th); } // (cosα, sinα, b, θ)
`;
const G_PACK = `
uvec4 packHit(float lr,float ph,float cov,float T,vec2 jx,vec2 jy){ return uvec4(packUnorm2x16(vec2(lr,fract(ph/(2.*PI)))),packHalf2x16(vec2(cov,T)),packHalf2x16(jx),packHalf2x16(jy)); }
`;
const FS_DISKMAP = HEAD + G_RAY + G_CAM + G_PACK + `
uniform float uCI,uSI,uL0,uL1; uniform int uOrder; out uvec4 o;
bool hitD(vec2 a,float d,out vec4 h){ float psi=atan(uCI,-a.y*uSI)+PI*float(uOrder); if(psi>R_PSI-.02) return false;
  vec3 q=rayAtD(d,psi); if(q.x<=0.) return false; float lr=(-log(q.x)-uL0)/(uL1-uL0); if(lr<=0.||lr>=1.) return false;
  float c=cos(psi),s=sin(psi); h=vec4(lr,atan(s*a.x,c*uSI-s*a.y*uCI),q.y,q.z); return true; }
bool hit(vec2 px,out vec4 h){ vec4 a=toRay(px); return a.w<1.57&&hitD(a.xy,a.z-BC,h); }
float wrap(float a){ return a-2.*PI*floor(a/(2.*PI)+.5); }
void main(){ vec2 p=gl_FragCoord.xy; vec4 a=toRay(p); float pxM=uS/(uD*uInv); // 1M あたりの画素
  float near=abs(a.z-BC)*pxM, cov=0.,wt=0.,lr=0.,l2=0.,T=0.,sg=0.; vec2 e=vec2(0.); vec4 h; bool ring=near<4.&&uOrder>1;
  if(ring){ // 光の輪の近く: 輪は1画素よりずっと細い。輪を横切る向きに、影の縁からの距離を対数で刻んで積分する
    float thc=asin(BC/(uD*uInv)), rc=2.*tan(thc*.5), tc=uS*rc-length(p-uC), k=uD*uInv*cos(thc)/(1.+rc*rc*.25)/uS; const float K=log(6./2e-5)/79.; wt=1.;
    for(int s=0;s<2;s++)for(int i=0;i<80;i++){ float d=2e-5*exp(K*float(i))*(s==0?1.:-1.), t=tc+d, w=max(1.-abs(t),0.)*abs(d)*K; if(w>0.&&hitD(a.xy,d*k,h)){ cov+=w;lr+=w*h.x;l2+=w*h.x*h.x;T+=w*h.z;sg+=w*h.w;e+=w*vec2(cos(h.y),sin(h.y)); } }
  } else { int N=near<4.?9:(near<14.?5:3);
    for(int j=0;j<N;j++)for(int i=0;i<N;i++){ vec2 q=p-.5+(vec2(float(i),float(j))+.5)/float(N); wt+=1.; if(hit(q,h)){ cov+=1.;lr+=h.x;T+=h.z;sg+=h.w;e+=vec2(cos(h.y),sin(h.y)); } } }
  if(cov<=0.){ o=uvec4(0u); return; }
  lr/=cov;T/=cov; float ph=atan(e.y,e.x); vec2 J[2]; vec4 m,n;
  if(ring){ float sd=sqrt(max(l2/cov-lr*lr,0.)); vec2 g=normalize(p-uC); J[0]=vec2(3.*sd*g.x,-g.y/length(p-uC)); J[1]=vec2(3.*sd*g.y,g.x/length(p-uC)); } else
  for(int k=0;k<2;k++){ vec2 d=k==0?vec2(.5,0.):vec2(0.,.5); bool A=hit(p+d,m),B=hit(p-d,n); vec2 g=vec2(0.);
    if(A&&B) g=vec2(m.x-n.x,wrap(m.y-n.y)); else if(A) g=2.*vec2(m.x-lr,wrap(m.y-ph)); else if(B) g=-2.*vec2(n.x-lr,wrap(n.y-ph)); J[k]=clamp(g,-3.,3.); }
  o=packHit(lr,ph,(cov/wt)*(sg<0.?-1.:1.),T,vec2(J[0].x,J[1].x),vec2(J[0].y,J[1].y)); }`;

/* ------------------------------------------------------------------ */
/* 4b. 自転する穴（Kerr–Schild 座標で、画素ごとに測地線を解く）          */
/* ------------------------------------------------------------------ */
// 計量 g = η + f k k（Kerr–Schild）。回転軸の上でも特異にならない。
// 光は観測者から逆にたどる。時間を逆にしたカー時空は自転を反対にしたものと同じなので uA = -a を使う。
const G_KERR = `
uniform float uA,uRH; uniform float uCI,uSI,uL0,uL1;
void deriv(vec3 x,vec3 p,out vec3 dx,out vec3 dp,out float dt){
  float a=uA,a2=a*a,z2=x.z*x.z,q=dot(x,x)-a2,r2=.5*(q+sqrt(q*q+4.*a2*z2)),r=sqrt(r2),dn=1./(r2+a2),iS=1./(r2+a2*z2/r2),f=2.*r*iS;
  vec3 k=vec3((r*x.x+a*x.y)*dn,(r*x.y-a*x.x)*dn,x.z/r); float S=1.+dot(k,p);
  vec3 gr=vec3(x.xy*r,x.z*(r2+a2)/r)*iS; vec3 gS=(2.*r-2.*a2*z2/(r2*r))*gr; gS.z+=2.*a2*x.z/r2; vec3 gf=2.*iS*(gr-r*iS*gS);
  float xp=dot(x.xy,p.xy),N=r*xp+a*(x.y*p.x-x.x*p.y); vec3 gk=(xp*dn-2.*r*N*dn*dn-x.z*p.z/r2)*gr+vec3((r*p.x-a*p.y)*dn,(r*p.y+a*p.x)*dn,p.z/r);
  dx=p-f*S*k; dp=.5*S*(S*gf+2.*f*gk); dt=1.+f*S; }
float radius(vec3 x){ float q=dot(x,x)-uA*uA; return sqrt(.5*(q+sqrt(q*q+4.*uA*uA*x.z*x.z))); }
// 画素 px の光をたどる。円盤の面を横切るたびに (半径の対数, 角度, 時間, 有効) を記録。戻り値: 吸い込まれたら true
bool trace(vec2 px,out vec4 h0,out vec4 h1,out vec4 h2,out vec4 h3){ h0=vec4(0.);h1=h0;h2=h0;h3=h0; vec4 c=toRay(px); vec3 o=vec3(uSI,0.,uCI),n=c.x*vec3(0.,1.,0.)+c.y*vec3(-uCI,0.,uSI); vec3 x=uD*o; float pt=c.z/uD,pr;
  { float a=uA,a2=a*a,r=radius(x),r2=r*r,dn=1./(r2+a2),f=2.*r/(r2+a2*x.z*x.z/r2); vec3 k=vec3((r*x.x+a*x.y)*dn,(r*x.y-a*x.x)*dn,x.z/r); float A=1.+pt*dot(k,n),B=dot(k,o),m=1.-f*B*B; pr=(-f*A*B+sqrt(max(f*f*A*A*B*B-m*(pt*pt-1.-f*A*A),0.)))/m; }
  vec3 p=pt*n-pr*o; float t=0.; int nc=0; vec3 d1,f1,d2,f2,d3,f3,d4,f4; float t1,t2,t3,t4; deriv(x,p,d1,f1,t1);
  for(int i=0;i<900;i++){ float r=radius(x); // 縁のすぐ近くの光は穴を長く回るので、歩数を多めに許す
    if(r<uRH) return true; if(r>uD*1.03&&dot(x,d1)>0.) return false;
    float h=min(.12*r,3.)/max(length(d1),.3);
    deriv(x+.5*h*d1,p+.5*h*f1,d2,f2,t2); deriv(x+.5*h*d2,p+.5*h*f2,d3,f3,t3); deriv(x+h*d3,p+h*f3,d4,f4,t4);
    vec3 y=x+h/6.*(d1+2.*d2+2.*d3+d4),w=p+h/6.*(f1+2.*f2+2.*f3+f4); float tn=t+h/6.*(t1+2.*t2+2.*t3+t4); deriv(y,w,d2,f2,t2);
    if(x.z*y.z<0.&&nc<4){ // 面を横切った。3次の補間で正確な位置を求める
      float s=x.z/(x.z-y.z); for(int k=0;k<3;k++){ float s2=s*s,s3=s2*s; float v=(2.*s3-3.*s2+1.)*x.z+(s3-2.*s2+s)*h*d1.z+(3.*s2-2.*s3)*y.z+(s3-s2)*h*d2.z, g=(6.*s2-6.*s)*(x.z-y.z)+(3.*s2-4.*s+1.)*h*d1.z+(3.*s2-2.*s)*h*d2.z; s=clamp(s-v/(abs(g)>1e-6?g:1e-6),0.,1.); }
      float s2=s*s,s3=s2*s; vec2 e=(2.*s3-3.*s2+1.)*x.xy+(s3-2.*s2+s)*h*d1.xy+(3.*s2-2.*s3)*y.xy+(s3-s2)*h*d2.xy; float rr=sqrt(max(dot(e,e)-uA*uA,1e-4)), lr=(log(rr)-uL0)/(uL1-uL0);
      vec4 hh=lr>0.&&lr<1.?vec4(lr,atan(e.y,e.x),mix(t,tn,s),1.):vec4(0.); if(nc==0)h0=hh; else if(nc==1)h1=hh; else if(nc==2)h2=hh; else h3=hh; nc++; }
    x=y;p=w;t=tn;d1=d2;f1=f2;t1=t2; }
  return true; }
`;
// 1回目: 1画素に1本
const FS_KERR1 = HEAD + G_CAM + G_KERR + `
layout(location=0) out uvec4 o0; layout(location=1) out uvec4 o1;
uvec2 pk(vec4 h,bool c){ return h.w>.5?uvec2(packUnorm2x16(vec2(h.x,fract(h.y/(2.*PI)))),packHalf2x16(vec2(c?2.:1.,h.z))):uvec2(0u,packHalf2x16(vec2(c?-2.:-1.,0.))); }
void main(){ vec4 a,b,d,e; bool c=trace(gl_FragCoord.xy,a,b,d,e); o0=uvec4(pk(a,c),pk(b,c)); o1=uvec4(pk(d,c),pk(e,c)); }`;
// 2回目: 縁と光の輪だけを細かくたどり直す
const FS_KERR2 = HEAD + G_CAM + G_PACK + G_KERR + `
uniform usampler2D uK0,uK1; uniform int uOrder; uniform vec2 uCtr; out uvec4 o;
vec4 rd(ivec2 q){ q=clamp(q,ivec2(0),textureSize(uK0,0)-1); uvec4 v=uOrder<2?texelFetch(uK0,q,0):texelFetch(uK1,q,0); uvec2 e=(uOrder&1)==0?v.xy:v.zw; vec2 a=unpackUnorm2x16(e.x),b=unpackHalf2x16(e.y); return vec4(a.x,a.y*2.*PI,b.y,b.x); }
float wrap(float a){ return a-2.*PI*floor(a/(2.*PI)+.5); }
void main(){ ivec2 q=ivec2(gl_FragCoord.xy); vec2 p=gl_FragCoord.xy; vec4 c=rd(q); bool ok=c.w>0.,cap=abs(c.w)>1.5; bool edge=false,ring=false; int R=uOrder<2?1:3;
  for(int j=-R;j<=R;j++)for(int i=-R;i<=R;i++){ vec4 n=rd(q+ivec2(i,j)); if((n.w>0.)!=ok&&abs(i)<2&&abs(j)<2) edge=true; if((abs(n.w)>1.5)!=cap) ring=true; if(ok&&n.w>0.&&abs(i)<2&&abs(j)<2&&(abs(n.x-c.x)>.10||abs(wrap(n.y-c.y))>.35)) edge=true; }
  vec2 J[2]; vec4 l=rd(q-ivec2(1,0)),r=rd(q+ivec2(1,0)),d=rd(q-ivec2(0,1)),u=rd(q+ivec2(0,1));
  J[0]=l.w>0.&&r.w>0.?.5*vec2(r.x-l.x,wrap(r.y-l.y)):r.w>0.&&ok?vec2(r.x-c.x,wrap(r.y-c.y)):l.w>0.&&ok?vec2(c.x-l.x,wrap(c.y-l.y)):vec2(0.);
  J[1]=d.w>0.&&u.w>0.?.5*vec2(u.x-d.x,wrap(u.y-d.y)):u.w>0.&&ok?vec2(u.x-c.x,wrap(u.y-c.y)):d.w>0.&&ok?vec2(c.x-d.x,wrap(c.y-d.y)):vec2(0.);
  uvec4 plain=ok?packHit(c.x,c.y,1.,c.z,vec2(J[0].x,J[1].x),vec2(J[0].y,J[1].y)):uvec4(0u); if(!edge&&!(ring&&uOrder>1)){ o=plain; return; }
  float cov=0.,lr=0.,l2=0.,T=0.; vec2 e=vec2(0.); vec4 h,h0,h1,h2,h3;
  // 段階: 0 影の縁がこの画素の近くにあるか  1 縁を二分法で探す  2 縁からの距離を対数で刻んで積分  3 ふつうの5×5
  vec2 n=normalize(p-uCtr); float A=-2.,B=2.,tc=0.; bool line=false; int st=uOrder>1&&ring?0:3,k=0; const float K=log(3./2e-3)/21.;
  for(int it=0;it<64;it++){ vec2 q; float w=0.,m=0.;
    if(st==0) q=p+n*(k==0?A:B); else if(st==1){ m=.5*(A+B); q=p+n*m; }
    else if(st==2){ int i=k%22; float g=2e-3*exp(K*float(i))*(k<22?1.:-1.),t=tc+g; w=max(1.-abs(t),0.)*abs(g)*K; q=p+n*t; }
    else { w=.04; q=p-.5+(vec2(float(k%5),float(k/5))+.5)/5.; }
    k++; if(st==2&&w<=0.){ if(k>=44) break; continue; }
    bool c=trace(q,h0,h1,h2,h3); h=uOrder==0?h0:uOrder==1?h1:uOrder==2?h2:h3;
    if(st==0){ if(c!=(k==1)){ st=3;k=0; } else if(k==2){ st=1;k=0; } if(st==3&&!edge){ o=plain; return; } continue; }
    if(st==1){ if(c) A=m; else B=m; if(k==12){ tc=.5*(A+B); line=abs(tc)<1.25; st=line?2:3; k=0; if(!line&&!edge){ o=plain; return; } } continue; } // 縁から離れていて隣となめらかにつながる画素は、1回目の値で足りる
    if(h.w>.5){ cov+=w;lr+=w*h.x;l2+=w*h.x*h.x;T+=w*h.z;e+=w*vec2(cos(h.y),sin(h.y)); }
    if(k>=(st==2?44:25)) break; }
  if(cov<=1e-5){ o=uvec4(0u); return; } lr/=cov;T/=cov; float sd=sqrt(max(l2/cov-lr*lr,0.));
  if(line){ J[0]=vec2(3.*sd*n.x,-n.y/length(p-uCtr)); J[1]=vec2(3.*sd*n.y,n.x/length(p-uCtr)); } // 画素の中で模様が変わる分だけぼかす
  else { J[0].x+=(J[0].x<0.?-2.5:2.5)*sd; J[1].x+=(J[1].x<0.?-2.5:2.5)*sd; }
  o=packHit(lr,atan(e.y,e.x),min(cov,1.),T,clamp(vec2(J[0].x,J[1].x),-3.,3.),clamp(vec2(J[0].y,J[1].y),-3.,3.)); }`;

const G_HIT = `
struct Hit{ float lr,ph,cov,sg,T; vec2 dl,dp; };  // dl,dp: (x方向, y方向) の広がり
Hit readHit(usampler2D m){ uvec4 v=texelFetch(m,ivec2(gl_FragCoord.xy),0); Hit h; vec2 a=unpackUnorm2x16(v.x),b=unpackHalf2x16(v.y); h.lr=a.x;h.ph=a.y*2.*PI;h.cov=abs(b.x);h.sg=b.x<0.?-1.:1.;h.T=b.y;h.dl=unpackHalf2x16(v.z);h.dp=unpackHalf2x16(v.w); return h; }
`;

/* ------------------------------------------------------------------ */
/* 5. 円盤を描く                                                       */
/* ------------------------------------------------------------------ */
// 筋は、二つの場を交互に入れ替えながら回す。重みは sin と cos なので二乗の和が常に1になり、
// 明滅もつなぎ目も出ない。時刻は入れ替えのたびに小さい値へ戻るので、何時間でも乱れない。
const G_DISK = G_HIT + `
uniform sampler2D uNoise,uProf; uniform float uL0,uL1,uSpin,uLzK; uniform vec4 uTau; uniform vec4 uOff1,uOff2; // uTau: τ1,τ2,w1,w2
uniform vec4 uDisk;  // 最高温度(千K), ゆらぎの強さ, 不透明さ, 露出
uniform vec4 uLook;  // ドップラーの強さ, 明るさの圧縮, 細かい筋の割合, ゆらぎの温度への効き
uniform float uT0,uRef,uHue,uWind; // uWind: 筋を渦に巻いておく量
uniform float uDim;  // uRef: 最高温度での明るさ（これを1とする）, uHue: 温度差を色にどれだけ強く出すか（1で計算どおり）
vec2 pick(vec4 t,bool b){ vec2 c=b?t.zw:t.xy; float n=(c.x-.5)*8.; return vec2(n,max(c.y*16.-n*n,0.)); }
vec2 swirl(Hit h,float Om,float dOm,float tau,vec4 off){ // dOm = dΩ/d(ln r)
  float a=h.ph-Om*tau+uWind*h.lr, L=uL1-uL0; vec2 da=h.dp+(uWind-dOm*tau*L)*h.dl;
  vec2 k1=vec2(1./(2.*PI),1.), k2=vec2(3./(2.*PI),3.);
  vec2 A=pick(textureGrad(uNoise,vec2(a,h.lr)*k1+off.xy,vec2(da.x,h.dl.x)*k1,vec2(da.y,h.dl.y)*k1),false);
  vec2 B=pick(textureGrad(uNoise,vec2(a,h.lr)*k2+off.zw,vec2(da.x,h.dl.x)*k2,vec2(da.y,h.dl.y)*k2),true);
  float f=uLook.z,c=sqrt(1.-f*f); return vec2(c*A.x+f*B.x,c*c*A.y+f*f*B.y); }
// 戻り値: 色（露出前の光）と不透明さ
vec4 diskColor(Hit h,float Lz){ float r=exp(mix(uL0,uL1,h.lr)); vec4 pr=textureLod(uProf,vec2(h.lr,.5),0.);
  float s15=r*sqrt(r), Om=1./(s15+uSpin), dOm=-1.5*s15*Om*Om; float ret=h.T-uT0;
  vec2 n=uTau.z*swirl(h,Om,dOm,uTau.x-ret,uOff1)*vec2(1.,uTau.z)+uTau.w*swirl(h,Om,dOm,uTau.y-ret,uOff2)*vec2(1.,uTau.w);
  float s=exp(uDisk.y*n.x+.5*uDisk.y*uDisk.y*(n.y-1.)); // 平均1の対数正規
  float ut=pr.z; float g=1./(ut*(1.-Om*Lz)); g=pow(max(g,.02),uLook.x);
  float T=uDisk.x*pr.x*pow(s,uLook.w); float al=1.-exp(-uDisk.z*pr.y*s); float dim=pow(r/exp(uL0),-uDim);
  T*=g; float m=max(blackbody(T).r,1e-24); vec3 c=blackbody(uDisk.x*pow(T/uDisk.x,uHue)); c*=pow(m/uRef,uLook.y)/max(c.r,1e-24); // 明るさの幅だけを圧縮し、色は変えない
  return vec4(c*al*dim,al); }
`;
const FS_DISK = HEAD + G_HASH + G_COLOR + G_CAM + G_DISK + `
uniform usampler2D uM0,uM1,uM2,uM3; uniform int uMaps; uniform sampler2D uGlow; uniform vec2 uRes; uniform float uFrame,uGlowK,uLate; out vec4 o; // uLate: 後から届く細い輪の現れ具合
// 画素の一部だけを覆うとき、露出で飽和した後の明るさが割合どおりになるようにする（縁のぎざつき防止）
float soft(float c,vec3 q){ if(c>.999) return 1.; float L=max(max(q.r,max(q.g,q.b))*uDisk.w,1e-4); return -log(1.-c*(1.-exp(-L)))/L; }
void add(usampler2D m,float Lz,float k,inout vec3 col,inout float tr){ Hit h=readHit(m); h.cov*=k; if(h.cov<=0.||tr<.004) return; vec4 d=diskColor(h,Lz); col+=tr*soft(h.cov,d.rgb)*d.rgb; tr*=1.-h.cov*d.a; }
void main(){ vec4 a=toRay(gl_FragCoord.xy); float Lz=-a.z*a.x*uLzK; vec3 col=vec3(0.); float tr=1.;
  add(uM0,Lz,1.,col,tr); add(uM1,Lz,1.,col,tr); if(uMaps>2) add(uM2,Lz,uLate,col,tr); if(uMaps>3) add(uM3,Lz,uLate,col,tr);
  col=col*uDisk.w+texture(uGlow,gl_FragCoord.xy/uRes).rgb*uGlowK;
  o=vec4(dither(tone(col),gl_FragCoord.xy,uFrame),tr); }`;
// にじみ用: 動きをならした明るさを小さく描く
const FS_DISKAVG = HEAD + G_HASH + G_COLOR + G_CAM + G_DISK + `
uniform usampler2D uM0,uM1; uniform vec2 uStep; out vec4 o;
Hit at(usampler2D m,ivec2 q){ uvec4 v=texelFetch(m,q,0); Hit h; vec2 a=unpackUnorm2x16(v.x),b=unpackHalf2x16(v.y); h.lr=a.x;h.ph=a.y*2.*PI;h.cov=abs(b.x);h.sg=1.;h.T=b.y;h.dl=vec2(9.);h.dp=vec2(9.); return h; }
void main(){ vec3 s=vec3(0.); for(int j=0;j<4;j++)for(int i=0;i<4;i++){ vec2 p=(gl_FragCoord.xy-.5+(vec2(float(i),float(j))+.5)/4.)*uStep; ivec2 q=ivec2(p); vec4 a=toRay(p); float Lz=-a.z*a.x*uLzK; float tr=1.;
    Hit h=at(uM0,q); if(h.cov>0.){ vec4 d=diskColor(h,Lz); s+=h.cov*d.rgb; tr*=1.-h.cov*d.a; } h=at(uM1,q); if(h.cov>0.){ vec4 d=diskColor(h,Lz); s+=tr*h.cov*d.rgb; } }
  o=vec4(sqrt(clamp(s/16.*uDisk.w/24.,0.,1.)),1.); }`;

/* ------------------------------------------------------------------ */
/* 6. 星（点として描く。重力で曲がった位置と明るさを頂点ごとに計算）    */
/* ------------------------------------------------------------------ */
const G_SKYPOS = `
uniform sampler2D uInvT; uniform float uPM,uIN; // Ψ→θ の表
float thetaOf(float P){ float x=clamp(P/uPM,0.,.99999)*(uIN-1.); int i=int(x); return mix(texelFetch(uInvT,ivec2(i,0),0).r,texelFetch(uInvT,ivec2(i+1,0),0).r,x-float(i)); }
`;
const VS_STAR = `#version 300 es
precision highp float; precision highp sampler2D;
#define PI 3.14159265358979
layout(location=0) in vec4 aDir;  // 空の向き, 等級の代わりの明るさ
layout(location=1) in vec4 aCol;
uniform mat3 uRot; uniform vec2 uRes,uC,uRoll; uniform float uS,uImg,uMag,uPx,uThC,uMaxM,uUp; out vec4 vC; out float vR; // uUp=1: 穴に背を向けて見上げる
` + G_SKYPOS + `
void main(){ vec3 d=uRot*aDir.xyz; float psi=acos(clamp(d.z,-1.,1.)); vec2 n=length(d.xy)>1e-6?normalize(d.xy):vec2(1.,0.);
  float P=uImg<.5?psi:(uImg<1.5?2.*PI-psi:2.*PI+psi); if(uImg>.5&&uImg<1.5) n=-n;
  float th=thetaOf(P), e=.004; float dth=abs(thetaOf(P+e)-thetaOf(P-e))/(2.*e); float mu=dth*sin(th)/max(sin(psi),2e-3); mu=min(mu,uMaxM);
  vec2 q=2.*tan(min(th,3.0)*.5)*n; q=vec2(q.x*uRoll.x-q.y*uRoll.y,q.x*uRoll.y+q.y*uRoll.x); vec2 px=uC+uS*q;
  float f=aDir.w*mu*uMag; float R=uPx*(1.15+1.5*clamp(log2(1.+f*.35),0.,3.2)); if(f<.012||th>2.4){ gl_Position=vec4(2.,2.,0.,1.); gl_PointSize=1.; return; }
  gl_Position=vec4(px/uRes*2.-1.,0.,1.); gl_PointSize=2.*R+2.; vR=R; vC=vec4(aCol.rgb,f); }`;
const FS_STAR = HEAD + `
in vec4 vC; in float vR; out vec4 o; uniform float uPx;
void main(){ float r=length(gl_PointCoord-.5)*(2.*vR+2.)/uPx; float core=exp(-r*r*1.9); float halo=.045/(1.+r*r*1.1)*smoothstep((vR+1.)/uPx,.35*vR/uPx,r);
  vec3 c=vC.rgb*vC.a*(core+halo); c=1.-exp(-c*1.6); o=vec4(pow(c,vec3(1./2.0)),0.); }`;

/* ------------------------------------------------------------------ */
/* 7. 場面の共通部分                                                   */
/* ------------------------------------------------------------------ */
// 乱数（種を固定。何度開いても同じ空になる）
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function bbRGB(T) { const c = [23.587, 26.160, 30.942], n = [36.66, 54.94, 115.8]; return c.map((x, i) => n[i] / (Math.exp(x / T) - 1)); }
function mul3(a, b) { const o = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]); return o; }
const rotX = a => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
const rotY = a => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
const rotZ = a => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
const colMajor = m => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

class Shared {
  constructor(g) { this.g = g; this.cache = {}; }
  // 筋の素材。N = { A, B } で筋の細かさと長さを変えられる
  noise(N = NOISE) {
    const key = 'noise' + JSON.stringify(N); if (this.cache[key]) return this.cache[key];
    const g = this.g, gl = g.gl, W = 2048, H = 1024, t = g.tex(W, H, ['RGBA8', 'RGBA', 'UNSIGNED_BYTE'], null, { linear: true, mip: true, repeatX: true, repeatY: true, aniso: 8 });
    const f = g.target(t); g.bind(f); g.use(this.pNoise, { uRes: [W, H], uA: N.A, uB: N.B }); g.tri(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.generateMipmap(gl.TEXTURE_2D); gl.deleteFramebuffer(f.fb);
    return this.cache[key] = t;
  }
  get pNoise() { return this.g.program(VS, FS_NOISE); }
  ray(D) { const k = 'ray' + D; if (!this.cache[k]) { const t = rayTable(D); this.cache[k] = this.g.tex(t.width, t.height, ['RG32F', 'RG', 'FLOAT'], t.data); } return this.cache[k]; }
  sky(D) { const k = 'sky' + D; if (!this.cache[k]) { const t = skyTable(D); this.cache[k] = { t, inv: this.g.tex(t.N, 1, ['R32F', 'RED', 'FLOAT'], t.inv), fwd: this.g.tex(t.M, 1, ['R32F', 'RED', 'FLOAT'], t.fwd) }; } return this.cache[k]; }
}

const VARIANTS = {};
const LIST = [];
function variant(id, name, make) { VARIANTS[id] = make; LIST.push({ id, name }); }

window.GromaBlackHoles = { list: LIST, _: { PI, BC, RAY, rayTable, skyTable, sweep, criticalAngle, isco, pageThorne, VS, HEAD, G_PCG, G_BB, G_HASH, G_COLOR, G_RAY, G_CAM, G_PACK, G_HIT, G_DISK, FS_DISKMAP, FS_KERR1, FS_KERR2, FS_DISK, FS_DISKAVG, G_SKYPOS, VS_STAR, FS_STAR, GL, Shared, rng, bbRGB, mul3, rotX, rotY, rotZ, colMajor, VARIANTS, variant, NOISE } };
})();
