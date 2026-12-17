/* Colour for the ring: custom colours, curated OKLCH palettes, colour behaviours, and feel-matched proposals.
   Everything here is driven by look keys (see COLOR_KEYS below). ring.js imports the GLSL snippets and
   the per-frame director; the Palette Lab imports the palettes, the proposer and the feel meter.

   Look keys added by this file (all optional; a look without them renders exactly as before):
     colors:  ["#ff2bd6", "#00e5ff", ...]  1-6 of your own colours. Overrides `color`. One colour + secondColor
              works like a named colour + secondColor. They flow through the particles and step on beats
              like the built-in palettes; era, shiftOnDrops and every colour behaviour apply to them.
     accent:  "#c6ff00"  a hot colour for drops and the "mono" / "flash" behaviours. Default: the
              complement of the most colourful stop.
     colorBy: how colour is spread over the particles
              "flow"   the original: slow noise + angle, stepping on beats (default)
              "height" a gradient from bottom to top (latitude)
              "depth"  near-to-far; in the 4D spaces this is the 4D depth (how blown up the projection is), in "infinite"
                       distance down the corridor. Made for 4D spaces and camera "inside": a sphere seen
                       from outside goes one colour
     colorFx: any of
              "rainbow"  the full colour wheel wraps the rim, pulses on beats, turns one lap every 8 beats and takes
                         over on drops (the palette comes back when the beat stops)
              "barHue"   the whole palette turns 45 degrees of hue every bar
              "flash"    the palette jumps to the accent's side of the colour wheel when a drop hits, then turns back
              "mono"     monochrome (a dim tint of the first colour) with the accent as one hot colour; the
                         accent grows on drops and pulses on beats
              "dynamics" desaturated in breakdowns, full saturation (a little extra) on drops
              "grade"    per-section colour grading (lift/gamma/gain): cool and soft in breakdowns,
                         progressively flatter in builds, warm and punchy on drops
   Named palettes: CURATED (below) are also valid values of `color`. */

export const COLOR_BY = ["flow", "height", "depth"];
export const COLOR_FX = ["rainbow", "barHue", "flash", "mono", "dynamics", "grade"];

/* ---------- OKLCH <-> sRGB (values 0..1, sRGB-encoded like the rest of ring.js) ---------- */
const enc = x => x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
const dec = x => x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
function labToLinear(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
}
/** OKLCH (L 0..1, C ~0..0.37, h degrees) -> sRGB [0..1]^3, chroma reduced until it fits the gamut. */
export function oklch(L, C, h) {
  const hr = h * Math.PI / 180;
  for (let c = C; c >= 0; c -= 0.004) {
    const rgb = labToLinear(L, c * Math.cos(hr), c * Math.sin(hr));
    if (rgb.every(v => v >= -1e-4 && v <= 1.0001)) return rgb.map(v => enc(Math.min(1, Math.max(0, v))));
  }
  return labToLinear(L, 0, 0).map(v => enc(Math.min(1, Math.max(0, v))));
}
export function toOklch([r, g, b]) {
  [r, g, b] = [r, g, b].map(dec);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180 / Math.PI + 360) % 360];
}
export const hexToRgb = h => /^#[0-9a-f]{6}$/i.test(h) ? [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255) : null;
export const rgbToHex = c => "#" + c.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
/** turn hue in OKLCH (keeps lightness, unlike the RGB-axis rotation), sCh scales chroma */
export function okShift(rgb, deg, sCh = 1, dL = 0) { const [L, C, h] = toOklch(rgb); return oklch(Math.min(0.97, Math.max(0, L + dL)), C * sCh, h + deg); }

/* ---------- curated palettes ----------
   Designed in OKLCH for black backgrounds with additive glow. Rules: stops next to each other stay within
   ~80 degrees of hue (two far-apart hues added together go grey/white); lightness 0.55-0.78 with high chroma, so
   every colour keeps at least one RGB channel low and dense areas saturate instead of blowing out to white.
   v2 (after rendering v1 on real songs): v1 kept neighbouring stops within ~80 degrees and read as ONE hue on
   screen (measured hue spread ~0.02 vs 0.65 for the old Glitch hop palette), so v2 spans
   100-200 degrees per palette; pastels (L > 0.8, C < 0.12) washed out to white (38%) and were made deeper.
   "Midnight" is near-monochrome on purpose (made for colorFx "mono"). The accent is used on its own (drops, mono, flash).
   va = [valence, arousal] in -1..1 (Palmer et al. 2013 feel coordinates), tags = genres it was made for. */
