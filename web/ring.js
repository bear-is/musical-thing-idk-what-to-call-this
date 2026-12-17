/* Particle ring visualizer: an original WebGL2 particle ring inspired by classic music-visualizer videos, plus additions
   (harmonic morphing, multicolour beats, 4D modes, shaders). Extracted from Particle Ring Lab.

   const ring = createRing(canvas, { analyser: () => analyserNode | null, playing: () => bool });
   ring.setLook({ ...look }); ring.getLook(); ring.setPaused(bool)
   LOOKS (presets) and LOOK_OPTIONS (every allowed value; the schema for the look-picking agent). */
import { createCameraRig, CAMERA_MODES, CAMERA_FX } from "./fx/camera.js";
import { LYRIC_STYLES, createLyrics3D } from "./fx/lyrics.js";

import { MORPH_SPACES, MORPH_LOOK_OPTIONS, MORPH_DEFAULTS, MORPH_GLSL, createMorph } from "./fx/morph.js";
import { FX_NAMES, FX_LOOKS, createFx } from "./fx/fx.js";   // extra post effects + intensity (fx branch)
import { COMBO_LOOKS } from "./fx/combos.js";
import { POLY_OPTIONS, POLY_GLSL, polyLook, createPoly } from "./fx/polytope.js";
import { COLOR_BY, COLOR_FX, CURATED, COLOR_VS_DECL, COLOR_FS_DECL, GRADE_FS, basePalette, createColorDirector, applyGrade, fourStops } from "./fx/color.js";

/* look.tune: continuous dials on the core form, each a multiplier (1 = as designed). [min, max] for UIs and the generator. */
export const TUNE = { size: [0.6, 1.4], bend: [0, 2.5], speed: [0, 3], evolve: [0, 3], react: [0, 3], glow: [0, 2] };
const cleanTune = t => Object.fromEntries(Object.entries(t && typeof t === "object" ? t : {})
  .filter(([k, v]) => TUNE[k] && typeof v === "number" && isFinite(v)).map(([k, v]) => [k, Math.max(TUNE[k][0], Math.min(TUNE[k][1], v))]));
/* Base form constants, measured from the NCS After Effects templates (Trapcode Form) and re-implemented here;
   see CREDITS.md. No template files are used. */
const FORM = { size: 300, radius: 220, displace: 100, flowY: 153, evolution: 80, sizeReact: 0.2 };
const ERAS = {
  "2013": { glowSphere: 0, feather: 0.3, opacity: 1.0, disperse: 1, glowThr: 0.95, glowR: 40, glowI: 1.0 },
  "2014": { glowSphere: 0, feather: 0.3, opacity: 1.0, disperse: 0, glowThr: 0.95, glowR: 40, glowI: 1.0 },
  "2015": { glowSphere: 1, feather: 0.5, opacity: 0.5, disperse: 0, glowThr: 0.85, glowR: 40, glowI: 1.0 },
  "2022": { glowSphere: 1, feather: 0.5, opacity: 0.5, disperse: 0, glowThr: 0.75, glowR: 56, glowI: 0.7 },
};
/* Single colours, one per genre (the common genre-colour convention of music-visualizer channels). */
const COLORS = {
  "Red · drumstep": "#FF1414", "Whitened red · 2013": "#FF4040", "Pink · DnB": "#FC00FF",
  "Yellow · house": "#FFFF00", "Green · trap": "#44FF00", "Blue · melodic dubstep": "#2521FF",
  "Cyan": "#27F1FF", "Purple · future house": "#9D3CFF", "Orchid · moombahcore": "#AD52CC", "White": "#FFFFFF",
};
/* Multicolour palettes from the first prototype (4 colours each, cycled through the particles) */
const PALETTES = {
  "Melodic dubstep": [[60, 40, 200], [110, 70, 255], [80, 170, 255], [120, 240, 255]],
  "Drum & bass":     [[190, 30, 20], [255, 80, 20], [255, 150, 30], [255, 210, 90]],
  "House":           [[0, 70, 170], [0, 130, 230], [0, 200, 255], [120, 255, 240]],
  "Future bass":     [[255, 60, 160], [255, 120, 200], [170, 120, 255], [110, 200, 255]],
  "Trap":            [[120, 0, 20], [210, 10, 40], [255, 60, 70], [255, 150, 150]],
  "Electro":         [[0, 120, 70], [0, 200, 110], [120, 255, 80], [220, 255, 60]],
  "Chill":           [[120, 90, 170], [190, 140, 210], [250, 180, 200], [255, 215, 190]],
  "Glitch hop":      [[0, 255, 200], [255, 0, 170], [255, 230, 0], [0, 140, 255]],
};
import { DIRECTOR_GLSL, directorShader, createDirectorFx } from "./fx/director_fx.js";   // director macros: setDrive / setTension / impact
const SHAPES = { Circle: 0, Square: 1, Hexagon: 2, Star: 3, Flower: 4 };
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
function rotateHue([r, g, b], deg) {
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), k = (1 - c) / 3, q = Math.sqrt(1 / 3) * s;
  const m = [c + k, k - q, k + q, k + q, c + k, k - q, k - q, k + q, c + k];
  return [m[0]*r + m[1]*g + m[2]*b, m[3]*r + m[4]*g + m[5]*b, m[6]*r + m[7]*g + m[8]*b].map(v => Math.max(0, Math.min(1, v)));
}


const SHADERS = { split: "RGB split", zoom: "Beat zoom", kaleido: "Kaleidoscope", tunnel: "Echo tunnel", crt: "CRT", ethereal: "Ethereal", soap: "Soap bubble" };
Object.assign(SHADERS, FX_NAMES);   // fx/fx.js: warp, echo, chroma, punch, shock, rays, ... (see fx/README.md)
const POLY_NAMES = ["5-cell", "16-cell", "24-cell", "120-cell", "600-cell", "8-cell"];
const IMPOSSIBLE = { "penrose triangle": 1, "mobius strip": 2, "klein bottle": 3, "boy surface": 4 };
const SPACES = ["sphere", "hypersphere", "tesseract", "infinite", ...POLY_NAMES, ...Object.keys(IMPOSSIBLE), ...MORPH_SPACES], MORPHS = { off: 0, gentle: 0.7, wild: 1.4 };
export const SHADER_NAMES = SHADERS;   // key -> plain name, for UIs
export const LOOK_OPTIONS = {
  era: Object.keys(ERAS), color: [...Object.keys(PALETTES), ...Object.keys(COLORS)], secondColor: ["none", ...Object.keys(COLORS)],
  space: SPACES, shape: Object.keys(SHAPES), morph: Object.keys(MORPHS), particles: [250, 400, 600],
  shaders: Object.keys(SHADERS), motionBlur: [true, false], shiftOnDrops: [true, false],
  camera: ["outside", "inside", "dive", ...CAMERA_MODES],
  cameraFx: CAMERA_FX,   // camera effect layers, any subset (fx/camera.js)
  ...MORPH_LOOK_OPTIONS,   // transition, transitionBars, morphMode (fx/morph.js)
  ...POLY_OPTIONS,   // polytope styles: see web/fx/polytope.js
};
LOOK_OPTIONS.lyrics = LYRIC_STYLES;                         // fx/lyrics.js overlay style (the ring itself ignores it)
LOOK_OPTIONS.intensity = ["auto", 0, 0.25, 0.5, 0.75, 1];   // fx: wildness, "auto" = from the music
LOOK_OPTIONS.photosafe = [true, false];                     // fx: cap flashes at 3/s and 60% white
LOOK_OPTIONS.color.push(...Object.keys(CURATED)); LOOK_OPTIONS.colorBy = COLOR_BY; LOOK_OPTIONS.colorFx = COLOR_FX;   // fx/color.js (colors, accent: free hex)
export const LOOKS = {
  "Classic orb":   { era: "2015", color: "Cyan", secondColor: "none", space: "sphere", shape: "Circle", morph: "off", particles: 250, shaders: [], motionBlur: false, shiftOnDrops: false },
  "Dream bubble":  { era: "2022", color: "Chill", space: "sphere", shape: "Circle", morph: "gentle", particles: 400, shaders: ["soap", "ethereal"], motionBlur: false, shiftOnDrops: false },
  "Drop machine":  { era: "2015", color: "Glitch hop", space: "sphere", shape: "Circle", morph: "wild", particles: 250, shaders: ["zoom", "split"], motionBlur: false, shiftOnDrops: true },
  "Hyperspace":    { era: "2022", color: "Melodic dubstep", space: "hypersphere", shape: "Circle", morph: "gentle", particles: 400, shaders: ["tunnel", "ethereal"], motionBlur: false, shiftOnDrops: false },
  "Arcade cube":   { era: "2015", color: "Electro", space: "tesseract", shape: "Circle", morph: "off", particles: 250, shaders: ["crt", "split"], motionBlur: false, shiftOnDrops: true },
  "Mandala":       { era: "2022", color: "Future bass", space: "sphere", shape: "Flower", morph: "gentle", particles: 400, shaders: ["kaleido", "soap"], motionBlur: true, shiftOnDrops: false },
  "Inside out":    { era: "2022", color: "Glitch hop", space: "hypersphere", shape: "Circle", morph: "gentle", particles: 600, shaders: ["ethereal"], motionBlur: true, shiftOnDrops: true, camera: "dive" },
  "Impossible loop": { era: "2022", color: "Glitch hop", space: "penrose triangle", shape: "Circle", morph: "off", particles: 400, shaders: ["ethereal"], motionBlur: true, shiftOnDrops: false, camera: "outside" },
  "Möbius ride":   { era: "2022", color: "Future bass", space: "mobius strip", shape: "Circle", morph: "off", particles: 400, shaders: ["soap"], motionBlur: false, shiftOnDrops: false, camera: "outside" },
  "Klein bottle":  { era: "2022", color: "Melodic dubstep", space: "klein bottle", shape: "Circle", morph: "off", particles: 400, shaders: ["ethereal"], motionBlur: true, shiftOnDrops: false, camera: "dive" },
  "Boy's surface": { era: "2015", color: "Chill", space: "boy surface", shape: "Circle", morph: "off", particles: 400, shaders: ["soap", "ethereal"], motionBlur: false, shiftOnDrops: false, camera: "outside" },
  "Simplex":       { era: "2022", color: "Future bass", space: "5-cell", shape: "Circle", morph: "off", particles: 250, shaders: ["ethereal"], motionBlur: false, shiftOnDrops: false, camera: "outside", projection: "perspective", polySpin: "music", polyColor: "layer", polyNodes: true, polyPulse: true },
  "Octaplex":      { era: "2022", color: "Electro", space: "24-cell", shape: "Circle", morph: "off", particles: 400, shaders: ["split"], motionBlur: false, shiftOnDrops: true, camera: "outside", projection: "stereo", polySpin: "music", polyColor: "layer", polyNodes: true, polyPulse: true },
  "Hexacosichoron": { era: "2022", color: "Melodic dubstep", space: "600-cell", shape: "Circle", morph: "off", particles: 600, shaders: ["ethereal"], motionBlur: false, shiftOnDrops: false, camera: "outside", projection: "stereo", polySpin: "music", polyColor: "layer", polyPeel: "core", polyNodes: true, polyPulse: true },
  "Dodecaplex":    { era: "2022", color: "Glitch hop", space: "120-cell", shape: "Circle", morph: "off", particles: 600, shaders: [], motionBlur: false, shiftOnDrops: false, camera: "dive", projection: "stereo", polySpin: "music", polyColor: "layer", polyPeel: "core", polyNodes: true, polyPulse: true },
  "Hypercube":     { era: "2022", color: "Melodic dubstep", space: "8-cell", shape: "Circle", morph: "off", particles: 400, shaders: ["ethereal"], motionBlur: false, shiftOnDrops: false, camera: "outside", projection: "stereo", polySpin: "music", polyColor: "layer", polyNodes: true, polyPulse: true },
  "Tesseract voyage": { era: "2022", color: "Melodic dubstep", space: "infinite", shape: "Circle", morph: "off", particles: 400, shaders: ["ethereal"], motionBlur: true, shiftOnDrops: false, camera: "dive" },
  "Hypergrid":     { era: "2022", color: "Glitch hop", space: "infinite", shape: "Circle", morph: "off", particles: 400, shaders: ["ethereal"], motionBlur: true, shiftOnDrops: true, camera: "dive" },
  // morph targets (fx/morph.js)
  "Smoke ring":    { era: "2022", color: "Melodic dubstep", space: "torus", shape: "Circle", morph: "gentle", particles: 400, shaders: ["soap"], motionBlur: false, shiftOnDrops: false, camera: "outside" },
  "Twisted ring":  { era: "2022", color: "Glitch hop", space: "torus", shape: "Circle", morph: "gentle", particles: 400, shaders: ["soap", "zoom"], motionBlur: false, shiftOnDrops: false, camera: "outside", morphMode: "twist" },
  "Solar flare":   { era: "2022", color: "Glitch hop", space: "sphere", shape: "Circle", morph: "wild", particles: 400, shaders: [], motionBlur: true, shiftOnDrops: false, camera: "outside", morphMode: "disperse" },
  "Soap knot":     { era: "2022", color: "Future bass", space: "torus knot", shape: "Circle", morph: "off", particles: 400, shaders: ["soap"], motionBlur: false, shiftOnDrops: false, camera: "outside" },
  "DNA":           { era: "2022", color: "Glitch hop", space: "helix", shape: "Circle", morph: "off", particles: 400, shaders: [], motionBlur: true, shiftOnDrops: true, camera: "outside" },
  "Galaxy":        { era: "2022", color: "Melodic dubstep", space: "galaxy", shape: "Circle", morph: "off", particles: 400, shaders: [], motionBlur: true, shiftOnDrops: false, camera: "outside" },
  "Spike star":    { era: "2022", color: "Glitch hop", space: "supershape", shape: "Circle", morph: "gentle", particles: 400, shaders: ["zoom"], motionBlur: false, shiftOnDrops: true, camera: "outside" },
  "Spectrum sun":  { era: "2022", color: "Future bass", space: "spectrum ring", shape: "Circle", morph: "off", particles: 400, shaders: [], motionBlur: true, shiftOnDrops: false, camera: "outside" },
  ...FX_LOOKS,   // fx/fx.js presets
  ...COMBO_LOOKS,   // fx/combos.js: 4D shapes x effects
  "Starfield":     { era: "2022", color: "Melodic dubstep", space: "sphere", shape: "Circle", morph: "wild", particles: 600, shaders: ["tunnel"], motionBlur: false, shiftOnDrops: false, camera: "inside" },
  "Tumble":        { era: "2015", color: "Glitch hop", space: "sphere", shape: "Circle", morph: "gentle", particles: 400, shaders: [], motionBlur: false, shiftOnDrops: false, camera: "topdown", cameraFx: ["punch", "roll"] },
  "Drop director": { era: "2015", color: "Electro", space: "sphere", shape: "Circle", morph: "wild", particles: 400, shaders: ["split"], motionBlur: true, shiftOnDrops: true, camera: "auto", cameraFx: ["shake", "punch", "roll", "vertigo"] },
  "Swoop":         { era: "2022", color: "Melodic dubstep", space: "sphere", shape: "Circle", morph: "gentle", particles: 400, shaders: ["soap"], motionBlur: false, shiftOnDrops: false, camera: "orbitdive", cameraFx: ["drift"] },
  "Racetrack":     { era: "2022", color: "Future bass", space: "sphere", shape: "Circle", morph: "gentle", particles: 400, shaders: ["soap"], motionBlur: false, shiftOnDrops: false, camera: "track", cameraFx: ["punch"] },   // levelled
};

