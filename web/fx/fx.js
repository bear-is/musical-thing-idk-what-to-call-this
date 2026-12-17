/* Extra post effects for ring.js, all mix-and-match through the look's `shaders[]` list, all scaled by one
   live "intensity" (0 = calm breakdown, 1 = the drop). ring.js owns the scene, the accumulation buffer and the
   glow; this module adds
     - a feedback pass that replaces the accumulation pass when "warp" or "echo" is on (MilkDrop style, HDR), and
     - one post pass over ring.js's finished frame (plus a quarter-res nebula pass when "nebula" is on).

   Intensity ("wildness"): computed from the music (loudness + sub-bass against the song's own range, fast
   attack, slow release), with a drop detector on top. Overridable: look.intensity = number 0..1, or
   ring.setIntensity(v) (null = back to the look / auto). */

export const FX_NAMES = {
  warp: "Feedback warp", echo: "Prism echo", chroma: "Chromatic aberration", punch: "Bass punch",
  shock: "Shockwave", rays: "God rays", streak: "Anamorphic streaks", flash: "Drop flash", glitch: "Glitch slices",
  mirror: "Mirror", quad: "Quad mirror", fisheye: "Fisheye", nebula: "Nebula", grade: "Film grade", haze: "Heat haze",
  edges: "Edge glow", sort: "Pixel sort", thermal: "Thermal", poster: "Posterize", leaks: "Light leaks",
};
/* Presets built on the fx (ring.js merges them into LOOKS) */
export const FX_LOOKS = {
  "Drop warp":   { era: "2015", color: "Melodic dubstep", space: "sphere", shape: "Circle", morph: "gentle", particles: 250, shaders: ["warp", "chroma", "punch", "shock", "flash", "glitch"], motionBlur: false, shiftOnDrops: false, intensity: "auto" },
  "Nebula dream": { era: "2015", color: "Melodic dubstep", space: "sphere", shape: "Circle", morph: "gentle", particles: 250, shaders: ["nebula", "rays", "grade"], motionBlur: false, shiftOnDrops: false, intensity: "auto" },
  "Anamorphic":  { era: "2015", color: "Future bass", space: "sphere", shape: "Circle", morph: "gentle", particles: 250, shaders: ["fisheye", "chroma", "streak", "grade"], motionBlur: false, shiftOnDrops: false, intensity: "auto" },
  "Thermal":     { era: "2015", color: "Melodic dubstep", space: "sphere", shape: "Circle", morph: "gentle", particles: 250, shaders: ["thermal", "shock", "chroma", "grade"], motionBlur: false, shiftOnDrops: false, intensity: "auto" },
  "Mirror warp": { era: "2015", color: "Glitch hop", space: "sphere", shape: "Circle", morph: "wild", particles: 250, shaders: ["warp", "quad", "chroma", "shock"], motionBlur: false, shiftOnDrops: false, intensity: "auto" },
};
/* look.fxAmt = { effect: amount }: how strong each effect is, 0..2 (1 = as designed). Missing = 1. */
export const FX_AMT_MAX = 2;
const cleanAmt = a => Object.fromEntries(Object.entries(a && typeof a === "object" ? a : {})
  .filter(([k, v]) => k in FX_NAMES && typeof v === "number" && isFinite(v)).map(([k, v]) => [k, Math.max(0, Math.min(FX_AMT_MAX, v))]));
const POST_KEYS = Object.keys(FX_NAMES).filter(k => k !== "warp" && k !== "echo");

const VS = `#version 300 es
out vec2 v; void main(){ vec2 p = vec2(float((gl_VertexID<<1)&2), float(gl_VertexID&2)); v = p; gl_Position = vec4(p*2.0-1.0, 0.0, 1.0); }`;

const HASH = `
float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x*p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0 - 2.0*f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm2(vec2 p){ float s = 0.0, a = 0.5; for(int i = 0; i < 4; i++){ s += a*vnoise(p); p = mat2(1.6, 1.2, -1.2, 1.6)*p; a *= 0.5; } return s; }
vec3 pal4(float t){ float x = fract(t)*4.0; int i = int(floor(x)); return mix(uPal[i], uPal[(i+1)%4], smoothstep(0.0, 1.0, fract(x))); }
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }`;