const P = (name, stops, accent, va, tags, note) => ({ name, stops, accent, va, tags, note });
export const CURATED_LIST = [
  P("Neon storm",   [[0.55, 0.26, 290], [0.62, 0.28, 328], [0.68, 0.25, 355], [0.78, 0.15, 210]], [0.88, 0.22, 130], [-0.3, 0.9], ["dubstep", "electro house"], "violet to hot pink, acid-green drops"),
  P("Riddim red",   [[0.55, 0.21, 22], [0.66, 0.19, 50], [0.60, 0.25, 345], [0.50, 0.24, 300]], [0.85, 0.15, 200], [-0.6, 1.0], ["dubstep", "hardcore", "dark / industrial"], "crimson to orange, cyan drops"),
  P("Toxic",        [[0.78, 0.22, 135], [0.70, 0.18, 160], [0.74, 0.14, 185], [0.84, 0.20, 120]], [0.62, 0.27, 335], [-0.2, 0.85], ["dubstep", "glitch / idm", "electro"], "acid green to teal, magenta drops"),
  P("Ultraviolet",  [[0.48, 0.24, 275], [0.55, 0.26, 300], [0.65, 0.25, 335], [0.60, 0.17, 240]], [0.70, 0.24, 355], [-0.4, 0.6], ["dubstep", "trap", "dark / industrial"], "deep violet, hot pink drops"),
  P("Melodic sky",  [[0.50, 0.22, 268], [0.62, 0.18, 250], [0.76, 0.14, 215], [0.68, 0.18, 300]], [0.86, 0.15, 85], [0.2, 0.55], ["melodic dubstep"], "classic melodic blue, gold drops"),
  P("Snowfall",     [[0.70, 0.15, 250], [0.78, 0.13, 215], [0.84, 0.12, 190], [0.68, 0.17, 295]], [0.75, 0.17, 350], [0.1, 0.35], ["melodic dubstep", "chill / downtempo"], "ice blue and periwinkle, pink drops"),
  P("Future candy", [[0.66, 0.24, 355], [0.72, 0.18, 30], [0.65, 0.22, 315], [0.70, 0.16, 245]], [0.88, 0.17, 165], [0.7, 0.6], ["future bass", "dance-pop", "j-pop / anime"], "pink, peach, lilac, sky; mint drops"),
  P("Kawaii",       [[0.66, 0.26, 355], [0.72, 0.22, 320], [0.82, 0.17, 85], [0.78, 0.15, 200]], [0.90, 0.18, 100], [0.85, 0.75], ["future bass", "chiptune", "j-pop / anime"], "candy pinks, yellow drops"),
  P("Sunset drive", [[0.58, 0.25, 340], [0.65, 0.22, 10], [0.72, 0.18, 45], [0.80, 0.16, 75]], [0.80, 0.14, 210], [0.3, 0.5], ["synthwave", "disco / nu-disco"], "magenta into orange into gold, cyan drops"),
  P("Outrun",       [[0.50, 0.23, 295], [0.62, 0.27, 335], [0.70, 0.21, 15], [0.80, 0.14, 205]], [0.85, 0.15, 200], [0.1, 0.6], ["synthwave", "electro"], "purple and hot pink, cyan drops"),
  P("Deep ocean",   [[0.45, 0.14, 250], [0.58, 0.13, 215], [0.70, 0.13, 185], [0.50, 0.16, 280]], [0.82, 0.12, 180], [-0.4, -0.6], ["ambient", "neo-classical / piano", "score / cinematic"], "navy to teal, aqua glints"),
  P("Aurora",       [[0.78, 0.18, 150], [0.72, 0.14, 180], [0.62, 0.16, 250], [0.58, 0.20, 300]], [0.72, 0.18, 350], [0.2, -0.3], ["ambient", "chill / downtempo", "trance"], "green, teal, violet like the northern lights"),
  P("Golden hour",  [[0.68, 0.18, 40], [0.78, 0.16, 70], [0.86, 0.15, 100], [0.66, 0.20, 10]], [0.65, 0.18, 300], [0.8, 0.0], ["house", "funk / soul / r&b", "country / folk", "gospel / worship"], "amber and gold, violet drops"),
  P("Inferno",      [[0.55, 0.22, 28], [0.65, 0.21, 42], [0.76, 0.18, 62], [0.86, 0.17, 95]], [0.85, 0.13, 220], [0.0, 1.0], ["hardstyle", "hardcore", "metal", "drumstep"], "red to yellow fire, ice drops"),
  P("Liquid",       [[0.72, 0.14, 205], [0.80, 0.16, 170], [0.86, 0.19, 135], [0.68, 0.15, 240]], [0.75, 0.17, 55], [0.3, 0.8], ["drum & bass", "breaks & garage"], "teal to mint, orange drops"),
  P("Jungle pink",  [[0.64, 0.29, 330], [0.70, 0.24, 355], [0.58, 0.25, 300], [0.78, 0.15, 215]], [0.88, 0.15, 190], [0.2, 0.85], ["drum & bass", "psytrance"], "classic DnB pink, cyan drops"),
  P("Midnight",     [[0.40, 0.06, 255], [0.50, 0.07, 240], [0.60, 0.06, 225], [0.45, 0.05, 270]], [0.62, 0.24, 28], [-0.8, 0.4], ["dark / industrial", "techno", "experimental", "metal"], "steel blue near-mono, one red"),
  P("Dreamscape",   [[0.58, 0.22, 300], [0.66, 0.22, 345], [0.58, 0.19, 270], [0.70, 0.18, 15]], [0.85, 0.13, 180], [0.4, -0.4], ["chill / downtempo", "ballad / vocal", "pop"], "lavender, rose, periwinkle"),
  P("Electric lime", [[0.86, 0.22, 125], [0.90, 0.19, 100], [0.80, 0.15, 175], [0.84, 0.21, 145]], [0.58, 0.26, 300], [0.6, 0.8], ["electro house", "house", "electro", "trance"], "lime and yellow, violet drops"),
  P("Ember",        [[0.45, 0.16, 28], [0.55, 0.16, 45], [0.62, 0.15, 65], [0.42, 0.15, 355]], [0.80, 0.12, 75], [-0.7, -0.2], ["score / cinematic", "ballad / vocal", "prog / post rock"], "embers: dim red and orange"),
  P("Holo",         [[0.80, 0.14, 200], [0.74, 0.16, 270], [0.74, 0.18, 330], [0.86, 0.14, 90]], [0.92, 0.10, 150], [0.7, 0.8], ["future bass", "trance", "dance-pop"], "iridescent cyan, violet, pink, butter"),
  P("Classic cyan", [[0.88, 0.14, 200], [0.80, 0.15, 215], [0.88, 0.14, 200], [0.80, 0.15, 215]], [0.68, 0.27, 330], [0.0, 0.5], ["glitch / idm", "electro house"], "classic cyan with a pink drop accent"),
];
export const CURATED = Object.fromEntries(CURATED_LIST.map(p => [p.name, p]));
const okRgb = s => oklch(s[0], s[1], s[2]);