/* Retired 2026-12-17: if it doesn't look correct, it goes. Audit with a moving camera: these are
   flat 2D tricks over the finished frame that ignore the camera (mirrors, tunnel, shockwave ring, glitch, sort,
   edges...), weak duplicates (split -> chroma, zoom -> punch, echo -> warp), or things that reviewed poorly (shake,
   cuts, vertigo, spiral, fly-through, the impossible shapes). Gone from every menu, the mutator and the director;
   old looks that name them just lose them (split and zoom map to their better versions). Code stays for now. */
export const RETIRED = {
  shaders: ["kaleido", "mirror", "quad", "tunnel", "echo", "shock", "glitch", "sort", "edges", "crt", "haze", "poster", "leaks", "split", "zoom",
    "nebula"],   // nebula: even as 3D smoke it didn't work (2026-12-17)
  cameraFx: ["shake", "cuts", "vertigo"], camera: ["spiral", "flythrough", "skim", "auto"],
  space: ["penrose triangle", "mobius strip", "klein bottle", "boy surface"],
};
const SHADER_MIGRATE = { split: "chroma", zoom: "punch" };
for (const [k, gone] of Object.entries(RETIRED)) if (LOOK_OPTIONS[k]) LOOK_OPTIONS[k] = LOOK_OPTIONS[k].filter(v => !gone.includes(v));
for (const n of ["Impossible loop", "Möbius ride", "Klein bottle", "Boy's surface", "Mandala", "Mirror warp", "Drop warp", "Octaplex storm",
  "Hexa rays", "Starfield", "Spike star", "Drop director", "Smoke ring", "Nebula cube", "Nebula dream"]) delete LOOKS[n];   // reviewed poorly or built on retired parts
for (const l of Object.values(LOOKS)) {
  if (l.shaders) l.shaders = [...new Set(l.shaders.map(k => SHADER_MIGRATE[k] || k))].filter(k => !RETIRED.shaders.includes(k));
  if (l.cameraFx) l.cameraFx = l.cameraFx.filter(k => !RETIRED.cameraFx.includes(k));
  if (RETIRED.camera.includes(l.camera)) l.camera = "outside";
  if (l.projection === "stereo" && l.space !== "120-cell") l.projection = "perspective";   // curved edges read poorly (Dodecaplex inside kept)
}

const NOISE = `
// 3D simplex noise (snoise) from webgl-noise by Ian McEwan, Ashima Arts and Stefan Gustavson.
// Copyright (C) 2011 Ashima Arts. Copyright (C) 2011-2022 Stefan Gustavson.
// Distributed under the MIT License: https://github.com/stegu/webgl-noise (see CREDITS.md). fbm() below is ours.
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+10.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.5-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 105.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
float fbm(vec3 p){ float a=1.0, s=0.0, n=0.0; for(int o=0;o<3;o++){ s+=a*snoise(p); n+=a; a*=0.5; p*=1.5; } return s/n; }`;