/* Feedback (replaces ring.js's accumulation pass). HDR. warp: MilkDrop-like zoom + rotation + sine warp of the
   previous frame, driven by a bass clock. echo: plain decay, each colour channel zoomed a bit differently. */
const FEEDBACK_FS = `#version 300 es
precision highp float; in vec2 v; out vec4 o;
uniform sampler2D uScene, uPrev; uniform vec2 uRes, uCtr;
uniform float uDecay, uZoom, uZoomR, uRot, uWarp, uWt, uGain, uSpread, uHue;
vec2 wrp(vec2 q){
  float r = length(q);
  q *= uZoom + uZoomR*r;                                   // < 1: content grows outward
  float c = cos(uRot), s = sin(uRot); q = mat2(c, -s, s, c)*q;
  q += uWarp*vec2(sin(q.y*5.0 + uWt*1.31) + 0.6*sin(q.y*11.0 - uWt*0.73 + q.x*3.0),
                  cos(q.x*6.0 + uWt*1.07) + 0.6*cos(q.x*13.0 + uWt*0.91 - q.y*2.0))*0.5;
  return q;
}
vec3 hue(vec3 c, float a){ float k = (1.0 - cos(a))/3.0, q = 0.57735*sin(a), cs = cos(a);
  return mat3(cs + k, k + q, k - q, k - q, cs + k, k + q, k + q, k - q, cs + k)*c; }
void main(){
  float asp = uRes.x/uRes.y; vec2 q = (v - uCtr)*vec2(asp, 1.0);   // trails zoom out of the orb, wherever the camera put it
  vec3 p;
  if(uSpread > 0.0){
    vec2 a = wrp(q*(1.0 - uSpread)), b = wrp(q), c = wrp(q*(1.0 + uSpread));
    p = vec3(texture(uPrev, uCtr + a/vec2(asp, 1.0)).r, texture(uPrev, uCtr + b/vec2(asp, 1.0)).g, texture(uPrev, uCtr + c/vec2(asp, 1.0)).b);
  } else {
    vec2 w = uCtr + wrp(q)/vec2(asp, 1.0);
    p = texture(uPrev, w).rgb;
    vec2 e = smoothstep(vec2(0.0), vec2(0.04), w)*smoothstep(vec2(0.0), vec2(0.04), 1.0 - w);
    p *= e.x*e.y;                                            // no clamp-to-edge smears at the borders
  }
  if(uHue != 0.0) p = max(hue(p, uHue), 0.0);
  o = vec4(texture(uScene, v).rgb*uGain + p*uDecay, 1.0);
}`;

/* Nebula: a volume of palette-coloured smoke in WORLD space, ray-marched from the ring's camera at quarter
   resolution, so a moving camera flies through it (it used to be flat 2D noise stuck to the screen).
   Same camera model as ring.js: C = R*P - off, depth zc = camD + C.z, screen = C.xy*focal/zc*S. */
const NEBULA_FS = `#version 300 es
precision highp float; in vec2 v; out vec4 o;
uniform vec3 uPal[4]; uniform vec2 uRes; uniform float uT, uWarpG, uBright;
uniform mat3 uCamR; uniform vec3 uEye; uniform float uFocal, uS, uOrbR;
${HASH}
// h31: a widely shared hash in the style of Inigo Quilez's value-noise shaders (see CREDITS.md)
float h31(vec3 p){ p = fract(p*0.3183099 + 0.1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x + p.y + p.z)); }
float vn3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.0 - 2.0*f);
  return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fbm3(vec3 p){ float s = 0.0, a = 0.5; for(int i = 0; i < 3; i++){ s += a*vn3(p); p = p*2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s/0.875; }   // 3 octaves: soft clouds, not grit
void main(){
  vec2 q = (v - 0.5)*uRes/uS;                                  // comp px on the image plane
  vec3 dir = normalize(transpose(uCamR)*vec3(q, uFocal));
  float sc = 1.0/(uOrbR*2.2), near = 25.0, far = 7000.0, jit = h21(floor(v*uRes*0.25));   // fixed per pixel: no shimmer
  vec3 acc = vec3(0.0); float trans = 1.0, prevT = near;
  for(int i = 1; i <= 28; i++){
    float t = near*pow(far/near, (float(i) + jit - 1.0)/28.0), dt = t - prevT; prevT = t;
    vec3 P = uEye + dir*t, p = P*sc;
    vec3 w = vec3(fbm3(p*0.7 + vec3(0.0, uT*0.05, 0.0)), fbm3(p*0.7 + vec3(5.2, 1.3, -uT*0.04)), 0.0);
    float f = fbm3(p + uWarpG*0.35*w + vec3(uT*0.03, 0.0, uT*0.02));
    float r = length(P)/uOrbR;
    float d = pow(smoothstep(0.5, 0.85, f), 1.5)*mix(0.25, 1.0, smoothstep(0.7, 1.4, r))*exp(-t/4200.0);   // thinner inside the orb
    if(d > 0.001){
      vec3 c = mix(uPal[0], uPal[1], clamp(f*1.6 - 0.4, 0.0, 1.0));
      c = mix(c, uPal[2], clamp(length(w)*1.1 - 0.45, 0.0, 1.0));
      c = mix(c, uPal[3], smoothstep(1.5, 4.0, r)*0.35);
      float a = d*dt*sc*0.55;
      acc += c*a*trans; trans *= exp(-a*0.6);
      if(trans < 0.03) break;
    }
  }
  o = vec4(acc*uBright*2.2, 1.0);
}`;