/* ---------- palette from a look ---------- */
/** stops (sRGB 0..1, 1-6 of them) and accent for a look. NAMED = { PALETTES (0..255 rgb lists), COLORS (hex) } from ring.js */
export function basePalette(cfg, NAMED) {
  let stops;
  const own = Array.isArray(cfg.colors) ? cfg.colors.map(hexToRgb).filter(Boolean).slice(0, 6) : [];
  const second = cfg.secondColor && cfg.secondColor !== "none" ? hexToRgb(NAMED.COLORS[cfg.secondColor]) : null;
  if (own.length) stops = own.length === 1 ? (second ? [own[0], second, own[0], second] : own) : own.length === 2 ? [own[0], own[1], own[0], own[1]] : own;
  else if (CURATED[cfg.color]) stops = CURATED[cfg.color].stops.map(okRgb);
  else if (NAMED.PALETTES[cfg.color]) stops = NAMED.PALETTES[cfg.color].map(c => c.map(v => v / 255));
  else { const a = hexToRgb(NAMED.COLORS[cfg.color] || "#27F1FF"); stops = [a, second || a, a, second || a]; }
  return stops;
}
/** exactly 4 stops, for shaders with a fixed uPal[4] (the post effects in fx/fx.js); a look can have 1-6 */
export const fourStops = stops => stops.length === 4 ? stops : [0, 1, 2, 3].map(i => stops[stops.length > 4 ? Math.round(i * (stops.length - 1) / 3) : i % stops.length]);
export function accentOf(cfg, stops) {
  const a = hexToRgb(cfg.accent || "");
  if (a) return a;
  if (!(cfg.colors && cfg.colors.length) && CURATED[cfg.color]) return okRgb(CURATED[cfg.color].accent);
  const best = stops.map(toOklch).sort((x, y) => y[1] - x[1])[0];       // complement of the most colourful stop
  return oklch(Math.max(0.7, best[0]), Math.max(0.15, best[1]), best[2] + 180);
}
/** CSS background for a swatch of any look (used by the lab and the player's playlist chips) */
export function lookCss(look, NAMED) {
  if (!look) return "#888";
  const stops = basePalette({ secondColor: "none", ...look }, NAMED);
  return stops.length === 1 ? rgbToHex(stops[0]) : `linear-gradient(90deg, ${stops.map(rgbToHex).join(",")})`;
}