const PARTICLE_VS = `#version 300 es
precision highp float;
uniform int uN;
uniform float uTime, uDisp, uRadius, uBand, uFScale, uFlowY, uEvo, uPt, uScale, uDisperse, uShapeT, uRot;
uniform int uShapeA, uShapeB;
uniform vec2 uRes, uOffset;
uniform float uMorph[8]; uniform mat3 uShapeRot; uniform float uColorPhase;
uniform mat4 uRot4; uniform float uHyper, uTess, uSoap, uBeatV;
uniform float uCamD, uFocal, uEye4; uniform mat3 uCamRot; uniform vec3 uCamOff;
uniform float uInf; uniform highp sampler2D uEdges; uniform int uE; uniform float uPoly;
uniform int uImp; uniform float uImpMix;
out float vAng; out float vCol; out vec3 vIrid; out float vFres; out float vSpec; out float vFade;
${NOISE}
${MORPH_GLSL}
float hash(float n){ return fract(sin(n)*43758.5453123); }
${POLY_GLSL}
${COLOR_VS_DECL}
float poly(float th, float n, float rot){
  float seg = 6.2831853/n; float a = mod(th - rot, seg) - seg*0.5; float c = cos(3.14159265/n);
  return c/cos(a) / ((1.0+c)*0.5) * 0.95;
}
// Spherical harmonics (real, unnormalised, l = 2..5): each band of the music drives one pattern
float harmonics(vec3 d){
  float x=d.x, y=d.y, z=d.z, x2=x*x, y2=y*y, z2=z*z, h=0.0;
  h += uMorph[0]*(1.5*z2 - 0.5);                         // l2 m0: egg / disc
  h += uMorph[1]*(x2 - y2);                              // l2 m2: squash
  h += uMorph[2]*x*(5.0*z2 - 1.0)*0.6;                   // l3 m1
  h += uMorph[3]*x*(x2 - 3.0*y2);                        // l3 m3: three lobes
  h += uMorph[4]*(35.0*z2*z2 - 30.0*z2 + 3.0)*0.125;     // l4 m0
  h += uMorph[5]*(x2 - y2)*(7.0*z2 - 1.0)*0.5;           // l4 m2
  h += uMorph[6]*(x2*x2 - 6.0*x2*y2 + y2*y2);            // l4 m4: four lobes
  h += uMorph[7]*x*(x2 - 3.0*y2)*(9.0*z2 - 1.0)*0.4;     // l5 m3: fine ripples
  return h;
}
float shapeR(int s, float th){
  if(s==1) return poly(th, 4.0, 0.7853982);
  if(s==2) return poly(th, 6.0, 0.0);
  if(s==3){ float k=cos(5.0*(th-1.5707963)); return 1.0 + 0.2*sign(k)*pow(abs(k),0.55); }
  if(s==4) return 1.0 + 0.1*cos(8.0*th);
  return 1.0;
}
// radius multiplier of the (deformed) orb surface in direction d, used for surface normals
float surfK(vec3 d){
  float a = atan(d.y, d.x) + uRot;
  return mix(shapeR(uShapeA, a), shapeR(uShapeB, a), uShapeT) * max(0.4, 1.0 + harmonics(uShapeRot * d));
}
void main(){
  int id = gl_VertexID;
  float polyI = 1.0, polySz = 1.0, polyLen = -1.0;
  vec2 p = (vec2(float(id % uN), float(id / uN)) / float(uN-1) - 0.5) * ${FORM.size.toFixed(1)};
  vec2 g = p; // original grid position, used for the colour field
  if(uInf > 0.5){
    // Infinite tesseract: one tesseract, camera at the centre of its central cell (the w = -1 cube),
    // the 6 neighbouring cells around it and the w = +1 cell as the outer shell. Flying forward is a
    // continuous 4D rotation in the plane of (flight direction, w), so the cell ahead becomes the centre.
    int t = id % 24, k = id / 24;
    int bAx = t % 4, j = (t / 4) % 3;
    float dSign = (t / 12) == 0 ? -1.0 : 1.0;
    int o[3]; int n = 0;
    for(int i = 0; i < 4; i++) if(i != bAx){ o[n] = i; n++; }
    int dAx = o[j], aAx = o[(j + 1) % 3], cAx = o[(j + 2) % 3];
    int K = (uN*uN) / 24;
    int mb = max(2, int(sqrt(float(K) / 4.0))), mu = max(4, K / mb);
    float u = mod(float(k % mu) / float(mu) * 8.0 + uTime * 0.45 * ((t & 1) == 0 ? 1.0 : -1.0), 8.0);
    float bc = clamp(float(k / mu) / float(mb - 1), 0.0, 1.0) * 2.0 - 1.0;
    int seg = int(floor(u * 0.5)); float sl = fract(u * 0.5) * 2.0 - 1.0;
    float av = seg == 0 ? sl : (seg == 1 ? 1.0 : (seg == 2 ? -sl : -1.0));
    float cv = seg == 0 ? -1.0 : (seg == 1 ? sl : (seg == 2 ? 1.0 : -sl));
    float c[4];
    c[bAx] = bc; c[dAx] = dSign; c[aAx] = av; c[cAx] = cv;
    vec4 v = vec4(c[0], c[1], c[2], c[3]);
    v.xyz += vec3(sin(bc*3.0 + uTime*1.3), sin(av*3.0 + uTime*1.1), sin(cv*3.0 + uTime*0.9)) * uDisp * 0.0012;   // cheap ripple
    v = uRot4 * v;                                  // accumulated 4D orientation (see JS: flying = rotating)
    vec3 h = v.xyz * (3.0 / (3.0 - v.w));          // 4D -> 3D, eye at w = 3: w = -1 cell is the small central cube
    vec3 Pw = h * uRadius * 0.9;
    vCol = uColorPhase + float(t) / 8.0 + v.w * 0.35 + snoise(vec3(v.xy * 0.9, uTime * 0.15)) * 0.3;
    vIrid = vec3(1.0); vFres = 0.0; vSpec = 0.0; vAng = 0.0;
    vec3 C = uCamRot * Pw - uCamOff; vCol = colorInfinite(vCol, C);
    if(C.z < 4.0){ gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vFade = 0.0; return; }
    float kp = uFocal / C.z, sz = clamp(kp, 0.35, 2.5);
    vFade = smoothstep(4.0, 40.0, C.z) / mix(1.0, sz, 0.6);
    gl_Position = vec4((C.xy * kp * uScale + uOffset) / (uRes*0.5), 0.0, 1.0);
    gl_PointSize = min(uPt * uScale * sz, 64.0);
    return;
  }
  // Fractal Field (XYZ linked): flow moves the noise vertically, evolution changes it over time.
  // The Z part matters most: it lifts the flat grid off its plane before the sphere wraps it.
  vec3 q = vec3((p + vec2(0.0, uFlowY*uTime)) * uFScale, uEvo*uTime);
  vec3 D3 = vec3(fbm(q), fbm(q + vec3(31.4, 17.2, 5.3)), fbm(q + vec3(-11.7, 43.1, -23.9))) * uDisp;
  vec3 P = vec3(p, 0.0) + D3;
  // Disperse (2013 only): per-particle random jitter, re-rolled every frame
  if(uDisperse > 0.0){ float f=floor(uTime*30.0); P += (vec3(hash(float(id)+f*7.13), hash(float(id)*1.37+f), hash(float(id)*2.11-f)) - 0.5) * uDisperse; }
  // Spherical Field in 3D: everything inside the sphere is pushed out onto its surface.
  // Points near the grid's middle land on the front/back of the ball (the dot lattice inside);
  // most land near the outline (the thick rim); depth noise folds the rim inward.
  float r = length(P); vec3 dir = P / max(r, 1e-4);
  float th = atan(dir.y, dir.x);
  float shapeK = mix(shapeR(uShapeA, th + uRot), shapeR(uShapeB, th + uRot), uShapeT)
          * max(0.4, 1.0 + harmonics(uShapeRot * dir));
  float R = uRadius * shapeK;
  vec3 onSurface = dir * R * (1.0 - uBand*(1.0 - min(r/R, 1.0)));   // onto the (deformed) sphere
  if(uHyper > 0.0){
    // 4D: add a w coordinate from the same music-driven noise, push onto the unit hypersphere,
    // rotate in the xw / yw / zw planes, then perspective-project 4D -> 3D (eye at w = 2.2)
    float w = fbm(q + vec3(57.1, -21.7, 9.3)) * (uDisp*1.4 + 60.0);
    vec4 v4 = uRot4 * normalize(vec4(P, w));
    // eye at w = uEye4; inside the hypersphere (< 1) points past the eye fly off and come back flipped
    vec3 h = v4.xyz * (uEye4 / (uEye4 - v4.w)); h *= min(1.0, 14.0 / max(length(h), 1e-4));
    vec3 hd = h / max(length(h), 1e-4);
    float hk = mix(shapeR(uShapeA, atan(hd.y, hd.x) + uRot), shapeR(uShapeB, atan(hd.y, hd.x) + uRot), uShapeT)
             * max(0.4, 1.0 + harmonics(uShapeRot * hd));
    P = mix(onSurface, h * uRadius * hk, uHyper);
  } else {
    P = onSurface;
  }
  // colour field: a slow noise over the grid plus the angle, carried along by the music clock
  vCol = uColorPhase + th*0.159 + snoise(vec3(g*0.005, uTime*0.15))*0.55;
  if(uTess > 0.0){
    // Tesseract: the boundary of the 4D cube [-1,1]^4 is made of 24 square faces.
    // Particles ride 24 "conveyor" loops. A loop keeps one axis (b) as its width, pins one axis (d)
    // at +-1, and runs around the square in the remaining two axes (a, c), so it is a band of
    // 4 faces. Particles slide along it with the music clock and cross from face to face over the edges.
    int t = id % 24, k = id / 24;
    int bAx = t % 4, j = (t / 4) % 3;
    float dSign = (t / 12) == 0 ? -1.0 : 1.0;
    int o[3]; int n = 0;
    for(int i = 0; i < 4; i++) if(i != bAx){ o[n] = i; n++; }
    int dAx = o[j], aAx = o[(j + 1) % 3], cAx = o[(j + 2) % 3];
    int K = (uN*uN) / 24;
    int mb = max(2, int(sqrt(float(K) / 4.0))), mu = max(4, K / mb);
    float u = mod(float(k % mu) / float(mu) * 8.0 + uTime * 0.45 * ((t & 1) == 0 ? 1.0 : -1.0), 8.0);
    float bc = clamp(float(k / mu) / float(mb - 1), 0.0, 1.0) * 2.0 - 1.0;
    int seg = int(floor(u * 0.5)); float sl = fract(u * 0.5) * 2.0 - 1.0;
    float av = seg == 0 ? sl : (seg == 1 ? 1.0 : (seg == 2 ? -sl : -1.0));
    float cv = seg == 0 ? -1.0 : (seg == 1 ? sl : (seg == 2 ? 1.0 : -sl));
    float c[4];
    c[bAx] = bc; c[dAx] = dSign; c[aAx] = av; c[cAx] = cv;
    vec4 v = vec4(c[0], c[1], c[2], c[3]);
    v.xyz += D3 / uRadius * 0.12;                // the music's noise ripples the faces
    v = uRot4 * v;
    vec3 h = v.xyz * ((uEye4 + 0.8) / (uEye4 + 0.8 - v.w)); h *= min(1.0, 14.0 / max(length(h), 1e-4));
    P = mix(P, h * uRadius * 0.45, uTess);
    vCol = mix(vCol, uColorPhase + float(t) / 8.0 + snoise(vec3(v.xy * 0.9, uTime * 0.15)) * 0.3, uTess);
  }
  if(uPoly > 0.0){
    // Regular 4D polytope: particles stream along its edges (edge endpoints come from a texture),
    // alternate edges flow opposite ways; rotate in 4D, then project 4D -> 3D like the hypersphere.
    if(uPStyle > 0.5){
      float pc, pb, ps, pl; vec3 Q = polyPoint(id, D3, pc, pb, ps, pl);
      P = mix(P, Q * uRadius, uPoly); vCol = mix(vCol, pc, uPoly);
      polyI = mix(1.0, pb, uPoly); polySz = mix(1.0, ps, uPoly); polyLen = pl * uRadius;
    } else {
    int e = id % uE, kk = id / uE, per = max(1, (uN*uN) / uE);
    float tt = fract(float(kk) / float(per) + uTime * 0.12 * ((e & 1) == 0 ? 1.0 : -1.0));
    vec4 v = mix(texelFetch(uEdges, ivec2(2*e, 0), 0), texelFetch(uEdges, ivec2(2*e + 1, 0), 0), tt);
    v.xyz += D3 / uRadius * 0.06;
    v = uRot4 * v;
    vec3 h = v.xyz * (uEye4 / (uEye4 - v.w)); h *= min(1.0, 14.0 / max(length(h), 1e-4));
    P = mix(P, h * uRadius * 0.8, uPoly);
    vCol = mix(vCol, uColorPhase + float(e % 12) / 12.0 + tt * 0.25 + v.w * 0.2, uPoly);
    }
  }
  if(uImpMix > 0.0){
    // Impossible shapes. The particle grid maps onto each shape; particles slide along it with the music clock.
    float fi = float(id % uN), fj = float(id / uN), Nn = float(uN);
    vec3 Q = vec3(0.0); float colT = 0.0;
    if(uImp == 1){
      // Penrose triangle: three orthogonal bars (x, then y, then z). Seen exactly along (1,1,1) the end of the
      // last bar lands on the start of the first, so it reads as a closed triangle. Orthographic, view locked,
      // spinning only in the screen plane. Particles loop around it forever (the jump at the end is invisible).
      float s3 = mod(fi / Nn * 3.0 + uTime * 0.08, 3.0);
      int seg = int(floor(s3)); float f = fract(s3);
      int face = int(mod(fj, 4.0));
      float across = floor(fj / 4.0) / max(1.0, floor((Nn - 1.0) / 4.0)) * 2.0 - 1.0;
      vec3 e  = seg == 0 ? vec3(1.0, 0.0, 0.0) : (seg == 1 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0));
      vec3 e1 = seg == 0 ? vec3(0.0, 1.0, 0.0) : (seg == 1 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0));
      vec3 e2 = cross(e, e1);
      vec2 ab = face == 0 ? vec2(across, -1.0) : (face == 1 ? vec2(1.0, across) : (face == 2 ? vec2(-across, 1.0) : vec2(-1.0, -across)));
      vec3 start = seg == 0 ? vec3(0.0) : (seg == 1 ? vec3(1.0, 0.0, 0.0) : vec3(1.0, 1.0, 0.0));
      // centre on the triangle's middle: the centroid of its corners (0,0,0), (1,0,0), (1,1,0)
      vec3 W = start + e * f + (e1 * ab.x + e2 * ab.y) * 0.12 - vec3(2.0 / 3.0, 1.0 / 3.0, 0.0) + D3 / uRadius * 0.02;
      vec3 ex = normalize(vec3(1.0, -1.0, 0.0)), ez = -normalize(vec3(1.0)), ey = cross(ez, ex);
      vec2 q2 = vec2(dot(W, ex), dot(W, ey));
      float a = uTime * 0.05; q2 = mat2(cos(a), sin(a), -sin(a), cos(a)) * q2;
      Q = vec3(q2, 0.0) * 1.9;
      colT = s3 / 3.0;
    } else if(uImp == 2){
      // Moebius strip: one side, one edge. A particle that goes round comes back on the "other" side.
      float u = 6.2831853 * fract(fi / Nn + uTime * 0.04);
      float v = (fj / (Nn - 1.0) * 2.0 - 1.0) * 0.42;
      Q = vec3((1.0 + v * cos(u * 0.5)) * cos(u), (1.0 + v * cos(u * 0.5)) * sin(u), v * sin(u * 0.5));
      Q = uShapeRot * (Q + D3 / uRadius * 0.05) * 0.85;
      colT = fi / Nn + fj / Nn * 0.25;
    } else if(uImp == 3){
      // Klein bottle, embedded in 4D (no self-intersection there); tumbles in 4D, projected like the hypersphere.
      float u = 6.2831853 * fract(fi / Nn + uTime * 0.03), v = 6.2831853 * fj / Nn, r = 0.42;
      vec4 k4 = vec4((1.0 + r * cos(v)) * cos(u), (1.0 + r * cos(v)) * sin(u), r * sin(v) * cos(u * 0.5), r * sin(v) * sin(u * 0.5));
      k4 = uRot4 * k4;
      float e4 = uEye4 + 0.4;
      Q = k4.xyz * (e4 / (e4 - k4.w)) * 1.0;
      colT = fi / Nn;
    } else {
      // Boy's surface (Apery's parametrisation): the projective plane immersed in 3D.
      float u = 3.14159265 * fract(fi / Nn + uTime * 0.02), v = 3.14159265 * fj / (Nn - 1.0);
      float Dd = 2.0 - 1.41421356 * sin(3.0 * u) * sin(2.0 * v), cv2 = cos(v) * cos(v);
      Q = vec3((1.41421356 * cos(2.0 * u) * cv2 + cos(u) * sin(2.0 * v)) / Dd,
               (1.41421356 * sin(2.0 * u) * cv2 - sin(u) * sin(2.0 * v)) / Dd,
               3.0 * cv2 / Dd - 1.0);
      Q = uShapeRot * Q * 0.75;
      colT = fi / Nn;
    }
    P = mix(P, Q * uRadius, uImpMix);
    vCol = mix(vCol, uColorPhase + colT, uImpMix);
  }
  // morph targets, continuous morph modes, and the A -> B transition (fx/morph.js)
  float me = 1.0; vMN = vec3(0.0, 0.0, 1.0); vMX = vec2(1.0);
  if(uTgtMix > 0.0){
    vec3 Q = mTarget(uTgt, id, dir, D3);
    P = mix(P, Q*max(0.4, 1.0 + harmonics(uShapeRot*normalize(Q + 1e-3))), uTgtMix);
  }
  if(uMMode > 0) P = mMode(P, id);
  if(uMOn > 0){ P = mBlend(aMA.xyz, P, onSurface, id, me); vCol = mCol(aMA.w, vCol, me, P); }
  vMP = P; vMC = vCol;
  vCol = colorField(vCol, P);   // after the morph capture: the colour field applies to the final position
  vIrid = vec3(1.0); vFres = 0.0; vSpec = 0.0;
  if(uSoap > 0.0){
    // Thin-film interference on the object's own surface, per particle.
    // Surface normal from the deformed orb (finite differences), blended to radial in the 4D modes.
    vec3 ds = normalize(P);
    vec3 t1 = normalize(cross(ds, abs(ds.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), t2 = cross(ds, t1);
    vec3 p0 = ds*surfK(ds), p1 = normalize(ds + 0.03*t1), p2 = normalize(ds + 0.03*t2);
    p1 *= surfK(p1); p2 *= surfK(p2);
    vec3 nrm = normalize(cross(p1 - p0, p2 - p0)); if(dot(nrm, ds) < 0.0) nrm = -nrm;
    nrm = normalize(mix(nrm, ds, max(uHyper, uTess)));
    if(uTgtMix > 0.0) nrm = normalize(mix(nrm, dot(mNrm, mNrm) > 0.5 ? mNrm : ds, uTgtMix));
    if(uMOn > 0) nrm = normalize(mix(aMN, nrm, me) + 1e-4);
    vMN = nrm;
    vec3 V = normalize(vec3(0.0, 0.0, -1777.78) - P);           // toward the template camera
    float cosI = min(abs(dot(nrm, V)), 1.0);              // > 1 by rounding would make a NaN (a white block that never leaves)
    float sinR = sqrt(1.0 - cosI*cosI)/1.33, cosR = sqrt(1.0 - sinR*sinR);
    // film thickness (nm) rides the same noise that moves the particles, drains downward, swells on beats
    vec3 fn = D3/max(uDisp, 1.0);
    float dnm = 470.0 + 330.0*(fn.x + fn.z) + 160.0*(-P.y/uRadius) + 140.0*uBeatV;
    vIrid = 0.5 + 0.5*cos(6.2831853*2.0*1.33*dnm*cosR/vec3(650.0, 510.0, 440.0));
    vFres = 0.04 + 0.96*pow(1.0 - cosI, 5.0);
    vec3 L = normalize(vec3(-0.55, 0.6, -0.75)), Hh = normalize(L + V);
    vSpec = pow(max(dot(nrm, Hh), 0.0), 60.0);
  }
  // camera: the template's (distance = zoom = 1777.78 comp px) by default; it can dolly inside the orb
  vec3 C = uCamRot * P - uCamOff;
  float zc = uCamD + C.z;                                   // depth in front of the lens
  vAng = th;
  if(zc < 6.0){ gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vFade = 0.0; return; }   // behind us
  float k = uFocal / zc;
  vec2 xy = C.xy * k;
  float sizeK = clamp(k, 0.35, 7.0);
  vFade = smoothstep(6.0, 70.0, zc) / mix(1.0, sizeK, 0.6);  // fade at the lens; big near dots don't blow out
  gl_Position = vec4((xy*uScale + uOffset) / (uRes*0.5), 0.0, 1.0);
  gl_PointSize = min(uPt*uScale*sizeK, 64.0);
  float mF = vFade, mS = gl_PointSize;
  if(uPoly > 0.0 && uPStyle > 0.5){   // new polytope styles: size from 4D depth, even line brightness
    gl_PointSize = min(gl_PointSize * polySz, 64.0);
    if(polyLen > 0.0) polyI *= min(1.0, polyLen * k * uScale / max(0.3 * gl_PointSize, 0.5));
    vFade *= polyI;
  } else { polyI = 1.0; polySz = 1.0; }
  if(uMOn > 0){ polyI = mix(aMX.x, polyI, me); polySz = mix(aMX.y, polySz, me); vFade = mF*polyI; gl_PointSize = min(mS*polySz, 64.0); }
  vMX = vec2(polyI, polySz);
}`;
const PARTICLE_FS = `#version 300 es
precision highp float;
uniform float uOpacity, uGain, uFeather, uGlowSphere, uSoap;
in float vCol; in vec3 vIrid; in float vFres; in float vSpec; in float vFade; out vec4 o;
${COLOR_FS_DECL}
void main(){
  vec2 c = gl_PointCoord*2.0-1.0; float r = length(c); if(r > 1.0) discard;
  float a = uGlowSphere > 0.5
    ? exp(-r*r*6.0)*0.9 + (1.0 - smoothstep(0.0, 0.3, r))*0.5      // Glow Sphere: hot core + soft halo
    : 1.0 - smoothstep(1.0 - uFeather, 1.0, r);                   // Sphere: flat disc with feathered edge
  vec3 col = colorFx(pal(vCol), vCol);
  // soap film: the particle's light is filtered by the film at its own spot; edges reflect more
  if(uSoap > 0.5) col = mix(col, vec3(1.0), 0.55) * vIrid * (0.75 + 1.6*vFres) * 1.5 + vSpec*1.6;
  // single dots read as pale tints of the colour; dense areas saturate to the full colour
  col = mix(col, vec3(1.0), 0.12*exp(-r*r*10.0));
  o = vec4(col * a * uOpacity * uGain * vFade, 1.0);
}`;
const FULL_VS = `#version 300 es
out vec2 v; void main(){ vec2 p = vec2(float((gl_VertexID<<1)&2), float(gl_VertexID&2)); v = p; gl_Position = vec4(p*2.0-1.0, 0.0, 1.0); }`;
const TONEMAP = `
uniform float uExposure;
vec3 tm(vec3 c){ float m = max(max(c.r, c.g), c.b) + 1e-5; return c * ((1.0 - exp(-m*uExposure)) / m); } // keeps hue in dense areas`;
const ACCUM_FS = `#version 300 es
precision highp float; in vec2 v; out vec4 o;
uniform sampler2D uScene, uPrev; uniform float uDecay, uZoom, uTwist, uSceneGain; uniform vec2 uCenter;
void main(){
  // previous frame, sampled slightly toward the centre and twisted: trails grow outward (echo tunnel)
  vec2 q = v - uCenter; float cs = cos(uTwist), sn = sin(uTwist);
  vec2 pv = uCenter + mat2(cs, -sn, sn, cs) * q * uZoom;
  o = vec4(texture(uScene, v).rgb*uSceneGain + texture(uPrev, pv).rgb*uDecay, 1.0);
}`;
const BRIGHT_FS = `#version 300 es
precision highp float; in vec2 v; out vec4 o;
uniform sampler2D uTex; uniform float uThr; ${TONEMAP}
void main(){ vec3 c = tm(texture(uTex, v).rgb); float m = max(max(c.r,c.g),c.b); o = vec4(c*smoothstep(uThr-0.15, 1.0, m), 1.0); }`;
const BLUR_FS = `#version 300 es
precision highp float; in vec2 v; out vec4 o;
uniform sampler2D uTex; uniform vec2 uDir;
void main(){ vec3 s = vec3(0.0); float ws = 0.0;
  for(int i=-7;i<=7;i++){ float w = exp(-float(i*i)/20.0); s += texture(uTex, v + uDir*float(i)).rgb*w; ws += w; }
  o = vec4(s/ws, 1.0); }`;
