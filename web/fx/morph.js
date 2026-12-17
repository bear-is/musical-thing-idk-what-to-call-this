/* Morphing for ring.js: any space/shape turns into any other with a chosen transition style, plus new
   morph targets (torus, knot, galaxy, ...) and continuous morph modes (twist, disperse, spectrum).
   New spaces: torus, torus knot, galaxy, helix (DNA), supershape (Gielis, music-driven), spectrum ring.

   How a transition works: every particle (gl_VertexID) has a position in the old space A and the new space B.
   While a morph runs, the particle shader is run twice per frame. Pass 1 renders A with transform feedback
   (rasterizer off) into a buffer: position + colour per particle. Pass 2 is the normal draw of B; it reads
   A back as a vertex attribute and blends A -> B with the style. Both stay live (they keep moving with the
   music). If a new morph interrupts a running one, the current blended positions are frozen into the buffer
   and become the new A, so nothing ever pops.

   Look keys (all optional; see MORPH_LOOK_OPTIONS):
     transition      how a space change plays: "explode" (default; dissolves into noise and reforms, gentle in quiet
                     parts and wild in loud ones), "sweep" (drawn in from the bottom up both sides),
                     "wipe" (top down), "vortex" (spiral),
                     "collapse" (to a point, then bloom), "shatter" (8x8 shards fly out, land as the new shape),
                     "through sphere" (via the plain sphere), "fade" (the old exponential cross-fade)
     transitionBars  length in bars of the song's tempo (beat tracker): 1, 2 or 4
     morphMode       a continuous morph on top of any space: "none", "twist" (bass twists it around
                     the vertical axis), "disperse" (kicks and hi-hats throw sparks off the surface), "spectrum" (the outline
                     bulges with the spectrum, bass at the bottom)
   API: ring.morphTo(lookName | space | lookObject, { style, bars }) for the director (drops). Passing the
   current space re-forms it with the style (e.g. explode and reform on a drop). */

// shader codes; rejected after scoring (see exp/morph/SCORECARD.md): lissajous, heart, cube
const TGT = { torus: 1, "torus knot": 2, galaxy: 3, helix: 4, supershape: 8, "spectrum ring": 9 };
export const MORPH_SPACES = Object.keys(TGT);
// shader codes; rejected after scoring: lerp (0), ripple (2). fade = -1: the old cross-fade, no morph pass
const STYLE = { fade: -1, wipe: 1, sweep: 3, explode: 4, vortex: 5, collapse: 6, shatter: 7, "through sphere": 8 };
export const MORPH_STYLES = Object.keys(STYLE);
const MODE = { none: 0, twist: 1, disperse: 2, spectrum: 3 };   // rejected: ripple (4)
export const MORPH_MODES = Object.keys(MODE);
export const MORPH_LOOK_OPTIONS = { transition: MORPH_STYLES, transitionBars: [1, 2, 4], morphMode: MORPH_MODES };
export const MORPH_DEFAULTS = { transition: "explode", transitionBars: 2, morphMode: "none" };
// overall brightness per target (particles spread over different areas)
const TGT_GAIN = { torus: 1, "torus knot": 0.75, galaxy: 0.8, helix: 0.75, supershape: 0.75, "spectrum ring": 0.7 };

const TGT_SOAP = { torus: 0.75, "torus knot": 0.95, galaxy: 0.5, helix: 0.6, supershape: 0.8, "spectrum ring": 0.8 };