/* ---------- GLSL ---------- */
// particle vertex shader: declarations (after the other outs) and a call that may override vCol (before the soap block)
export const COLOR_VS_DECL = `
uniform int uColorBy; uniform float uPalSpan;
out float vCx;
float colorWalk(float x){                                        // 0..1 -> palette position
  float u = clamp(x, 0.0, 1.0) + uColorPhase * 0.5;             // beats walk the gradient back and forth
  return (1.0 - abs(fract(u * 0.5) * 2.0 - 1.0)) * uPalSpan;     // mirrored, so no seam where the palette wraps
}
float colorInfinite(float vc, vec3 C){                            // the "infinite" space has its own early-out path
  vCx = atan(C.y, C.x) * 0.1591549 + 0.5;
  return uColorBy == 2 ? colorWalk(C.z / (uRadius * 3.0)) : vc;
}
float colorField(float vc, vec3 P){
  vec3 Cs = uCamRot * P; vCx = atan(Cs.y, Cs.x) * 0.1591549 + 0.5;   // angle on screen, used by the rainbow
  if(uColorBy == 0) return vc;
  float x;
  if(uColorBy == 1) x = 0.5 + 0.5 * P.y / uRadius + snoise(vec3(P.xz * 0.004, uTime * 0.1)) * 0.06;
  else x = 0.5 + 0.4 * Cs.z / uRadius + 0.6 * (length(P) / uRadius - 0.95);
  return colorWalk(x);
}`;
// particle fragment shader: replaces the 4-stop palette with up to 6 stops plus the per-particle behaviours
export const COLOR_FS_DECL = `
uniform vec3 uPal[6]; uniform int uPalN; uniform vec3 uAccent; uniform float uAccentAmt, uSweep, uSweepAmt;
in float vCx;
vec3 pal(float t){ float x = fract(t)*float(uPalN); int i = int(floor(x)); int j = i + 1 < uPalN ? i + 1 : 0; return mix(uPal[i], uPal[j], smoothstep(0.0, 1.0, fract(x))); }
vec3 rainbow(float h){ return clamp(abs(fract(h + vec3(0.0, 2.0/3.0, 1.0/3.0))*6.0 - 3.0) - 1.0, 0.0, 1.0); }
vec3 colorFx(vec3 col, float vc){
  if(uAccentAmt > 0.0){ float s = abs(fract(vc) * 2.0 - 1.0); col = mix(col, uAccent * 1.5, smoothstep(1.0 - uAccentAmt, 1.0 - uAccentAmt * 0.6, s)); }
  if(uSweepAmt > 0.0){ col = mix(col, rainbow(vCx - uSweep), uSweepAmt); }
  return col;
}`;
// final pass: saturation + lift/gamma/gain, applied to the composited image before the background
export const GRADE_FS = `
uniform float uGradeOn, uSat; uniform vec3 uLift, uGamma, uGain;
vec3 grade(vec3 c){
  if(uGradeOn < 0.5) return c;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, uSat), 0.0);
  c = c * uGain + uLift * (1.0 - c);
  return clamp(pow(max(c, 0.0), uGamma), 0.0, 1.0);
}`;

/* ---------- the per-frame colour director ---------- */
/* Sections from the song's own energy (0..1 against its recent range, from ring.js):
   drop: energy > 0.72 (leaves below 0.5); breakdown: < 0.3; build: in between and rising. */