const POST_FS = `#version 300 es
precision highp float; in vec2 v; out vec4 o;
uniform sampler2D uIn, uGlow, uNeb; uniform vec3 uPal[4]; uniform vec2 uRes, uC;
uniform vec4 uDbg; uniform float uDbgOn;
uniform float uT, uI, uHit, uDrop, uFlash, uGlitch, uSeed, uShockR, uShockA, uMirA, uOrbR;
uniform float fChroma, fPunch, fShock, fRays, fStreak, fGlitch, fMirror, fQuad, fFish, fNeb, fGrade, fHaze, fEdges, fSort, fThermal, fPoster, fLeaks;
${HASH}
vec2 toQ(vec2 uv){ return (uv - uC)*vec2(uRes.x/uRes.y, 1.0); }
vec2 toUV(vec2 q){ return uC + q/vec2(uRes.x/uRes.y, 1.0); }
vec3 tap(vec2 uv, vec2 ca){                     // one sample, optionally split R/G/B along ca
  if(ca == vec2(0.0)) return texture(uIn, uv).rgb;
  return vec3(texture(uIn, uv + ca).r, texture(uIn, uv).g, texture(uIn, uv - ca).b);
}
void main(){
  vec2 uv = v; float shockLight = 0.0;
  // ---- 1. geometry: mirror / quad mirror (axis turns with the music), fisheye, haze, shockwave, glitch, punch ----
  if(fMirror > 0.0 || fQuad > 0.0){
    vec2 q = toQ(uv); float c = cos(uMirA), s = sin(uMirA); q = mat2(c, s, -s, c)*q;
    q.x = abs(q.x); if(fQuad > 0.0) q.y = abs(q.y);
    q = mat2(c, -s, s, c)*q; uv = toUV(q);
    uv = 1.0 - abs(1.0 - mod(uv, 2.0));                     // past the frame: fold back in, don't smear the edge pixels
  }
  if(fFish > 0.0){
    vec2 q = toQ(uv); float k = fFish*(0.18 + 0.22*uI + 0.12*uHit*uI);
    q *= (1.0 - k*0.35) + k*dot(q, q)*0.9 - k*0.25; uv = toUV(q);
  }
  if(fHaze > 0.0){
    float a = (0.0025 + 0.006*uI)*fHaze;
    uv += a*vec2(vnoise(uv*vec2(9.0, 5.0) + vec2(0.0, -uT*1.7)) - 0.5, vnoise(uv*vec2(7.0, 11.0) + vec2(3.1, -uT*2.3)) - 0.5)*2.0;
  }
  if(fShock > 0.0 && uShockA > 0.001){
    vec2 q = toQ(uv); float r = length(q), x = r - uShockR;
    float w = exp(-x*x*120.0)*uShockA*fShock;
    uv = toUV(q - normalize(q + 1e-5)*sin(x*40.0)*0.05*w);
    shockLight = exp(-x*x*900.0)*uShockA*fShock*smoothstep(0.05, 0.25, uShockR);
  }
  float gl = min(1.0, fGlitch*uGlitch);
  vec2 gOff = vec2(0.0);
  if(gl > 0.01){
    float rowH = 0.02 + 0.08*h21(vec2(uSeed, 1.0)); float row = floor(uv.y/rowH);
    float hit = step(1.0 - 0.45*gl, h21(vec2(row, uSeed)));
    float bx = floor(uv.x*mix(6.0, 24.0, h21(vec2(uSeed, row))));
    float blk = step(0.8, h21(vec2(bx + row*7.0, uSeed + 3.0)))*gl;
    gOff = vec2((h21(vec2(row, uSeed + 5.0)) - 0.5)*0.18*gl*hit + (h21(vec2(bx, row + uSeed)) - 0.5)*0.06*blk, 0.0);
    uv += gOff;
  }
  float punch = fPunch*uHit*(0.25 + 0.75*uI);
  if(fPunch > 0.0) uv = uC + (uv - uC)*(1.0 - 0.12*punch);
  // ---- 2. sampling: chromatic aberration by radius x hits, radial blur on punches ----
  vec2 dq = uv - uC; float rr = length(toQ(uv));
  vec2 ca = fChroma > 0.0 ? dq*rr*(0.01 + 0.035*uI + 0.09*uHit*uI)*fChroma : vec2(0.0);
  if(gl > 0.01) ca += vec2(length(gOff)*0.6, 0.0);
  vec3 col;
  if(punch > 0.02){
    col = vec3(0.0); float amt = 0.12*punch;
    for(int i = 0; i < 8; i++) col += tap(uC + dq*(1.0 - amt*float(i)/8.0), ca);
    col /= 8.0;
  } else col = tap(uv, ca);
  if(shockLight > 0.0) col += pal4(atan(dq.y, dq.x)*0.159 + uT*0.1)*shockLight*0.55;
  // ---- 3. glitch: inverted / colour-swapped blocks ----
  if(gl > 0.01){
    vec2 cell = floor(uv*vec2(16.0, 9.0));
    float r = h21(cell + uSeed*1.7);
    if(r > 1.0 - 0.16*gl*smoothstep(0.12, 0.5, uDrop)){   // datamosh block (first bar of a drop only): a displaced copy of the frame, tinted with a palette colour
      vec2 off = (vec2(h21(cell + 7.1), h21(cell + 3.3)) - 0.5)*0.25;
      col = texture(uIn, uv + off).rgb*pal4(r*3.0)*1.8 + col*0.25;
    }
  }
  // ---- 4. pixel sort (fake): bright pixels drip down in noisy column bands ----
  if(fSort > 0.0){
    float band = step(0.45 - 0.25*uI, vnoise(vec2(floor(uv.x*90.0)*0.37, uT*0.3)));
    float len = (0.04 + 0.22*uI)*band*fSort;
    for(int k = 1; k <= 10; k++){
      vec3 s = texture(uIn, uv + vec2(0.0, len*float(k)/10.0)).rgb;
      float m = smoothstep(0.35, 0.8, luma(s));
      col = max(col, s*m*(1.0 - float(k)/11.0));
    }
  }
  // ---- 5. edge glow: Sobel on luminance, coloured by the palette ----
  if(fEdges > 0.0){
    vec2 px = 1.5/uRes;
    float l = luma(texture(uIn, uv - vec2(px.x, 0.0)).rgb), r2 = luma(texture(uIn, uv + vec2(px.x, 0.0)).rgb);
    float d = luma(texture(uIn, uv - vec2(0.0, px.y)).rgb), u = luma(texture(uIn, uv + vec2(0.0, px.y)).rgb);
    float e = length(vec2(r2 - l, u - d))*4.0;
    col += smoothstep(0.08, 0.6, e)*pal4(atan(dq.y, dq.x)*0.159 + uT*0.05)*(0.5 + 0.9*uI)*fEdges;
  }
  // ---- 6. colour maps: thermal (luminance through the palette), posterize ----
  if(fThermal > 0.0){
    float l = clamp(luma(col)*1.3, 0.0, 1.0);   // ironbow: black, indigo, magenta, orange, yellow, white
    vec3 th = l < 0.25 ? mix(vec3(0.0), vec3(0.2, 0.0, 0.45), l*4.0) : l < 0.5 ? mix(vec3(0.2, 0.0, 0.45), vec3(0.85, 0.1, 0.45), l*4.0 - 1.0)
            : l < 0.75 ? mix(vec3(0.85, 0.1, 0.45), vec3(1.0, 0.6, 0.05), l*4.0 - 2.0) : mix(vec3(1.0, 0.6, 0.05), vec3(1.0, 1.0, 0.85), l*4.0 - 3.0);
    col = mix(col, mix(th, th*uPal[2]*1.6, 0.25), (0.7 + 0.3*uI)*min(fThermal, 1.0));
  }
  if(fPoster > 0.0){   // pop-art bands: luminance in a few steps, each step a palette colour
    float n = mix(6.0, 3.0, uI), l = luma(col)*1.4, q = floor(l*n)/n;
    vec3 pc = pal4(q*0.75 + uT*0.03)*min(1.0, q*1.6 + 0.15)*step(0.04, l);
    col = mix(col, pc, (0.75 + 0.25*uI)*min(fPoster, 1.0));
  }
  // ---- 7. light from the glow: god rays toward the orb, anamorphic streaks ----
  if(fRays > 0.0){
    vec3 s = vec3(0.0); vec2 d = (uC - uv)/28.0*(0.55 + 0.35*uI); vec2 p = uv + d*h21(v*uRes)*0.9; float w = 1.0;
    for(int i = 0; i < 28; i++){ p += d; vec3 c = texture(uIn, p).rgb; s += c*smoothstep(0.18, 0.7, luma(c))*w; w *= 0.95; }
    col += s/6.0*(0.2 + 0.8*uI + 0.5*uHit*uI)*fRays*(1.0 - 0.8*smoothstep(0.2, 0.8, luma(col)));
  }
  if(fStreak > 0.0){
    vec3 s = vec3(0.0); float sp = (0.008 + 0.02*uI)*uRes.y/uRes.x, j = h21(v*uRes + uT) - 0.5;
    for(int i = -16; i <= 16; i++){ float fi = float(i) + j; vec3 c = texture(uGlow, uv + vec2(fi*sp, 0.0)).rgb;
      s += c*exp(-abs(fi)*0.12); }
    col += s*mix(vec3(0.7, 0.85, 1.0), uPal[2], 0.6)*(0.12 + 0.35*uI + 0.3*uHit*uI)*fStreak*(1.0 - 0.8*smoothstep(0.2, 0.8, luma(col)));
  }
  // ---- 8. nebula behind the orb (only where the frame is dark) ----
  if(fNeb > 0.0){ vec3 n = texture(uNeb, v).rgb; col += n*fNeb*(1.0 - smoothstep(0.0, 0.45, luma(col))); }
  // ---- 9. light leaks: soft palette-coloured blooms drifting along the edges ----
  if(fLeaks > 0.0){
    vec3 lk = vec3(0.0);
    for(int i = 0; i < 3; i++){
      float fi = float(i), a = uT*(0.05 + 0.02*fi) + fi*2.1;
      vec2 c = 0.5 + vec2(cos(a)*0.75, sin(a*1.3)*0.6);
      vec2 dd = (v - c)*vec2(uRes.x/uRes.y, 1.0);
      lk += uPal[(i + 1) % 4]*exp(-dot(dd, dd)*5.0);
    }
    lk *= (0.1 + 0.22*uI + 0.15*uHit*uI)*fLeaks;
    col = 1.0 - (1.0 - col)*(1.0 - min(lk, 1.0));
  }
  // ---- 10. flash on drops / hits (rate- and level-capped in JS when photosafe) ----
  col = col*(1.0 + 5.0*uFlash) + mix(vec3(1.0), uPal[3], 0.4)*uFlash*0.35;   // exposure blast, not a flat grey sheet
  // ---- 11. grade: contrast, lifted blacks in the palette's dark, vignette, grain ----
  if(fGrade > 0.0){
    col = clamp(col, 0.0, 1.0);
    col = mix(col, col*col*(3.0 - 2.0*col), 0.35 + 0.25*uI);
    col += uPal[0]*0.025*(1.0 - luma(col));
    vec2 vq = (v - 0.5)*vec2(uRes.x/uRes.y, 1.0);
    col *= 1.0 - (0.25 + 0.2*uI)*smoothstep(0.35, 1.05, length(vq));
    col += (h21(v*uRes + fract(uT*7.13)*vec2(311.0, 173.0)) - 0.5)*(0.035 + 0.035*uI);
  }
  if(uDbgOn > 0.0 && v.y < 0.05 && v.x < 0.3){   // debug bars: intensity, raw, drop, glitch
    int b = int(v.y/0.0125); float val = b == 0 ? uDbg.x : b == 1 ? uDbg.y : b == 2 ? uDbg.z : uDbg.w;
    col = v.x/0.3 < val ? vec3(b == 0, b == 1 || b == 3, b == 2 || b == 3) : vec3(0.1);
  }
  o = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

/* createFx(gl, { program, target, full }) -> controller used by ring.js.
   program(gl, vs, fs) and target(w, h) are ring.js's helpers; full(prog, dst, binds) draws a fullscreen pass. */
export function createFx(gl, { program, target, full }) {
  const P = { fb: program(gl, VS, FEEDBACK_FS), neb: program(gl, VS, NEBULA_FS), post: program(gl, VS, POST_FS) };
  let T = null, TW = 0, TH = 0;
  function targets(W, H) {
    if (T && TW === W && TH === H) return T;
    if (T) for (const t of Object.values(T)) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    TW = W; TH = H;
    T = { inp: target(W, H), neb: target(Math.max(1, W >> 2), Math.max(1, H >> 2)) };
    return T;
  }
  // ---- live state ----
  const st = {
    I: 0, forced: null, lookI: "auto", photosafe: true, amt: {},
    lf: 0, bf: 0, hiL: 0.3, loL: 0.1, hiB: 0.3, loB: 0.1, rawSlow: 0, dropCool: 0, drop: 0,
    flash: 0, lastFlash: -9, prevBeat: 0, hit: 0, shockT: 9, shockA: 0, bclk: 0, mirA: 0,
    hiPrev: 0, flux: 0, fluxSlow: 0.01, fill: 0, glitch: 0, seed: 0, t: 0, raw: 0, dt: 1 / 30, fxT: 0,
  };
  const clamp01 = x => Math.max(0, Math.min(1, x));
  /* s: { dt, t, beat, bass, loud, mid, bandLv, phase, period } (ring.js's levels) */
  function update(s, fx) {
    const dt = s.dt; st.t = s.t;
    // intensity from loudness + sub-bass against the song's own range (slowly forgetting extremes)
    st.lf += (s.loud - st.lf) * Math.min(1, dt / 0.25);
    st.bf += (s.bass - st.bf) * Math.min(1, dt / 0.25);
    st.hiL = Math.max(st.lf, st.hiL - dt * 0.006); st.loL = Math.min(st.lf, st.loL + dt * 0.006);
    st.hiB = Math.max(st.bf, st.hiB - dt * 0.006); st.loB = Math.min(st.bf, st.loB + dt * 0.006);
    const relL = clamp01((st.lf - st.loL) / Math.max(0.08, st.hiL - st.loL));
    const relB = clamp01((st.bf - st.loB) / Math.max(0.08, st.hiB - st.loB));
    const raw = clamp01(0.55 * relB + 0.45 * relL); st.raw = raw;
    // drop: the mix jumps well above where it has been for the last few seconds
    st.dropCool -= dt;
    const fixed = st.forced ?? (typeof st.lookI === "number" ? st.lookI : null);
    // absolute floor too, so a quiet intro ramping up can't fake a drop; a pinned intensity < 0.5 means no drops
    if (raw - st.rawSlow > 0.38 && raw > 0.7 && st.bf > 0.32 && st.lf > 0.22 && st.dropCool <= 0 && st.t > 1
        && (fixed === null || fixed >= 0.5)) { st.drop = 1; st.dropCool = 8; }
    st.rawSlow += (raw - st.rawSlow) * Math.min(1, dt / 3);
    st.drop *= Math.exp(-dt * 1.2);
    let target = raw * raw * (3 - 2 * raw);
    target = Math.max(target, st.drop);
    if (fixed !== null) target = clamp01(fixed);
    st.I += (target - st.I) * Math.min(1, dt * (target > st.I ? 6 : 0.9));
    const I = st.I;
    // hits: the ring's kick envelope (rising edge = a new kick)
    const kick = s.beat > st.prevBeat + 0.3; st.prevBeat = s.beat;
    st.hit = s.beat;
    if ((kick && I > 0.35) || st.drop > 0.99) { st.shockT = 0; st.shockA = st.drop > 0.99 ? 1 : 0.35 + 0.65 * I; }
    st.shockT += dt; st.shockA *= Math.exp(-dt * 2.2);
    // flash: big on the drop, small on kicks once it's wild; photosafe caps to 3 flashes/s and 60% white
    const cap = st.photosafe ? 1 / 3 : 0.05, maxF = st.photosafe ? 0.6 : 1;
    const want = st.drop > 0.99 ? 1 : (kick && I > 0.72 ? 0.4 * (I - 0.5) * 2 : 0);
    if (fx.has("flash") && want > 0 && st.t - st.lastFlash >= cap) { st.flash = Math.min(maxF, Math.max(st.flash, want)); st.lastFlash = st.t; }
    st.flash *= Math.exp(-dt / 0.09);
    // fills: hi-band flux well above its average -> glitch; plus a burst on the drop
    const hi = (s.bandLv[6] + s.bandLv[7]) * 0.5, fl = Math.max(0, hi - st.hiPrev); st.hiPrev = hi;
    st.flux += (fl - st.flux) * Math.min(1, dt / 0.3); st.fluxSlow += (fl - st.fluxSlow) * Math.min(1, dt / 6);
    st.fill += (clamp01((st.flux / Math.max(0.002, st.fluxSlow) - 1.5) / 1.5) - st.fill) * Math.min(1, dt * 4);
    st.glitch = Math.max(st.drop * 0.9, st.fill * I, kick && I > 0.85 ? 0.5 : st.glitch * Math.exp(-dt * 8));
    st.seed = Math.floor(s.phase * 4) % 97;
    // clocks: accumulate increments (never clock x changing factor)
    st.dt = dt;
    const alive = clamp01(s.loud / 0.06);                     // silence = stillness
    st.fxT += dt * alive;
    st.bclk += dt * alive * (0.15 + 1.6 * s.bass) * (0.35 + I);
    st.mirA += dt * alive * (0.02 + 0.25 * I * I) * (1 + 2 * st.drop);
  }
  const anyPost = fx => st.dbg || POST_KEYS.some(k => fx.has(k));
  const usesFeedback = fx => fx.has("warp") || fx.has("echo");
  /* feedback pass, instead of ring.js's accumulation. Returns false when not used. */
  function accum(fx, dst, prev, sceneTex, W, H, s, cam = {}) {
    if (!usesFeedback(fx)) return false;
    const p = P.fb, I = st.I, warp = fx.has("warp"), A = st.amt[warp ? "warp" : "echo"] ?? 1; gl.useProgram(p);
    gl.uniform2f(p.u("uRes"), W, H); gl.uniform2f(p.u("uCtr"), cam.cx ?? 0.5, cam.cy ?? 0.5);
    // tuned at 30 fps; k = this frame's share of a 30 fps frame, so 60 and 120 Hz screens get the same trails
    const k = st.dt * 30, decay0 = warp ? 0.74 + 0.1 * I : 0.68 + 0.2 * I, decay = Math.pow(decay0, k);
    gl.uniform1f(p.u("uDecay"), decay);
    gl.uniform1f(p.u("uGain"), (warp ? 0.68 : 0.8) * (1 - decay) / (1 - decay0));   // same steady brightness
    gl.uniform1f(p.u("uZoom"), Math.pow(warp ? 1 - ((0.003 + 0.012 * I) * (0.5 + s.bass) + 0.015 * st.hit * I) * A : 1 + (0.004 + 0.008 * I) * A, k));
    gl.uniform1f(p.u("uZoomR"), warp ? 0.01 * I * k * A : 0);
    gl.uniform1f(p.u("uRot"), warp ? (0.002 + 0.012 * I) * Math.sin(st.bclk * 0.37) * k * A : 0);
    gl.uniform1f(p.u("uWarp"), warp ? (0.0015 + 0.006 * I) * k * A : 0);
    gl.uniform1f(p.u("uWt"), st.bclk * 2);
    gl.uniform1f(p.u("uSpread"), 0);
    gl.uniform1f(p.u("uHue"), warp ? 0.012 * I * k : 0);
    full(p, dst, [["uScene", sceneTex], ["uPrev", prev.tex]]);
    return true;
  }
  /* post: call with ring.js's finished frame in input(); draws to the screen */
  function post(fx, glowTex, palette, W, H, orbR, cam = {}) {
    const t = targets(W, H), I = st.I;
    if (fx.has("nebula")) {
      const p = P.neb; gl.useProgram(p);
      gl.uniform3fv(p.u("uPal"), palette.flat()); gl.uniform2f(p.u("uRes"), W, H);
      gl.uniform1f(p.u("uT"), st.bclk); gl.uniform1f(p.u("uWarpG"), 2.5 + 2.5 * I + 1.5 * st.hit * I);
      gl.uniform1f(p.u("uBright"), 0.12 + 0.35 * I + 0.2 * st.hit * I);
      const R = cam.rot || [1, 0, 0, 0, 1, 0, 0, 0, 1], off = cam.off || [0, 0, 0], d = cam.camD ?? 1777.78;
      const e = [off[0], off[1], off[2] - d];                       // eye in world space = R^T (off - (0, 0, camD))
      gl.uniformMatrix3fv(p.u("uCamR"), false, R);
      gl.uniform3f(p.u("uEye"), R[0] * e[0] + R[1] * e[1] + R[2] * e[2], R[3] * e[0] + R[4] * e[1] + R[5] * e[2], R[6] * e[0] + R[7] * e[1] + R[8] * e[2]);
      gl.uniform1f(p.u("uFocal"), cam.focal ?? 1777.78); gl.uniform1f(p.u("uS"), cam.S ?? Math.min(W, H) / 720); gl.uniform1f(p.u("uOrbR"), cam.R ?? 220);
      full(p, t.neb, []);
    }
    const p = P.post; gl.useProgram(p);
    gl.uniform3fv(p.u("uPal"), palette.flat()); gl.uniform2f(p.u("uRes"), W, H); gl.uniform2f(p.u("uC"), cam.cx ?? 0.5, cam.cy ?? 0.5);   // rays, shock, punch, mirror: from the orb
    gl.uniform1f(p.u("uT"), st.fxT % 1000); gl.uniform1f(p.u("uI"), I); gl.uniform1f(p.u("uHit"), st.hit);
    gl.uniform1f(p.u("uDrop"), st.drop); gl.uniform1f(p.u("uFlash"), st.flash);
    gl.uniform1f(p.u("uGlitch"), st.glitch); gl.uniform1f(p.u("uSeed"), st.seed);
    gl.uniform1f(p.u("uShockR"), st.shockT * 0.9); gl.uniform1f(p.u("uShockA"), st.shockA);
    gl.uniform1f(p.u("uMirA"), st.mirA); gl.uniform1f(p.u("uOrbR"), orbR);
    const F = { fChroma: "chroma", fPunch: "punch", fShock: "shock", fRays: "rays", fStreak: "streak", fGlitch: "glitch",
      fMirror: "mirror", fQuad: "quad", fFish: "fisheye", fNeb: "nebula", fGrade: "grade", fHaze: "haze", fEdges: "edges",
      fSort: "sort", fThermal: "thermal", fPoster: "poster", fLeaks: "leaks" };
    gl.uniform1f(p.u("uDbgOn"), st.dbg ? 1 : 0); gl.uniform4f(p.u("uDbg"), I, st.raw, st.drop, Math.max(st.glitch, st.flash));
    for (const [u, k] of Object.entries(F)) gl.uniform1f(p.u(u), fx.has(k) ? (st.amt[k] ?? 1) : 0);   // look.fxAmt: 0..2 per effect
    full(p, null, [["uIn", t.inp.tex], ["uGlow", glowTex], ["uNeb", t.neb.tex]]);
  }
  return {
    update, accum, post, anyPost, usesFeedback,
    input: (W, H) => targets(W, H).inp,
    setLook(l) {
      if (l.intensity === "auto" || l.intensity === undefined) st.lookI = "auto";
      else if (typeof l.intensity === "number") st.lookI = clamp01(l.intensity);
      if (typeof l.photosafe === "boolean") st.photosafe = l.photosafe;
      st.dbg = !!l.fxDebug;
      st.amt = cleanAmt(l.fxAmt);
    },
    getLook: () => ({ intensity: st.lookI, photosafe: st.photosafe, ...(Object.keys(st.amt).length ? { fxAmt: { ...st.amt } } : {}) }),
    setIntensity(v) { st.forced = typeof v === "number" ? clamp01(v) : null; },
    getIntensity: () => st.I,
    debug: () => ({ I: st.I, raw: st.raw, drop: st.drop, glitch: st.glitch, fill: st.fill, flash: st.flash }),
  };
}