export const MORPH_GLSL = `
layout(location = 0) in vec4 aMA;          // the particle in space A (xyz) and its colour (w), from pass 1
layout(location = 1) in vec3 aMN;          // ... and its surface normal (for the soap film)
layout(location = 2) in vec2 aMX;          // ... brightness and size factors (polytopes)
out vec3 vMP; out float vMC; out vec3 vMN; out vec2 vMX;               // captured by transform feedback in pass 1
uniform int uTgt; uniform float uTgtMix; uniform mat3 uTgtRot; uniform vec4 uSS;
uniform int uMOn, uMS; uniform float uMT, uMLoud, uMBass;
uniform int uMMode; uniform float uMAmt;
uniform float uSpec[32];
vec3 mNrm = vec3(0.0);                     // mTarget leaves the surface normal here (0 = radial)
float mHash(float n){ return fract(sin(n)*43758.5453123); }
float mSm(float x){ x = clamp(x, 0.0, 1.0); return x*x*x*(x*(x*6.0 - 15.0) + 10.0); }
vec3 mRotY(vec3 p, float a){ float c = cos(a), s = sin(a); return vec3(c*p.x + s*p.z, p.y, -s*p.x + c*p.z); }
// the spectrum laid around a circle: bass at the bottom, highs at the top, mirrored left/right
float mSpec(float a){ float x = clamp(abs(a)/3.14159265, 0.0, 1.0)*31.0; int i = int(floor(x)); return mix(uSpec[i], uSpec[min(i + 1, 31)], fract(x)); }
float mSf(float a, float m, vec3 n){ return pow(pow(abs(cos(m*a*0.25)), n.y) + pow(abs(sin(m*a*0.25)), n.z), -1.0/n.x); }
float mSfm(float a, float m, vec3 n){ float m0 = floor(m); return mix(mSf(a, m0, n), mSf(a, m0 + 1.0, n), smoothstep(0.0, 1.0, fract(m))); }
vec3 mKnot(float s){ float c3 = cos(3.0*s); return vec3((2.0 + c3)*cos(2.0*s), (2.0 + c3)*sin(2.0*s), sin(3.0*s)) * 0.33; }
vec3 mTube(vec3 c, vec3 tg, float ph, float rad){ vec3 b = normalize(cross(tg, c)), n = cross(b, tg); mNrm = n*cos(ph) + b*sin(ph); return c + mNrm*rad; }
float mWrap(float a){ return mod(a + 3.14159265, 6.2831853) - 3.14159265; }
float mHelR(float y){ return 0.27 + 0.34*mSpec(clamp(y/2.4 + 0.5, 0.0, 1.0)*3.14159265); }
// Morph targets. Correspondence: the particle grid is read in polar form (angle th, area-uniform radius v),
// the same angle the sphere puts each particle at, so the sphere's rim becomes the torus ring, the knot, etc.
// Radial targets (supershape) keep the particle's own sphere direction: a pure inflate.
vec3 mTarget(int code, int id, vec3 dir, vec3 D3){
  float Nn = float(uN);
  float gx = float(id % uN)/(Nn - 1.0)*2.0 - 1.0, gy = float(id / uN)/(Nn - 1.0)*2.0 - 1.0;
  // concentric (Shirley-Chiu) square -> disc map: area-preserving, so every angle gets the same spread of v
  float cr, th;
  if(abs(gx) > abs(gy)){ cr = gx; th = 0.7853982*gy/gx; } else { cr = gy; th = 1.5707963 - 0.7853982*gx/(abs(gy) > 1e-6 ? gy : 1e-6); }
  if(cr < 0.0){ cr = -cr; th += 3.14159265; }
  th = mod(th + 3.14159265, 6.2831853) - 3.14159265;
  float v = cr*cr, rnd = mHash(float(id)*0.7131 + 1.7), T = uTime;
  vec3 n = D3/uRadius, Q;
  vec3 l = transpose(uTgtRot)*dir;           // direction in the target's own frame (radial targets)
  if(code == 1){                             // torus: rolls like a smoke ring, swells with the spectrum (bass at the bottom)
    float u = th + T*0.06, ph = v*6.2831853 + 3.14159265 + T*0.22, tr = 0.25 + n.x*0.12 + 0.2*mSpec(mWrap(u + 1.5707963));
    mNrm = uTgtRot*vec3(cos(ph)*cos(u), cos(ph)*sin(u), sin(ph));
    Q = uTgtRot*vec3(0.74*cos(u), 0.74*sin(u), 0.0) + mNrm*tr;
  } else if(code == 2){                      // (2,3) torus knot as a glowing tube; the spectrum runs along it as bulges
    float s = th + T*0.09;
    vec3 c = mKnot(s), c2 = mKnot(s + 0.01);
    Q = uTgtRot*mTube(c, normalize(c2 - c), v*6.2831853 + T*0.2, (0.075 + 0.15*mSpec(mWrap(s*3.0)))*(1.0 + n.x*0.6));
    mNrm = uTgtRot*mNrm;
  } else if(code == 3){                      // galaxy: two log-spiral arms around a round core; the spectrum puffs the disc up (bass = core)
    float rr = pow(v, 0.65)*1.1 + 0.02, seg = 3.14159265, k = floor(th/seg + 0.5), ad = th - k*seg;
    float core = exp(-rr*rr*8.0);
    float a = k*seg + ad*mix(0.3 + 0.5*rnd*rnd, 1.0, smoothstep(0.0, 0.9, core)) + 2.2*log(rr + 0.1) - T*0.22;
    float h = 0.07*(1.0 - rr*0.6) + 0.25*core*core + 0.5*mSpec(clamp(rr/1.12, 0.0, 1.0)*3.14159265);
    Q = vec3(rr*cos(a), rr*sin(a), (rnd - 0.5)*h) + n*vec3(0.18, 0.18, 0.08);
    Q = uTgtRot*Q;
  } else if(code == 4){                      // DNA double helix; its width follows the spectrum (bass at the bottom)
    float y = gy*1.2, ax = abs(gx);
    if(ax > 0.4){
      float w = y*3.4 + T*0.25 + (gx > 0.0 ? 0.0 : 3.14159265), ps = (ax - 0.4)/0.6*6.2831853, hr = mHelR(y);
      mNrm = uTgtRot*vec3(cos(ps)*cos(w), sin(ps), cos(ps)*sin(w));
      Q = vec3(hr*cos(w), y, hr*sin(w)) + vec3(cos(ps)*cos(w), sin(ps), cos(ps)*sin(w))*(0.04 + 0.02*uBeatV);
    } else {
      float sp = 0.104, yr = (floor(y/sp) + 0.5)*sp, w = yr*3.4 + T*0.25, hr = mHelR(yr);
      Q = mix(vec3(hr*cos(w), yr, hr*sin(w)), vec3(-hr*cos(w), yr, -hr*sin(w)), gx/0.8 + 0.5) + vec3(0.0, (fract(y/sp) - 0.5)*0.025, 0.0);
    }
    Q = uTgtRot*(Q + n*0.04)*0.9;
  } else if(code == 8){                      // Gielis supershape; uSS = (symmetry m, n1, n2, n3) from the music
    float lon = atan(l.y, l.x), lat = asin(clamp(l.z, -1.0, 1.0));
    float r1 = mSfm(lon, uSS.x, uSS.yzw), r2 = mSfm(lat, uSS.x, uSS.yzw);
    Q = vec3(r1*cos(lon)*r2*cos(lat), r1*sin(lon)*r2*cos(lat), r2*sin(lat));
    Q = uTgtRot*(Q*min(1.0, 1.5/max(length(Q), 1e-3))*(1.0 + 0.35*uBeatV));   // the beat pushes it out while it grows spikes
  } else {                                   // spectrum ring: a radial analyser, bars grow out of a circle
    // 72 spokes: particles gather onto bars (a little spread so they glow), each bar's length = its band
    float sp = 6.2831853/72.0, tc = (floor(th/sp) + 0.5)*sp, ta = tc + (th - tc)*0.35;
    float ab = mod(tc + 1.5707963 + 3.14159265, 6.2831853) - 3.14159265, s = mSpec(ab);
    float rr = 0.58 + (rnd < 0.3 ? -0.3 : 0.75)*(0.02 + s)*v;      // long bars out, short ones in
    Q = uTgtRot*vec3(rr*cos(ta), rr*sin(ta), (rnd - 0.5)*0.03);
  }
  return Q*uRadius;
}
// Continuous morph modes, on top of any space
vec3 mMode(vec3 P, int id){
  if(uMMode == 1){ P = mRotY(P, uMAmt*P.y/uRadius); }                                 // twist (Form)
  else if(uMMode == 2){                                                                // disperse (Form)
    vec3 h = vec3(mHash(float(id)*1.13), mHash(float(id)*2.71 + 5.0), mHash(float(id)*0.37 + 9.0)) - 0.5;
    float k = mHash(float(id)*0.913 + 3.1);          // most particles stay on the surface, a few fly far: sparks
    P += (normalize(P + 1e-3)*0.7 + h*0.7)*uRadius*uMAmt*pow(k, 6.0);
  } else if(uMMode == 3){ P *= 0.92 + 0.4*uMAmt*mSpec(atan(P.x, -P.y)); }               // spectrum around the outline
  return P;
}
// soft limit so a burst bends back instead of leaving the frame
vec3 mKeep(vec3 P, float k){ float l = length(P)/uRadius; return l < 1.1 ? P : P*mix(1.0, (1.1 + 0.45*(1.0 - exp(-(l - 1.1)/0.45)))/l, min(1.0, k*2.0)); }
// Colour on the way: the shortest way round the palette, passing through the colours the sphere would have at
// that spot. Without it, spaces whose particle order is scrambled (polytopes, tesseract) mix to white.
float mCol(float a, float b, float e, vec3 P){
  float m = uColorPhase + atan(P.y, P.x + 1e-4)*0.159155 + snoise(vec3(P.xy/uRadius*0.8, uTime*0.15))*0.45;
  m += floor(a - m + 0.5); b += floor(a - b + 0.5);
  return mix(mix(a, b, e), m, 0.85*smoothstep(0.0, 0.35, e)*smoothstep(1.0, 0.65, e));
}
// A -> B with a style; S = the particle's sphere position (for "through sphere"); e = colour progress
vec3 mBlend(vec3 A, vec3 B, vec3 S, int id, out float e){
  float t = uMT, rnd = mHash(float(id)*0.3711 + 7.3), env = sin(3.14159265*clamp(t, 0.0, 1.0)), R = uRadius;
  e = mSm(t);
  if(uMS == 1 || uMS == 3){                                                    // wipe (top down) / sweep (from the bottom, up both sides)
    float d = uMS == 1 ? clamp(0.5 - A.y/(2.4*R), 0.0, 1.0) : abs(mWrap(atan(A.y, A.x) + 1.5707963))/3.14159265;
    d = clamp(d + (rnd - 0.5)*0.12, 0.0, 1.0)*0.6;
    e = mSm((t - d)/0.4);
    return mix(A, B, e) + normalize(mix(A, B, 0.5) + 1e-3)*R*0.18*sin(3.14159265*e);
  }
  if(uMS == 4){                                                                // explode into noise and reform
    e = mSm((t - rnd*0.15)/0.85);
    vec3 P = mix(A, B, e), q = P/R*1.3 + vec3(0.0, 0.0, uTime*0.3);
    vec3 c = vec3(snoise(q), snoise(q + vec3(19.1, 7.3, 3.7)), snoise(q + vec3(-5.2, 31.4, 11.1)));
    return mKeep(P + (c*0.8 + normalize(P + 1e-3)*0.35)*R*env*(0.3 + 1.1*uMLoud + 0.2*uBeatV), env);
  }
  if(uMS == 5){                                                                // vortex: a spiral that tightens then lets go
    vec3 P = mix(A, B, e);
    float rho = clamp(length(P.xz)/(1.4*R), 0.0, 1.0);
    P = mRotY(P, env*6.2831853*(1.4 - rho));
    P.xz *= 1.0 - 0.35*env; P.y *= 1.0 + 0.35*env;
    return P;
  }
  if(uMS == 6){                                                                // collapse to a point, then bloom
    float s = clamp(t*1.2 - rnd*0.2, 0.0, 1.0);
    if(s < 0.5){ float k = mSm(s*2.0); e = 0.0; return mRotY(A, k*2.0)*mix(1.0, 0.04, k); }
    float x = s*2.0 - 1.0, c1 = 1.7, y = x - 1.0, b = 1.0 + (c1 + 1.0)*y*y*y + c1*y*y;  // back-ease out: overshoot
    e = clamp(x*1.5, 0.0, 1.0); return mRotY(B, (1.0 - x)*-2.0)*mix(0.04, 1.0, b);
  }
  if(uMS == 7){                                                                // shatter: shards fly out, then land as B
    float cs = float(uN)/8.0, sh = floor(float(id % uN)/cs) + 97.0*floor(float(id / uN)/cs);   // 8x8 shards
    vec3 dr = normalize(vec3(mHash(sh*1.7), mHash(sh*3.1 + 1.0), mHash(sh*5.3 + 2.0)) - 0.5 + 1e-3);
    float burst = pow(clamp(1.0 - t, 0.0, 1.0), 1.5)*smoothstep(0.0, 0.08, t);
    e = mSm((t - 0.3)/0.7);
    return mKeep(mix(A, B, e) + (dr*0.8 + normalize(A + 1e-3)*0.6)*R*1.1*burst*(0.5 + 0.9*uMLoud), burst);
  }
  // through sphere: A -> the sphere -> B
  if(t < 0.5){ float k = mSm(t*2.0); e = 0.5*k; return mix(A, S, k); }
  float k = mSm(t*2.0 - 1.0); e = 0.5 + 0.5*k; return mix(S, B, k);
}`;