export function createColorDirector() {
  let prevBeat = 0, sweep = 0, sweepAge = 9, hueBar = 0, hueBarTarget = 0, lastBar = -1, flash = 0, section = "mid", eSlow = 0, accPulse = 0, flashAge = 99;
  let wDrop = 0, wBreak = 0, wBuild = 0;
  return function frame(gl, p, cfg, palette, s) {
    const fx = cfg.colorFx || new Set(), dt = s.dt;
    const beatHit = s.beat > prevBeat + 0.3; prevBeat = s.beat;
    // sections
    const e = s.energy; eSlow += (e - eSlow) * Math.min(1, dt / 2.5);
    const prevSection = section;
    if (section === "drop") { if (e < 0.5) section = e < 0.3 ? "breakdown" : "mid"; }
    else if (e > 0.72 && s.loud > 0.2) section = "drop";
    else section = e < 0.3 ? "breakdown" : (e > eSlow + 0.04 ? "build" : "mid");
    const dropHit = section === "drop" && prevSection !== "drop";
    const k = Math.min(1, dt * 2.5);
    wDrop += ((section === "drop" ? 1 : 0) - wDrop) * k; wBreak += ((section === "breakdown" ? 1 : 0) - wBreak) * k * 0.6;
    wBuild += ((section === "build" ? 1 : 0) - wBuild) * k * 0.6;

    let pal = palette.slice(0, 6), accent = accentOf(cfg, pal);
    if (fx.has("barHue") && s.sounding) {
      const bar = Math.floor(s.phase / 4);
      if (lastBar >= 0 && bar !== lastBar) hueBarTarget += 45;
      lastBar = bar;
    }
    hueBar += (hueBarTarget - hueBar) * Math.min(1, dt * 4);
    flashAge += dt;
    if (fx.has("flash") && dropHit && flashAge > 6) { flash = 1; flashAge = 0; }       // at most one flip per 6 s, so choppy drops don't strobe
    flash *= Math.exp(-dt * 1.4);
    if (hueBar % 360 !== 0 || flash > 0.01) {
      const hot = pal.map(toOklch).sort((x, y) => y[1] - x[1])[0][2], turn = (toOklch(accent)[2] - hot + 540) % 360 - 180;   // towards the accent's hue
      const deg = hueBar + turn * (fx.has("flash") ? Math.min(1, flash * 1.6) : 0);
      pal = pal.map(c => okShift(c, deg)); accent = okShift(accent, hueBar);
    }
    let accentAmt = 0;
    if (fx.has("mono")) {
      const [L, C, h] = toOklch(pal[0]);
      const n = Math.max(pal.length, 4);
      pal = Array.from({ length: n }, (_, i) => oklch(0.24 + 0.12 * Math.abs(Math.sin(i * 1.7)), Math.min(C, 0.07), h));
      if (beatHit) accPulse = 1;
      accPulse *= Math.exp(-dt * 6);
      accentAmt = 0.16 + 0.3 * wDrop + 0.1 * accPulse;
    }
    if (fx.has("rainbow")) { if (beatHit) sweepAge = 0; const d = dt / Math.max(0.3, s.period); sweepAge += d; if (s.sounding) sweep += d / 8 * Math.max(0, 1 - sweepAge / 4); }
    const sweepAmt = fx.has("rainbow") ? (0.4 + 0.55 * wDrop) * Math.max(0, 1 - 0.45 * Math.min(1, sweepAge) - Math.max(0, sweepAge - 1.5) / 2.5) : 0;   // pulses on beats, fullest on drops

    const n = pal.length, flat = new Float32Array(18);
    pal.forEach((c, i) => flat.set(c, i * 3));
    gl.uniform3fv(p.u("uPal"), flat); gl.uniform1i(p.u("uPalN"), n);
    gl.uniform1f(p.u("uColorPhase"), s.colorPhase * 4 / n);        // one stop per beat whatever the count
    gl.uniform1f(p.u("uPalSpan"), n > 1 ? (n - 1) / n : 0);
    gl.uniform1i(p.u("uColorBy"), Math.max(0, COLOR_BY.indexOf(cfg.colorBy || "flow")));
    gl.uniform3fv(p.u("uAccent"), accent); gl.uniform1f(p.u("uAccentAmt"), accentAmt);
    gl.uniform1f(p.u("uSweep"), sweep); gl.uniform1f(p.u("uSweepAmt"), sweepAmt);

    // final-pass grade
    const dyn = fx.has("dynamics"), grd = fx.has("grade");
    const g = { on: dyn || grd, sat: 1, lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1], tint: pal[0] };
    if (dyn) g.sat = 1 + 0.25 * wDrop - 0.42 * wBreak - 0.2 * wBuild;
    if (grd) {
      const mixv = (a, b, c) => [0, 1, 2].map(i => 1 + (a[i] - 1) * wBreak + (b[i] - 1) * wBuild + (c[i] - 1) * wDrop);
      g.gain = mixv([0.82, 0.9, 1.05], [0.95, 0.95, 0.95], [1.12, 1.04, 0.96]);
      g.gamma = mixv([1.15, 1.1, 1.0], [1.05, 1.05, 1.05], [0.88, 0.9, 0.95]);
      g.sat *= 1 - 0.25 * wBreak - 0.35 * wBuild + 0.1 * wDrop;
    }
    g.sat = Math.max(0.45, g.sat);                                 // dynamics + grade together went grey
    g.section = section;
    return g;
  };
}
export function applyGrade(gl, f, g) {
  gl.uniform1f(f.u("uGradeOn"), g && g.on ? 1 : 0);
  if (!g || !g.on) return;
  gl.uniform1f(f.u("uSat"), g.sat); gl.uniform3fv(f.u("uLift"), g.lift); gl.uniform3fv(f.u("uGamma"), g.gamma); gl.uniform3fv(f.u("uGain"), g.gain);
}