const FINAL_FS = `#version 300 es
precision highp float; in vec2 v; out vec4 o;
uniform sampler2D uAcc, uGlow; uniform vec3 uTint; uniform float uGlowI, uTime; uniform vec2 uRes, uCenter; ${TONEMAP}
uniform float uSplit, uZoomB, uKal, uCrt, uEth; uniform float uBeat, uLoud, uFt, uOrbR;
${NOISE}
${GRADE_FS}
#ifdef DIRECTOR
${DIRECTOR_GLSL}
#endif
vec3 look(vec2 uv){
  vec3 g = texture(uGlow, uv).rgb;
  vec3 col = max(tm(texture(uAcc, uv).rgb), g*uGlowI);
  return min(col + g*uGlowI*0.35, vec3(1.0));
}
vec2 kaleido(vec2 uv){
  float asp = uRes.x/uRes.y; vec2 q = (uv - uCenter)*vec2(asp, 1.0);
  float r = length(q), a = atan(q.y, q.x) + uFt*0.12, seg = 6.2831853/6.0;
  a = abs(mod(a, seg) - seg*0.5);
  return uCenter + vec2(cos(a), sin(a))*r/vec2(asp, 1.0);
}
vec3 lookS(vec2 uv){                               // RGB split (if on), pushed out on beats
  if(uSplit < 0.5) return look(uv);
  vec2 dd = (uv - uCenter)*(0.006 + uBeat*0.025 + uLoud*0.01);
  return vec3(look(uv + dd).r, look(uv).g, look(uv - dd).b);
}
void main(){
  // 1. warps
  vec2 uv = v;
#ifdef DIRECTOR
  uv = dirWarp(uv, uCenter, uRes);
#endif
  if(uKal > 0.5) uv = kaleido(uv);
  if(uCrt > 0.5){ vec2 c0 = uv - 0.5; uv = 0.5 + c0*(0.96 + 0.12*dot(c0, c0)); }
  // 2. sampling: plain / split, optionally smeared by the beat zoom
  vec3 col;
  if(uZoomB > 0.5){
    float amt = 0.02 + uBeat*0.16 + uLoud*0.04; col = vec3(0.0);
    for(int i = 0; i < 12; i++) col += lookS(uCenter + (uv - uCenter)*(1.0 - amt*float(i)/12.0));
    col = min(col/12.0*1.25, vec3(1.0));
  } else col = lookS(uv);
  // 3. ethereal: screen-blended wide bloom + soft haze
  if(uEth > 0.5){
    vec3 g = texture(uGlow, uv).rgb*uGlowI, g2 = vec3(0.0);
    for(int i = 0; i < 8; i++){ float a = float(i)*0.785 + uFt*0.05; g2 += texture(uGlow, uv + vec2(cos(a)*uRes.y/uRes.x, sin(a))*0.035).rgb; }
    g2 *= uGlowI/8.0;
    col = 1.0 - (1.0 - col)*(1.0 - g*0.6)*(1.0 - g2*0.9);
    col = mix(col, vec3(dot(col, vec3(0.333))), 0.12) + g2*0.08;
  }
  // 4. CRT: scanlines + RGB mask
  if(uCrt > 0.5){
    col *= 0.78 + 0.22*sin(v.y*uRes.y*1.5708);
    float m = mod(floor(v.x*uRes.x), 3.0);
    col *= vec3(m == 0.0 ? 1.1 : 0.9, m == 1.0 ? 1.1 : 0.9, m == 2.0 ? 1.1 : 0.9);
    if(uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) col = vec3(0.0);
  }
  col = grade(col);
  vec2 q = (v - uCenter)*vec2(uRes.x/uRes.y, 1.0); float d = length(q);
  vec3 bg = vec3(0.010, 0.010, 0.020) + uTint*0.06*smoothstep(0.8, 0.05, d);
  col = min(bg + col, vec3(1.0));
  col *= smoothstep(1.45, 0.45, length((v-0.5)*vec2(uRes.x/uRes.y, 1.0)));
#ifdef DIRECTOR
  col = dirGrade(col, v, uCenter, uRes);
#endif
  col += (fract(sin(dot(v*uRes + uTime, vec2(12.9898, 78.233)))*43758.5453) - 0.5)*0.02;
  o = vec4(col, 1.0);
}`;