/* POLYTOPES: ring.js's name -> () => {V, E}. Set M.liveEdgeTex to ring.js's edge texture (bound for space B). */
export function createMorph(gl, prog, POLYTOPES) {
  gl.transformFeedbackVaryings(prog, ["vMP", "vMC", "vMN", "vMX"], gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  const bufs = [gl.createBuffer(), gl.createBuffer()], tf = gl.createTransformFeedback();
  let cur = 0, size = 0;
  const edgeCache = new Map();
  function edgeTex(name) {   // same layout as ring.js's loadPolytope: texel 2e = start, 2e+1 = end
    if (edgeCache.has(name)) return edgeCache.get(name);
    const { V, E } = POLYTOPES[name](), data = new Float32Array(E.length * 8), tex = gl.createTexture();
    E.forEach(([a, b], i) => { data.set(V[a], i * 8); data.set(V[b], i * 8 + 4); });
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, E.length * 2, 1, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const r = { tex, E: E.length }; edgeCache.set(name, r); return r;
  }
  const u = n => prog.u(n);
  const f1 = (n, v) => gl.uniform1f(u(n), v), i1 = (n, v) => gl.uniform1i(u(n), v);
  function setState(s, all) {     // the uniforms that define a space (s.live: ring.js's own edge texture is bound)
    if (all) s.k = M.poly(s, true);   // polytope style + 4D rotation, only while morphing
    f1("uHyper", s.hyper < 0.002 ? 0 : s.hyper); f1("uTess", s.tess < 0.002 ? 0 : s.tess);
    f1("uPoly", s.poly < 0.002 ? 0 : s.poly); f1("uImpMix", s.imp < 0.002 ? 0 : s.imp); i1("uImp", s.impCode);
    f1("uTgtMix", s.tgt < 0.002 ? 0 : s.tgt); i1("uTgt", s.tgtCode);
    gl.uniformMatrix3fv(u("uTgtRot"), false, mm(rotYm(-face), tgtRot(s.tgtName)));
    gl.activeTexture(gl.TEXTURE0);
    if (!s.live && s.poly >= 0.002 && s.polyName) { const t = edgeTex(s.polyName); gl.bindTexture(gl.TEXTURE_2D, t.tex); i1("uE", t.E); }
    else { gl.bindTexture(gl.TEXTURE_2D, M.liveEdgeTex); i1("uE", s.polyE); }
  }
  function capture(n, dst, readSrc) {
    if (readSrc != null) attrib(readSrc); else detach();
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, bufs[dst]);
    gl.beginTransformFeedback(gl.POINTS); gl.drawArrays(gl.POINTS, 0, n); gl.endTransformFeedback();
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.disable(gl.RASTERIZER_DISCARD);
    detach();
  }
  function attrib(b) {
    gl.bindBuffer(gl.ARRAY_BUFFER, bufs[b]);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 36, 0); gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 16); gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 36, 28); gl.enableVertexAttribArray(2);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  // ----- music-driven parameters -----
  let rotAcc = 0, face = 0, mSmooth = 4, spec = new Float32Array(32), modeAmt = 0;
  const SPEC_F = Array.from({ length: 33 }, (_, k) => 40 * Math.pow(12000 / 40, k / 32));
  function rotX(a) { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, s, 0, -s, c]; }
  function rotYm(a) { const c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 1, 0, s, 0, c]; }
  function rotZ(a) { const c = Math.cos(a), s = Math.sin(a); return [c, s, 0, -s, c, 0, 0, 0, 1]; }
  const mm = (A, B) => { const o = []; for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) { let s = 0; for (let k = 0; k < 3; k++) s += A[k * 3 + r] * B[c * 3 + k]; o.push(s); } return o; };   // column-major
  function tgtRot(name) {
    const a = rotAcc;
    switch (name) {
      case "torus": return mm(rotYm(0.5 * Math.sin(a * 0.8)), rotX(-0.65 + 0.22 * Math.sin(a * 0.55)))   /* wobbles, never edge-on */;
      case "galaxy": return mm(rotYm(0.35 * Math.sin(a * 0.3)), rotX(-0.72));
      case "helix": return mm(rotZ(0.35), rotYm(a * 0.3));
      case "spectrum ring": return [1, 0, 0, 0, 1, 0, 0, 0, 1];
      case "torus knot": case "supershape": return mm(rotYm(a * 0.7), rotX(a * 0.45 + 0.5));
      default: return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    }
  }

  // ----- morph state -----
  const M = {
    space: null,        // the space the morph system last settled on
    active: null,       // { from: state | null (frozen), to: state, style, secs, t }
    once: null,         // one-shot {style, bars} from morphTo
    force: false,       // morphTo(current space): re-form it
    tgtMix: 0, tgtCode: 1, tgtName: null,
  };
  M.setLook = (l, cfg) => {
    for (const k of Object.keys(MORPH_LOOK_OPTIONS)) if (MORPH_LOOK_OPTIONS[k].includes(l[k])) cfg[k] = l[k]; else cfg[k] = MORPH_DEFAULTS[k];   // a look without the key gets the default
    M.soap = cfg.shaders.has("soap"); M.eth = cfg.shaders.has("ethereal");
  };
  /* Called each frame before ring.js eases its space mixers. Returns true when a morph starts this frame:
     ring.js then snaps its mixers to the new space (pass 2 = pure B). */
  M.begin = (cfg, live, noMorph, period) => {
    if (M.space === null) { M.space = cfg.space; return false; }   // first look: as without morphing
    if (cfg.space === M.space && !M.force) return false;
    const o = M.once || {}; M.once = null; M.force = false;
    const style = o.style || cfg.transition, bars = o.bars || cfg.transitionBars;
    M.space = cfg.space;
    if (noMorph || STYLE[style] === undefined || STYLE[style] < 0) { M.active = null; return false; }
    const from = { ...live, live: false };
    const interrupt = M.active ? { ...M.active } : null;
    M.active = { from, to: null, style: STYLE[style], secs: Math.max(0.4, bars * 4 * period), t: 0, interrupt };
    return true;
  };
  M.cancel = () => { M.active = null; };
  // the eased (global) progress, for gain and colour
  const smooth = x => { x = Math.min(1, Math.max(0, x)); return x * x * x * (x * (x * 6 - 15) + 10); };
  /* Ring calls this right before its particle draw (all B uniforms set). Returns a gain multiplier. */
  M.draw = (n, live, a) => {
    // music-driven params
    rotAcc += a.dFlow * (0.08 + 0.2 * a.energy);
    // a dive leaves the camera turned; outside, the targets ease round to face it (flat ones would be seen edge-on)
    if (a.depth < 0.5) { const d = a.yaw - face; face += (d - 2 * Math.PI * Math.round(d / (2 * Math.PI))) * Math.min(1, a.dt * 1.5); }
    if (a.freq) {
      for (let k = 0; k < 32; k++) {
        const b0 = Math.max(1, Math.floor(SPEC_F[k] / a.binHz)), b1 = Math.max(b0, Math.ceil(SPEC_F[k + 1] / a.binHz));
        let s = 0; for (let b = b0; b <= b1; b++) s += a.freq[b]; let v = s / (b1 - b0 + 1) / 255;
        v = Math.max(0, (v - 0.25) / 0.75) * (0.8 + k / 50);
        spec[k] += (v - spec[k]) * (v > spec[k] ? 0.5 : 0.12);
      }
    } else spec.fill(0);
    gl.uniform1fv(u("uSpec"), spec);
    mSmooth += ((3 + 5 * a.energy) - mSmooth) * Math.min(1, a.dt * 0.8);
    const kick = Math.min(1, a.beat * 0.7 + a.bass * 0.6);
    gl.uniform4f(u("uSS"), mSmooth, 1.6 - 1.25 * kick, 1.7 - 1.0 * a.mid, 1.7 - 1.0 * a.mid);
    f1("uMLoud", a.loud); f1("uMBass", Math.min(1, a.bass * 1.4));
    const mode = MODE[a.mode] ?? 0;
    const target = mode === 1 ? 2.2 * a.bass * Math.sin(a.phase * Math.PI / 8)
      : mode === 2 ? 1.1 * Math.max(0, a.high - 0.1) + 0.9 * a.beat
      : mode === 3 ? 1 : 0;
    modeAmt += (target - modeAmt) * Math.min(1, a.dt * (mode === 2 && target > modeAmt ? 25 : 4));
    i1("uMMode", mode); f1("uMAmt", modeAmt);
    const B = { ...live, live: true };
    M.lastPoly = live.pcfg;
    setState(B);
    const m = M.active;
    if (!m || live.inf) { i1("uMOn", 0); return 1; }
    if (size !== n) {     // (re)allocate both buffers for N^2 particles
      for (const b of bufs) { gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, n * 36, gl.DYNAMIC_COPY); }
      gl.bindBuffer(gl.ARRAY_BUFFER, null); size = n;
      if (m.t > 0 || m.interrupt) { M.active = null; i1("uMOn", 0); return 1; }
    }
    if (m.interrupt) {
      // freeze the on-screen blend of the interrupted morph into the other buffer; it becomes the new A
      const old = m.interrupt; m.interrupt = null;
      if (!old.to) { m.from = old.from; m.gainA = old.gainA; }   // it never drew: just start from its A
      else {
      i1("uMOn", 0);
      if (old.from) { setState(old.from, true); capture(n, cur, null); }
      // not live: ring.js's edge texture may already hold the next polytope
      setState({ ...old.to, live: false }, true); i1("uMOn", 1); i1("uMS", old.style); f1("uMT", old.t);
      capture(n, 1 - cur, cur); cur = 1 - cur;
      m.from = null; m.gainA = old.gainNow;
      }
    }
    m.to = B;
    m.t = Math.min(1, m.t + a.dt / m.secs);
    if (m.from) { i1("uMOn", 0); setState(m.from, true); capture(n, cur, null); }
    setState(B, true);
    i1("uMOn", 1); i1("uMS", m.style); f1("uMT", m.t);
    attrib(cur);
    const gA = m.from ? m.from.gain * m.from.k : m.gainA ?? B.gain * B.k, gB = B.gain * B.k, e = smooth(m.t);
    m.gainNow = gA + (gB - gA) * e;
    if (m.t >= 1) M.active = null;
    return m.gainNow / gB;
  };
  // detach the attributes from our buffers: WebGL refuses transform feedback into a buffer the VAO still points at
  const dummy = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, dummy); gl.bufferData(gl.ARRAY_BUFFER, 16, gl.STATIC_DRAW); gl.bindBuffer(gl.ARRAY_BUFFER, null);
  function detach() { gl.bindBuffer(gl.ARRAY_BUFFER, dummy); for (const i of [0, 1, 2]) { gl.disableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 16, 0); } gl.bindBuffer(gl.ARRAY_BUFFER, null); }
  M.after = detach;
  // the target-space mixer (like ring.js's hyper/tess/polyMix): eases unless a morph or snap sets it
  M.mix = (space, dt, snap) => {
    const isT = !!TGT[space];
    if (isT) { M.tgtCode = TGT[space]; M.tgtName = space; }
    M.tgtMix += ((isT ? 1 : 0) - M.tgtMix) * (snap ? 1 : Math.min(1, dt * 1.5));
  };
  // brightness of a space; soap and the ethereal haze light whole surfaces, so the filled targets need less
  M.gainOf = space => (TGT_GAIN[space] ?? 1) * (M.soap && TGT[space] ? TGT_SOAP[space] ?? 0.5 : 1) * (M.eth && TGT[space] ? 0.6 : 1);
  // while a morph runs the particle count is held (an interrupted morph has to keep its particles)
  M.count = n => M.active && M.active.to && size ? Math.round(Math.sqrt(size)) : n;
  return M;
}