/* ---------- feel: tags + moods (+ audio) -> valence/arousal -> palettes ----------
   Palmer et al. 2013 (PNAS): faster/major music -> more saturated, lighter, yellower colours; slower/minor ->
   desaturated, darker, bluer; angry -> darker and redder. Whiteford et al. 2018: the two factors are arousal
   (saturation, lightness) and valence (blue/violet <-> yellow/orange). Numbers below are hand-set priors. */
export const TAG_VA = {
  "dubstep": [-0.35, 0.9], "drum & bass": [0.1, 0.85], "electro house": [0.3, 0.8], "electro": [0.2, 0.7], "house": [0.5, 0.55],
  "progressive house": [0.45, 0.5], "dance-pop": [0.65, 0.6], "trance": [0.4, 0.7], "psytrance": [0.0, 0.8], "hardstyle": [-0.1, 1.0],
  "hardcore": [-0.2, 1.0], "glitch / idm": [0.0, 0.6], "breaks & garage": [0.2, 0.6], "techno": [-0.2, 0.6], "chiptune": [0.7, 0.7],
  "synthwave": [0.1, 0.35], "disco / nu-disco": [0.8, 0.6], "ambient": [0.0, -0.8], "dark / industrial": [-0.8, 0.5],
  "chill / downtempo": [0.3, -0.5], "experimental": [-0.2, 0.0], "trap": [-0.3, 0.6], "hip hop": [0.0, 0.4],
  "score / cinematic": [-0.1, 0.2], "soundtrack": [0.0, 0.0], "neo-classical / piano": [-0.2, -0.6], "orchestral": [0.1, 0.3],
  "pop": [0.7, 0.5], "j-pop / anime": [0.8, 0.7], "ballad / vocal": [-0.2, -0.4], "rock": [0.0, 0.7], "prog / post rock": [-0.1, 0.3],
  "metal": [-0.6, 0.95], "punk / emo": [-0.3, 0.8], "jazz": [0.4, 0.0], "funk / soul / r&b": [0.7, 0.4], "gospel / worship": [0.6, 0.1],
  "country / folk": [0.4, -0.1], "latin / world": [0.7, 0.6], "reggae": [0.6, 0.0], "future bass": [0.6, 0.6], "melodic dubstep": [0.15, 0.6],
};
export const MOOD_VA = {
  energetic: [0.15, 1.0], aggressive: [-0.7, 0.9], sad: [-1.0, -0.5], romantic: [0.5, -0.3], happy: [1.0, 0.3], dark: [-0.9, 0.1],
  playful: [0.8, 0.4], epic: [0.1, 0.7], calm: [0.2, -1.0], dreamy: [0.3, -0.6], euphoric: [0.9, 0.8], mysterious: [-0.5, -0.3],
};
const clamp1 = x => Math.max(-1, Math.min(1, x));
/** tags: [[tag, score], ...]; moods: [[mood, z], ...] (CLAP z-scores, noisy); audio (optional):
    {energy 0..1, brightness 0..1 (spectral centroid, normalised), mode -1 minor..+1 major, bpm} -> {v, a, why[]} */