function program(gl, vsSrc, fsSrc) {
  const mk = (t, s) => { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh)); return sh; };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vsSrc)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fsSrc)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const cache = {};
  p.u = n => (n in cache) ? cache[n] : (cache[n] = gl.getUniformLocation(p, n));
  return p;
}
function target(gl, floatOK, w, h) {
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  if (floatOK) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, val);
  const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  return { tex, fb, w, h };
}
function rot4(a, b, c) { // rotations in the xw, yw and zw planes, multiplied together (4x4, flat)
  const plane = (i, j, t) => { const m = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], co = Math.cos(t), si = Math.sin(t);
    m[i*4+i] = co; m[i*4+j] = -si; m[j*4+i] = si; m[j*4+j] = co; return m; };
  const mul = (A, B) => { const o = new Array(16).fill(0);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[i*4+j] += A[i*4+k] * B[k*4+j]; return o; };
  return mul(mul(plane(0, 3, a), plane(1, 3, b)), plane(2, 3, c));
}

/* Regular 4D polytopes as edge lists (unit circumradius). Edges = vertex pairs at the minimum distance. */
const PHI = (1 + Math.sqrt(5)) / 2;
const norm = v => { const n = Math.hypot(...v); return v.map(x => x / n); };
function perms4() { const out = []; const rec = (a, rest) => rest.length ? rest.forEach((x, i) => rec([...a, x], rest.filter((_, j) => j !== i))) : out.push(a); rec([], [0, 1, 2, 3]); return out; }
const parity = p => { let c = 0; for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) if (p[i] > p[j]) c++; return c % 2; };
function signed(v) { // every sign combination of the nonzero entries
  let out = [[]];
  for (const x of v) out = out.flatMap(o => x === 0 ? [[...o, 0]] : [[...o, x], [...o, -x]]);
  return out;
}
function uniq(vs) { const m = new Map(); for (const v of vs) m.set(v.map(x => x.toFixed(6)).join(","), v); return [...m.values()]; }
function allPerms(v, evenOnly) { return perms4().filter(p => !evenOnly || parity(p) === 0).map(p => p.map(i => v[i])); }

function cell5() {
  const B = [], raw = [];                       // orthonormal basis of the sum-zero hyperplane in R^5
  for (let i = 0; i < 4; i++) { let v = [0, 0, 0, 0, 0]; v[i] = 1; v[i + 1] = -1;
    for (const b of B) { const d = v.reduce((a, x, k) => a + x * b[k], 0); v = v.map((x, k) => x - d * b[k]); } B.push(norm(v)); }
  for (let i = 0; i < 5; i++) { const e = [0, 0, 0, 0, 0].map((_, k) => (k === i ? 1 : 0) - 0.2); raw.push(B.map(b => b.reduce((a, x, k) => a + x * e[k], 0))); }
  return raw;
}
const cell16 = () => [0, 1, 2, 3].flatMap(i => [1, -1].map(s => { const v = [0, 0, 0, 0]; v[i] = s; return v; }));
const cell24 = () => uniq(allPerms([1, 1, 0, 0], false).flatMap(signed));
const cell600 = () => uniq([
  ...allPerms([1, 0, 0, 0], false).flatMap(signed),
  ...signed([0.5, 0.5, 0.5, 0.5]),
  ...allPerms([PHI / 2, 0.5, 1 / (2 * PHI), 0], true).flatMap(signed),
]);
function edgesOf(V) {
  V = V.map(norm);
  let min = Infinity;
  for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) { const d = Math.hypot(...V[i].map((x, k) => x - V[j][k])); if (d > 1e-6 && d < min) min = d; }
  const E = [];
  for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) if (Math.abs(Math.hypot(...V[i].map((x, k) => x - V[j][k])) - min) < 1e-4) E.push([i, j]);
  return { V, E };
}
function cell120() {                            // dual of the 600-cell: centres of its 600 tetrahedra
  const { V, E } = edgesOf(cell600());
  const adj = V.map(() => new Set()); for (const [a, b] of E) { adj[a].add(b); adj[b].add(a); }
  const C = [];
  for (const [i, j] of E) {
    const common = [...adj[i]].filter(k => adj[j].has(k) && k > j);
    for (const k of common) for (const l of common) if (l > k && adj[k].has(l)) C.push([i, j, k, l].map(x => V[x]).reduce((s, v) => s.map((x, q) => x + v[q] / 4), [0, 0, 0, 0]));
  }
  return C;
}
const POLYTOPES = {
  "5-cell": () => edgesOf(cell5()), "16-cell": () => edgesOf(cell16()), "24-cell": () => edgesOf(cell24()),
  "600-cell": () => edgesOf(cell600()), "120-cell": () => edgesOf(cell120()),
  "8-cell": () => edgesOf(signed([0.5, 0.5, 0.5, 0.5])),
};