export function feelOf(tags = [], moods = [], audio = null) {
  let sv = 0, sa = 0, sw = 0; const why = [];
  for (const [t, s] of tags) if (TAG_VA[t]) { sv += TAG_VA[t][0] * s; sa += TAG_VA[t][1] * s; sw += s; }
  let v = sw ? sv / sw : 0, a = sw ? sa / sw : 0.3;
  if (tags.length) why.push(`tags ${tags.slice(0, 3).map(t => t[0]).join(", ")}`);
  let mv = 0, ma = 0, mw = 0;
  for (const [m, z] of moods) if (MOOD_VA[m]) { const w = Math.min(Math.max(z, 0), 3) / 3; mv += MOOD_VA[m][0] * w; ma += MOOD_VA[m][1] * w; mw += w; }
  if (mw) { const conf = Math.min(1, mw / 1.5) * 0.45; v = v * (1 - conf) + (mv / mw) * conf; a = a * (1 - conf) + (ma / mw) * conf; why.push(`feels ${moods.map(m => m[0]).join(", ")}`); }
  if (audio) {
    if (audio.energy != null) { a = a * 0.7 + (audio.energy * 2 - 1) * 0.3; }
    if (audio.mode != null) { v += 0.25 * audio.mode; why.push(audio.mode > 0.15 ? "sounds major" : audio.mode < -0.15 ? "sounds minor" : "mode unclear"); }
    if (audio.brightness != null) { v += 0.1 * (audio.brightness * 2 - 1); a += 0.1 * (audio.brightness * 2 - 1); }
    if (audio.bpm) a += Math.max(-0.15, Math.min(0.15, (audio.bpm - 120) / 200));
  }
  return { v: clamp1(v), a: clamp1(a), why };
}
// hue by direction in the valence/arousal plane: +V yellow-orange, +A hot red-magenta, -V blue-violet, -A teal
const HUE_ANCHORS = [[0, 75], [90, 0], [180, -85], [270, -160], [360, -285]];
export function hueOfFeel(v, a) {
  const th = (Math.atan2(a, v) * 180 / Math.PI + 360) % 360;
  for (let i = 0; i < 4; i++) { const [t0, h0] = HUE_ANCHORS[i], [t1, h1] = HUE_ANCHORS[i + 1];
    if (th <= t1) return ((h0 + (h1 - h0) * (th - t0) / (t1 - t0)) % 360 + 360) % 360; }
  return 75;
}
const HUE_WORDS = [[15, "Crimson"], [40, "Ember"], [70, "Amber"], [105, "Gold"], [140, "Lime"], [170, "Jade"], [200, "Aqua"], [230, "Azure"], [265, "Cobalt"], [290, "Indigo"], [315, "Violet"], [340, "Magenta"], [360, "Rose"]];
const hueWord = h => HUE_WORDS.find(([x]) => h <= x)[1];
/** a Palmer-style palette straight from valence/arousal */
export function palmerPalette(v, a, bold = 0) {
  const a01 = (a + 1) / 2, h = hueOfFeel(v, a);
  const C = 0.09 + 0.15 * a01 + 0.04 * bold, L = Math.max(0.5, Math.min(0.8, 0.56 + 0.1 * a01 + 0.07 * v - 0.04 * bold));
  const spread = 25 + 35 * a01;                       // v2: wider, so it flows as several colours (v1 read as one hue)
  const stops = [[L - 0.06, C, h - spread], [L, C * 1.05, h - spread / 3], [L + 0.07, C * 0.9, h + spread / 3], [L - 0.02, C, h + spread]];
  const accent = [Math.max(0.72, L + 0.1), Math.max(0.14, C), h + 180];
  return { stops, accent, hue: h };
}
const feelFx = (v, a) => a > 0.55 ? (v < -0.1 ? ["flash", "dynamics"] : ["flash", "grade"]) : a > 0.1 ? ["dynamics"] : ["grade"];
/** Three named candidate colour sets for a song. Each: {name, colors[hex], accent hex, colorFx[], why} */
export function proposeColors(tags = [], moods = [], audio = null) {
  const f = feelOf(tags, moods, audio), out = [];
  const pp = palmerPalette(f.v, f.a);
  const feelWord = f.a > 0.5 ? (f.v < -0.1 ? "rage" : f.v > 0.35 ? "rush" : "surge") : f.a < -0.2 ? (f.v < -0.1 ? "dusk" : "drift") : (f.v < -0.1 ? "haze" : "glow");
  out.push({ name: `${hueWord(pp.hue)} ${feelWord}`, colors: pp.stops.map(s => rgbToHex(okRgb(s))), accent: rgbToHex(okRgb(pp.accent)),
    colorFx: feelFx(f.v, f.a), why: `Made for this feel: ${f.v > 0.25 ? "bright" : f.v < -0.25 ? "dark" : "in between"}, ${f.a > 0.5 ? "high energy" : f.a < -0.2 ? "calm" : "medium energy"} (${f.why.join("; ")})`, feel: f });
  const tagW = Object.fromEntries(tags.map(([t, s]) => [t, s]));
  const scored = CURATED_LIST.map(p => {
    const dist = Math.hypot(p.va[0] - f.v, p.va[1] - f.a);
    const aff = p.tags.reduce((s, t) => s + (tagW[t] || 0), 0);
    return { p, score: -dist + 0.6 * Math.min(1, aff), dist, aff };
  }).sort((x, y) => y.score - x.score);
  const hueOf = p => toOklch(okRgb(p.stops[1]))[2];
  const first = scored[0], hd = (x, y) => Math.abs(((x - y) % 360 + 540) % 360 - 180);
  const second = scored.slice(1).find(s => hd(hueOf(s.p), hueOf(first.p)) > 60 && hd(hueOf(s.p), pp.hue) > 40) || scored[1];
  for (const [s, lab] of [[first, "closest curated"], [second, "contrasting curated"]])
    out.push({ name: s.p.name, colors: s.p.stops.map(x => rgbToHex(okRgb(x))), accent: rgbToHex(okRgb(s.p.accent)), colorFx: feelFx(s.p.va[0], s.p.va[1]),
      why: `${lab}: ${s.p.note}${s.aff ? `; made for ${s.p.tags.filter(t => tagW[t]).join(", ")}` : ""}`, curated: s.p.name });
  return out;
}

/* ---------- live audio feel (for the lab; cheap enough for every frame) ----------
   Averages over the song: energy, spectral brightness (centroid) and a rough major/minor guess from a
   chroma vector matched against Krumhansl-Kessler key profiles. With a 4096-point FFT the pitch resolution
   is only good above ~200 Hz, so treat `mode` as a hint (confidence in `modeConf`). */
const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function corr(x, y) { const mx = x.reduce((a, b) => a + b) / 12, my = y.reduce((a, b) => a + b) / 12; let s = 0, sx = 0, sy = 0;
  for (let i = 0; i < 12; i++) { s += (x[i] - mx) * (y[i] - my); sx += (x[i] - mx) ** 2; sy += (y[i] - my) ** 2; } return s / Math.sqrt(sx * sy + 1e-12); }
export function createFeelMeter() {
  let n = 0, eSum = 0, cSum = 0, buf = null; const chroma = new Float64Array(12);
  return {
    reset() { n = 0; eSum = 0; cSum = 0; chroma.fill(0); },
    push(an) {
      if (!an) return;
      if (!buf || buf.length !== an.frequencyBinCount) buf = new Uint8Array(an.frequencyBinCount);
      an.getByteFrequencyData(buf);
      const bin = an.context.sampleRate / an.fftSize; let tot = 0, cen = 0, cnt = 0;
      for (let b = 2; b < buf.length && b * bin < 12000; b++) { const m = buf[b] / 255; tot += m; cen += m * b * bin; cnt++;
        const f = b * bin; if (f > 180 && f < 4200) { const pc = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12 + 9) % 12; chroma[pc] += m * m; } }
      if (tot < 1) return;                                       // silence
      n++; eSum += tot / cnt; cSum += cen / tot;
    },
    read() {
      if (n < 30) return null;
      let best = { r: -2 }, bestMin = { r: -2 };
      for (let k = 0; k < 12; k++) {
        const rot = p => Array.from({ length: 12 }, (_, i) => p[(i - k + 12) % 12]);
        const rM = corr([...chroma], rot(KK_MAJ)), rm = corr([...chroma], rot(KK_MIN));
        if (rM > best.r) best = { r: rM, k }; if (rm > bestMin.r) bestMin = { r: rm, k };
      }
      const d = best.r - bestMin.r;
      return { energy: Math.min(1, eSum / n / 0.45), brightness: Math.min(1, Math.max(0, (cSum / n - 800) / 3200)),
        mode: Math.max(-1, Math.min(1, d * 6)), modeConf: Math.abs(d), key: d >= 0 ? `${"C C# D D# E F F# G G# A A# B".split(" ")[best.k]} major` : `${"C C# D D# E F F# G G# A A# B".split(" ")[bestMin.k]} minor`, frames: n };
    },
  };
}