export function createRing(canvas, audio) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
  if (!gl) throw new Error("WebGL2 is not available");
  const floatOK = !!gl.getExtension("EXT_color_buffer_float");
  const P = {
    particles: program(gl, PARTICLE_VS, PARTICLE_FS), accum: program(gl, FULL_VS, ACCUM_FS),
    bright: program(gl, FULL_VS, BRIGHT_FS), blur: program(gl, FULL_VS, BLUR_FS), final: program(gl, FULL_VS, FINAL_FS),
  };
  gl.bindVertexArray(gl.createVertexArray());
  const M = createMorph(gl, P.particles, POLYTOPES);   // re-links the particle program with transform feedback
  // polytope edges live in a 1-pixel-tall float texture: texel 2e = start, 2e+1 = end (4D)
  const edgeTex = gl.createTexture(); let polyName = null, polyE = 1, polyV = 1;
  function loadPolytope(name) {
    const { V, E } = POLYTOPES[name]();
    const data = new Float32Array(E.length * 8);
    E.forEach(([a, b], i) => { data.set(V[a], i * 8); data.set(V[b], i * 8 + 4); });
    gl.bindTexture(gl.TEXTURE_2D, edgeTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, E.length * 2, 1, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    polyName = name; polyE = E.length; polyV = V.length;
  }
  loadPolytope("5-cell");   // something valid bound from the start
  M.liveEdgeTex = edgeTex;

  let W = 2, H = 2, T = {};
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.round(canvas.clientWidth * dpr)), h = Math.max(2, Math.round(canvas.clientHeight * dpr));
    if (w === W && h === H && T.scene) return;
    W = w; H = h; canvas.width = W; canvas.height = H;
    for (const t of Object.values(T)) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    const hw = Math.max(1, W >> 1), hh = Math.max(1, H >> 1), mk = (a, b) => target(gl, floatOK, a, b);
    T = { scene: mk(W, H), accA: mk(W, H), accB: mk(W, H), bright: mk(hw, hh), blurA: mk(hw, hh), blurB: mk(hw, hh) };
  }
  new ResizeObserver(resize).observe(canvas); resize();
  function full(prog, dst, binds) {
    gl.useProgram(prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fb : null);
    gl.viewport(0, 0, dst ? dst.w : W, dst ? dst.h : H);
    binds.forEach(([name, tex], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(prog.u(name), i); });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  const fxr = createFx(gl, { program, target: (w, h) => target(gl, floatOK, w, h), full });

  /* ----- look state ----- */
  const cfg = { era: "2015", color: "Cyan", secondColor: "none", space: "sphere", shape: "Circle", morph: "off", particles: 250, shaders: new Set(), motionBlur: false, shiftOnDrops: false, camera: "outside", cameraFx: new Set() };
  Object.assign(cfg, MORPH_DEFAULTS);
  let shapeA = 0, shapeB = 0, shapeT = 1;
  Object.assign(cfg, { colors: null, accent: null, colorBy: "flow", colorFx: new Set() }); const colorDir = createColorDirector(); let grade = null;
  function setLook(l) {
    const ok = (k, v) => LOOK_OPTIONS[k].includes(v);
    if (ok("era", l.era)) cfg.era = l.era;
    if (ok("color", l.color)) cfg.color = l.color;
    if (l.secondColor === undefined || ok("secondColor", l.secondColor)) cfg.secondColor = l.secondColor || "none";
    if (ok("space", l.space)) cfg.space = l.space;
    if (ok("shape", l.shape) && l.shape !== cfg.shape) { cfg.shape = l.shape; shapeA = shapeB; shapeB = SHAPES[l.shape]; shapeT = 0; }
    if (ok("morph", l.morph)) cfg.morph = l.morph;
    if (ok("particles", l.particles)) cfg.particles = l.particles;
    if (Array.isArray(l.shaders)) cfg.shaders = new Set(l.shaders.map(k => SHADER_MIGRATE[k] || k).filter(k => LOOK_OPTIONS.shaders.includes(k)));
    if (typeof l.motionBlur === "boolean") cfg.motionBlur = l.motionBlur;
    if (typeof l.shiftOnDrops === "boolean") cfg.shiftOnDrops = l.shiftOnDrops;
    cfg.camera = ok("camera", l.camera) ? l.camera : "outside";
    fxr.setLook(l);
    polyLook(cfg, l);
    cfg.colors = Array.isArray(l.colors) && l.colors.length ? l.colors.filter(c => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 6) : null;
    cfg.accent = /^#[0-9a-f]{6}$/i.test(l.accent || "") ? l.accent : null;
    cfg.colorBy = ok("colorBy", l.colorBy) ? l.colorBy : "flow"; cfg.colorFx = new Set((Array.isArray(l.colorFx) ? l.colorFx : []).filter(k => COLOR_FX.includes(k)));
    cfg.cameraFx = new Set(Array.isArray(l.cameraFx) ? l.cameraFx.filter(k => CAMERA_FX.includes(k)) : []);
    M.setLook(l, cfg);
    cfg.tune = cleanTune(l.tune);
    lyr3.setStyle(l.lyrics);
  }
  const getLook = () => ({ ...cfg, shaders: [...cfg.shaders], colorFx: [...cfg.colorFx], cameraFx: [...cfg.cameraFx], ...fxr.getLook() });

  const dirFx = createDirectorFx();

  /* ----- audio react ----- */
  let freq = null;
  const lv = { mid: 0, bass: 0, loud: 0, loudSlow: 0, bassSlow: 0 };
  const BANDS = Array.from({ length: 8 }, (_, k) => [60 * Math.pow(8000 / 60, k / 8), 60 * Math.pow(8000 / 60, (k + 1) / 8)]);
  const bandLv = new Float32Array(8);
  function readAudio() {
    const an = audio.analyser(), on = !!an && audio.playing();
    let mid = 0, bass = 0, loud = 0;
    const band = (f0, f1) => {
      const bin = an.context.sampleRate / an.fftSize; let s = 0, n = 0;
      for (let b = Math.max(1, Math.floor(f0 / bin)); b <= Math.ceil(f1 / bin); b++) { s += freq[b]; n++; }
      return n ? s / n / 255 : 0;
    };
    if (on) {
      if (!freq || freq.length !== an.frequencyBinCount) freq = new Uint8Array(an.frequencyBinCount);
      an.getByteFrequencyData(freq);
      mid = band(700, 1400); bass = band(30, 90); loud = band(40, 8000);
    }
    const follow = (k, v) => { lv[k] += (v - lv[k]) * (v > lv[k] ? 0.55 : 0.15); };
    follow("mid", mid); follow("bass", bass); follow("loud", loud);
    for (let k = 0; k < 8; k++) { const v = on ? band(BANDS[k][0], BANDS[k][1]) : 0; bandLv[k] += (v - bandLv[k]) * (v > bandLv[k] ? 0.35 : 0.08); }
    lv.bassSlow += (lv.bass - lv.bassSlow) * 0.05;
    lv.loudSlow += (lv.loud - lv.loudSlow) * 0.004;
  }

  /* ----- frame ----- */
  let flow = 0, evo = 0, hyper = 0, tess = 0, polyMix = 0, impMix = 0, impCode = 1, hueShift = 0, accFlip = false;
  let beat = 0, beatCool = 0, colorPhase = 0, colorTarget = 0, paused = false, last = performance.now();
  let dive = 0, diveVel = 0, snapNext = false;   // snap: jump straight to the target camera / space
  // tempo + energy tracking for the camera: it should follow the song, not a timer
  let lastBeatT = -1, period = 60 / 128, phase = 0, camYaw = 0;
  const intervals = [];
  const rig = createCameraRig();   // camera moves + effect layers beyond outside/inside/dive (fx/camera.js)
  let rigWas = false;
  let eFast = 0, eHi = 0.3, eLo = 0.1;
  const lyr3 = createLyrics3D(gl, program);
  const live = { pal: null, orbR: 0.3, loud: 0, bass: 0, beat: 0, cx: 0.5, cy: 0.5 };
  const cam = { cx: 0.5, cy: 0.5 };   // for overlays (lyrics): the live palette, orb size, levels
  // infinite tesseract: accumulated 4D orientation (row-major). Flying = rotating in the (forward, w) plane.
  let M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], m4Frames = 0;
  const polyFrame = createPoly();
  const mul4 = (A, B) => { const o = new Array(16).fill(0); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[i * 4 + j] += A[i * 4 + k] * B[k * 4 + j]; return o; };
  function flyStep(d, th) {   // R u = cos u - sin w (u = forward): the cell ahead slides toward the centre
    const c = Math.cos(th), s = Math.sin(th), u = [d[0], d[1], d[2], 0], w = [0, 0, 0, 1], R = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) R[i * 4 + j] += (c - 1) * (u[i] * u[j] + w[i] * w[j]) + s * (u[i] * w[j] - w[i] * u[j]);
    return R;
  }
  function orthonormalize(M) {   // Gram-Schmidt on rows, so float drift never skews the tesseract
    const r = [0, 1, 2, 3].map(i => M.slice(i * 4, i * 4 + 4));
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < i; j++) { const d = r[i].reduce((a, x, k) => a + x * r[j][k], 0); r[i] = r[i].map((x, k) => x - d * r[j][k]); }
      const n = Math.hypot(...r[i]); r[i] = r[i].map(x => x / n);
    }
    return r.flat();
  }   // 0 = template camera outside the orb, 1 = at the centre
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000); last = now; const t = now / 1000;
    if (paused || canvas.clientWidth < 4) return;
    resize();
    const inf = cfg.space === "infinite";
    const era = ERAS[cfg.era], N = M.count(cfg.particles);
    readAudio();
    const D = dirFx.step(dt, phase, fxr.getLook());
    const TK = k => cfg.tune?.[k] ?? 1;
    const dFlow = dt * 2.4 * lv.loud * D.speedK * TK("speed"); flow += dFlow; evo += dFlow * TK("evolve");   // evolve: how fast the surface churns, without jumps when the dial moves
    beatCool -= dt;
    if (lv.bass - lv.bassSlow > 0.07 && lv.bass > 0.28 && beatCool <= 0) {
      beat = 1; beatCool = 0.2; colorTarget += 0.25;
      // beat tracker: fold the interval into 80-200 BPM, keep the median of the last 8 as the period
      if (lastBeatT > 0) {
        let iv = t - lastBeatT;
        while (iv > 0.75) iv /= 2; while (iv < 0.3) iv *= 2;
        if (t - lastBeatT < 2.5) { intervals.push(iv); if (intervals.length > 8) intervals.shift(); }
        const sorted = [...intervals].sort((a, b) => a - b);
        if (sorted.length >= 3) period += (sorted[sorted.length >> 1] - period) * 0.3;
      }
      lastBeatT = t;
      phase += (Math.round(phase) - phase) * 0.35;   // nudge the beat phase toward the kick we just heard
    }
    beat *= Math.exp(-dt * 7);
    colorPhase += (colorTarget - colorPhase) * Math.min(1, dt * 5);
    shapeT = Math.min(1, shapeT + dt / 1.2);
    const eased = shapeT < 0.5 ? 4 * shapeT ** 3 : 1 - (-2 * shapeT + 2) ** 3 / 2;
    if (cfg.shiftOnDrops && lv.loud > lv.loudSlow * 1.25 && lv.loud > 0.25) hueShift += dt * 70;
    let palette = basePalette(cfg, { PALETTES, COLORS }).map(c => rotateHue(c, hueShift));   // fx/color.js
    const colA = palette[0];
    const fx = cfg.shaders, ethereal = fx.has("ethereal");
    const S = Math.min(W, H) / 720, density = 250 / N;

    const p = P.particles; gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.scene.fb); gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniform1i(p.u("uN"), N);
    gl.uniform1f(p.u("uSoap"), fx.has("soap") ? 1 : 0); gl.uniform1f(p.u("uBeatV"), beat);
    gl.uniform1f(p.u("uTime"), flow % 10000);
    gl.uniform1f(p.u("uDisp"), FORM.displace * (0.22 + 0.75 * lv.mid) * D.dispK * TK("bend"));
    gl.uniform1f(p.u("uRadius"), FORM.radius * TK("size") * (1 + FORM.sizeReact * TK("react") * lv.bass) * D.radiusK);
    gl.uniform1f(p.u("uBand"), 0.05); gl.uniform1f(p.u("uFScale"), 0.0045);
    gl.uniform1f(p.u("uFlowY"), FORM.flowY * 0.25); gl.uniform1f(p.u("uEvo"), FORM.evolution * 0.008 * (cfg.tune?.evolve === undefined ? 1 : (evo % 10000) / Math.max(1e-3, flow % 10000)));
    gl.uniform1f(p.u("uDisperse"), era.disperse ? 14 * (0.2 + lv.bass) : 0);
    gl.uniform1f(p.u("uPt"), (era.glowSphere ? 4.0 : 2.8) * Math.sqrt(density) * (ethereal ? 1.7 : 1) * (inf ? 0.8 : 1));
    gl.uniform1f(p.u("uScale"), S); gl.uniform2f(p.u("uRes"), W, H); gl.uniform2f(p.u("uOffset"), 0, 0);
    gl.uniform1i(p.u("uShapeA"), shapeA); gl.uniform1i(p.u("uShapeB"), shapeB);
    gl.uniform1f(p.u("uShapeT"), eased); gl.uniform1f(p.u("uRot"), shapeB === 0 && shapeA === 0 ? 0 : flow * 0.05);
    gl.uniform3fv(p.u("uPal"), palette.flat()); gl.uniform1f(p.u("uColorPhase"), colorPhase);
    const amt = MORPHS[cfg.morph] * D.morphK, W8 = [0.34, 0.3, 0.24, 0.22, 0.17, 0.15, 0.13, 0.11];
    gl.uniform1fv(p.u("uMorph"), W8.map((w, k) => amt * w * Math.pow(bandLv[k], 1.3) * (k === 0 ? 1 + beat * 0.6 : 1)));
    // ---------- morph: a new space starts a transition (fx/morph.js); the mixers then jump to it ----------
    // st = everything that defines a space; the old one (A) keeps its own polytope style while it morphs away
    const liveState = (space, k) => ({ space, hyper, tess, poly: polyMix, polyName, polyE, polyV, imp: impMix, impCode, tgt: M.tgtMix, tgtCode: M.tgtCode, tgtName: M.tgtName,
      pcfg: { space, projection: cfg.projection, polySpin: cfg.polySpin, polyColor: cfg.polyColor, polyPeel: cfg.polyPeel, polyNodes: cfg.polyNodes, polyPulse: cfg.polyPulse },
      polyK: k, gain: (IMPOSSIBLE[space] ? [1, 0.22, 0.9, 0.4, 0.5][IMPOSSIBLE[space]] : 1) * M.gainOf(space) });
    const mFrom = { ...liveState(M.space), pcfg: M.lastPoly || liveState(M.space).pcfg };
    const mStart = M.begin(cfg, mFrom, snapNext || inf || M.space === "infinite", period);
    M.mix(cfg.space, dt, snapNext || mStart);
    if (mStart) { hyper = +(cfg.space === "hypersphere"); tess = +(cfg.space === "tesseract"); polyMix = +POLY_NAMES.includes(cfg.space); impMix = +!!IMPOSSIBLE[cfg.space]; }
    hyper += ((cfg.space === "hypersphere" ? 1 : 0) - hyper) * (snapNext ? 1 : Math.min(1, dt * 1.5));
    tess += ((cfg.space === "tesseract" ? 1 : 0) - tess) * (snapNext ? 1 : Math.min(1, dt * 1.5));
    gl.uniform1f(p.u("uTess"), tess < 0.002 ? 0 : tess); gl.uniform1f(p.u("uHyper"), hyper < 0.002 ? 0 : hyper);
    const isPoly = POLY_NAMES.includes(cfg.space);
    if (isPoly && polyName !== cfg.space) loadPolytope(cfg.space);
    polyMix += ((isPoly ? 1 : 0) - polyMix) * (snapNext ? 1 : Math.min(1, dt * 1.5));
    gl.uniform1f(p.u("uPoly"), polyMix < 0.002 ? 0 : polyMix); gl.uniform1i(p.u("uE"), polyE);
    const isImp = !!IMPOSSIBLE[cfg.space]; if (isImp) impCode = IMPOSSIBLE[cfg.space];
    impMix += ((isImp ? 1 : 0) - impMix) * (snapNext ? 1 : Math.min(1, dt * 1.5));
    gl.uniform1f(p.u("uImpMix"), impMix < 0.002 ? 0 : impMix); gl.uniform1i(p.u("uImp"), impCode);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, edgeTex); gl.uniform1i(p.u("uEdges"), 0);
    if (cfg.space !== "infinite") gl.uniformMatrix4fv(p.u("uRot4"), false, rot4(flow * 0.19, flow * 0.13 + 1.1, flow * 0.16 + 0.4));
    // ---------- camera: one motion layer, the same for every shape and space ----------
    // depth: 0 = outside / still, 1 = fully in. "dive" follows the song's energy against its own recent
    // range (drops pull you in, breakdowns ease you out) plus a breath every 2 beats; a critically damped
    // spring moves it, so nothing snaps. Yaw/pitch accumulate with the tempo, scaled by depth.
    const sounding = lv.loud > 0.03;
    if (sounding) phase += dt / period;
    eFast += (lv.loud - eFast) * Math.min(1, dt / 0.8);
    eHi = Math.max(eFast, eHi - dt * 0.004); eLo = Math.min(eFast, eLo + dt * 0.004);
    const energy = Math.min(1, Math.max(0, (eFast - eLo) / Math.max(0.06, eHi - eLo)));
    const breath = 0.05 * Math.pow(Math.sin(Math.PI * phase / 2), 2);
    const diveTarget = cfg.camera === "inside" ? 1 : cfg.camera === "dive" ? Math.min(1, 0.1 + 0.85 * energy * energy * (3 - 2 * energy) + breath) : 0;
    if (snapNext) { dive = diveTarget; diveVel = 0; }
    else { const k = 5; diveVel += ((diveTarget - dive) * k - diveVel * 2 * Math.sqrt(k)) * dt; dive = Math.min(1, Math.max(0, dive + diveVel * dt)); }
    const ease = dive * dive * (3 - 2 * dive);
    if (sounding) camYaw += dt * (2 * Math.PI / (period * 32)) * ease;     // one turn per 8 bars at full depth
    const yaw = camYaw, pitch = Math.sin(camYaw * 0.7) * 0.35 * ease, cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const rc = CAMERA_MODES.includes(cfg.camera) || cfg.cameraFx.size || rigWas ? rig.update({ dt, t, sounding, snap: snapNext, period, phase, loud: eFast, beat, bands: bandLv,
      mode: cfg.camera, fx: cfg.cameraFx, legacy: { yaw, pitch, camD: 1777.78 * (1 - ease), focal: 1777.78 + (240 - 1777.78) * ease, eye4: 2.2 - 1.12 * ease } }) : null;

    rigWas = !!rc && (CAMERA_MODES.includes(cfg.camera) || rc.fading);   // keep it on while it hands back to a classic camera

    // ---------- spaces read the camera ----------
    gl.uniform1f(p.u("uInf"), inf ? 1 : 0);
    if (!inf) {
      gl.uniform1f(p.u("uCamD"), 1777.78 * (1 - ease));                 // dolly in...
      gl.uniform1f(p.u("uFocal"), 1777.78 + (240 - 1777.78) * ease);     // ...while widening the lens (vertigo)
      gl.uniform1f(p.u("uEye4"), 2.2 - 1.12 * ease);                     // 4D eye skims the hypersphere: it turns inside out
    } else {
      // infinite tesseract: depth is flight speed (one cell per 2 bars at full depth), along where the camera
      // looks. Flying = rotating in the (forward, w) plane, so the cell ahead becomes the centre.
      const fwd = rc ? rc.fwd : [-cp * syw, sp, cp * cyw];
      const dTheta = sounding ? (Math.PI / 2) / (period * 8) * (rc && rc.speed !== null ? rc.speed : ease) * dt : 0;
      if (dTheta) M4 = mul4(flyStep(fwd, dTheta), M4);
      if (++m4Frames % 120 === 0) M4 = orthonormalize(M4);
      const T4 = [0, 1, 2, 3].flatMap(j => [0, 1, 2, 3].map(i => M4[i * 4 + j]));   // to column-major for GL
      gl.uniformMatrix4fv(p.u("uRot4"), false, T4);
      gl.uniform1f(p.u("uFocal"), 300);
    }
    gl.uniformMatrix3fv(p.u("uCamRot"), false, [cyw, sp * syw, -cp * syw, 0, cp, sp, syw, -sp * cyw, cp * cyw]);
    gl.uniform3f(p.u("uCamOff"), 0, 0, 0);
    if (rc) {   // the rig's pose replaces the classic camera (the infinite tesseract keeps its eye at the centre)
      gl.uniformMatrix3fv(p.u("uCamRot"), false, rc.rot);
      if (!inf) { gl.uniform3fv(p.u("uCamOff"), rc.off); gl.uniform1f(p.u("uCamD"), 0); gl.uniform1f(p.u("uFocal"), rc.focal); gl.uniform1f(p.u("uEye4"), rc.eye4); }
      else gl.uniform1f(p.u("uFocal"), 300 * rc.zoom);
    }
    {   // the camera as the world-space effects need it (fx/fx.js: volumetric smoke, effects centred on the orb, lyrics)
      const rot = rc ? rc.rot : [cyw, sp * syw, -cp * syw, 0, cp, sp, syw, -sp * cyw, cp * cyw];
      const off = rc && !inf ? rc.off : [0, 0, 0], camD = inf || rc ? 0 : 1777.78 * (1 - ease);
      const focal = inf ? 300 * (rc ? rc.zoom : 1) : rc ? rc.focal : 1777.78 + (240 - 1777.78) * ease;
      const zc = camD - off[2], seen = inf ? 0 : Math.min(1, Math.max(0, (zc - 60) / 400));   // orb centre in front of the lens?
      const ox = zc > 6 ? 0.5 - off[0] * focal / zc * S / W : 0.5, oy = zc > 6 ? 0.5 - off[1] * focal / zc * S / H : 0.5;
      const tx = 0.5 + (Math.max(-0.2, Math.min(1.2, ox)) - 0.5) * seen, ty = 0.5 + (Math.max(-0.2, Math.min(1.2, oy)) - 0.5) * seen;
      const k = snapNext ? 1 : Math.min(1, dt * 10);                    // glide: no jumps when the orb leaves the frame
      cam.cx += (tx - cam.cx) * k; cam.cy += (ty - cam.cy) * k;
      const zoom = zc > 6 && !inf ? Math.min(4, focal / zc) : 1; cam.zoom = (cam.zoom ?? zoom) + (zoom - (cam.zoom ?? zoom)) * k;   // how big the orb looks
      Object.assign(cam, { rot, off, camD, focal, S, W, H, inf, R: FORM.radius * (cfg.tune?.size ?? 1) });
    }
    const ax = flow * 0.11, ay = flow * 0.07, cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay);
    gl.uniformMatrix3fv(p.u("uShapeRot"), false, [cy, 0, -sy, sx * sy, cx, sx * cy, cx * sy, -sx, cx * cy]);
    M.poly = (st, rot) => {   // polytope uniforms for space A or B, without advancing their clocks (dt 0)
      if (rot) gl.uniformMatrix4fv(p.u("uRot4"), false, rot4(flow * 0.19, flow * 0.13 + 1.1, flow * 0.16 + 0.4));
      const isP = POLY_NAMES.includes(st.space);
      const k = polyFrame(gl, p, st.pcfg, isP, { dt: 0, sounding, energy, period, bass: 0, bassSlow: 0, beat, phase, N, E: st.polyE, V: st.polyV, name: st.polyName });
      return isP ? k : 1;
    };
    const polyK = polyFrame(gl, p, cfg, isPoly, { dt, sounding, energy, period, bass: lv.bass, bassSlow: lv.bassSlow, beat, phase, N, E: polyE, V: polyV, name: polyName });
    // morph pass 1 + uniforms (fx/morph.js); mGain blends brightness A -> B
    const an = audio.analyser(), mGain = M.draw(N * N, liveState(cfg.space, polyK), { dt, dFlow: dt * 2.4 * lv.loud, freq: an && audio.playing() ? freq : null,
      binHz: an ? an.context.sampleRate / an.fftSize : 1, energy, beat, bass: lv.bass, mid: lv.mid, loud: lv.loud, high: (bandLv[6] + bandLv[7]) / 2, phase, period, mode: cfg.morphMode, inf, yaw: camYaw, depth: ease }) * M.gainOf(cfg.space);
    gl.uniform1f(p.u("uOpacity"), era.opacity); gl.uniform1f(p.u("uFeather"), era.feather); gl.uniform1f(p.u("uGlowSphere"), era.glowSphere);
    gl.uniform1f(p.u("uGain"), 2.4 * density * (floatOK ? 1 : 0.6) * (1 + 0.35 * beat) * (ethereal ? 0.7 : 1) * (inf ? 0.6 : 1) * (isPoly ? polyK : 1) * (isImp ? [1, 0.22, 0.9, 0.4, 0.5][impCode] : 1) * mGain);
    grade = colorDir(gl, p, cfg, palette, { dt, beat, energy, period, phase, sounding, loud: lv.loud, colorPhase });   // fx/color.js
    gl.drawArrays(gl.POINTS, 0, N * N);
    M.after();
    lyr3.draw({ dt, playing: audio.playing(), cam, palette: fourStops(palette), W, H, gain: 1.6, lv: { loud: lv.loud, beat } });   // lyrics live in the scene (fx/lyrics.js)
    gl.disable(gl.BLEND);

    const dst = accFlip ? T.accA : T.accB, prev = accFlip ? T.accB : T.accA; accFlip = !accFlip;
    const tunnel = fx.has("tunnel");
    fxr.update({ dt, t, beat, bass: lv.bass, loud: lv.loud, mid: lv.mid, bandLv, phase, period }, fx);
    if (!fxr.accum(fx, dst, prev, T.scene.tex, W, H, lv, cam)) {
    gl.useProgram(P.accum);
    gl.uniform1f(P.accum.u("uDecay"), rc && rc.cut ? 0 : tunnel ? 0.86 : (cfg.motionBlur ? 0.62 : 0));
    gl.uniform1f(P.accum.u("uZoom"), tunnel ? 0.965 - 0.02 * beat : 1);
    gl.uniform1f(P.accum.u("uTwist"), tunnel ? 0.006 + 0.02 * lv.loud : 0);
    gl.uniform1f(P.accum.u("uSceneGain"), tunnel ? 0.45 : 1);
    gl.uniform2f(P.accum.u("uCenter"), cam.cx, cam.cy);
    full(P.accum, dst, [["uScene", T.scene.tex], ["uPrev", prev.tex]]);
    }

    const exposure = 1.1;
    gl.useProgram(P.bright); gl.uniform1f(P.bright.u("uThr"), ethereal ? 0.2 : era.glowThr); gl.uniform1f(P.bright.u("uExposure"), exposure);
    full(P.bright, T.bright, [["uTex", dst.tex]]);
    const stepPx = era.glowR * S / 2 / 10 * (ethereal ? 2.5 : 1);
    gl.useProgram(P.blur);
    gl.uniform2f(P.blur.u("uDir"), stepPx / T.blurA.w, 0); full(P.blur, T.blurA, [["uTex", T.bright.tex]]);
    gl.uniform2f(P.blur.u("uDir"), 0, stepPx / T.blurA.h); full(P.blur, T.blurB, [["uTex", T.blurA.tex]]);
    gl.uniform2f(P.blur.u("uDir"), stepPx * 0.6 / T.blurA.w, 0); full(P.blur, T.blurA, [["uTex", T.blurB.tex]]);
    gl.uniform2f(P.blur.u("uDir"), 0, stepPx * 0.6 / T.blurA.h); full(P.blur, T.blurB, [["uTex", T.blurA.tex]]);

    const f = dirFx.on() ? (P.finalDir ||= program(gl, FULL_VS, directorShader(FINAL_FS))) : P.final; gl.useProgram(f);
    gl.uniform1f(f.u("uExposure"), exposure); gl.uniform1f(f.u("uGlowI"), (ethereal ? 1.3 : era.glowI) * (cfg.tune?.glow ?? 1));
    gl.uniform1f(f.u("uOrbR"), FORM.radius * (1 + FORM.sizeReact * lv.bass) * S / H);
    Object.assign(live, { pal: fourStops(palette), orbR: FORM.radius * (cfg.tune?.size ?? 1) * (1 + FORM.sizeReact * lv.bass) * S / H * (cam.zoom ?? 1), loud: lv.loud, bass: lv.bass, beat, cx: cam.cx, cy: cam.cy });
    gl.uniform1f(f.u("uTime"), t % 1000); gl.uniform2f(f.u("uRes"), W, H); gl.uniform2f(f.u("uCenter"), cam.cx, cam.cy);
    dirFx.setUniforms(gl, f, D);
    gl.uniform3fv(f.u("uTint"), colA);
    for (const [u, k] of [["uSplit", "split"], ["uZoomB", "zoom"], ["uKal", "kaleido"], ["uCrt", "crt"], ["uEth", "ethereal"]]) gl.uniform1f(f.u(u), fx.has(k) ? 1 : 0);
    gl.uniform1f(f.u("uBeat"), beat); gl.uniform1f(f.u("uLoud"), lv.loud); gl.uniform1f(f.u("uFt"), flow);
    applyGrade(gl, f, grade);
    const fxPost = fxr.anyPost(fx);
    full(f, fxPost ? fxr.input(W, H) : null, [["uAcc", dst.tex], ["uGlow", T.blurB.tex]]);
    if (fxPost) fxr.post(fx, T.blurB.tex, fourStops(palette), W, H, FORM.radius * S / H, cam);
    snapNext = false;
  }
  requestAnimationFrame(frame);
  /* morphTo(look name | space | look object, { style, bars }): change look with a one-shot transition (for the
     director, e.g. at drops). The current space re-forms itself with the style. */
  function morphTo(x, o = {}) {
    const l = typeof x === "string" ? (LOOKS[x] ? { ...LOOKS[x] } : { ...getLook(), space: x }) : { ...getLook(), ...x };
    M.once = { style: o.style, bars: o.bars }; if (l.space === cfg.space || l.space === undefined) M.force = true;
    setLook(l);
  }
  return { morphTo, setLook, getLook, setPaused: v => { paused = v; }, snap: () => { snapNext = true; }, setIntensity: fxr.setIntensity, getIntensity: fxr.getIntensity, fxDebug: fxr.debug, tint: () => cfg.color,
    // camera director hooks: setCamera("flythrough", { cut: "bar" | "beat" | true, blend: beats, fx: [...], params })
    setCamera: (mode, o = {}) => { if (Array.isArray(o.fx)) cfg.cameraFx = new Set(o.fx.filter(k => CAMERA_FX.includes(k)));
      if (LOOK_OPTIONS.camera.includes(mode)) { cfg.camera = mode; rig.setMode(mode, o); } },
    cameraCut: (o = {}) => rig.cut(o),          // { at: "beat" (default) | "bar" | "now", mode, params }
    cameraState: () => ({ ...rig.state, period, phase, loud: eFast }), live: () => live,
    // lyrics in the scene: setLyrics(lrcText | null, { time: () => songSeconds } | { at: songSecondsNow })
    setLyrics: (lrc, o) => lyr3.load(lrc, o || {}), lyricCount: () => lyr3.count, ...dirFx.api };
}
export { COLORS, PALETTES };
