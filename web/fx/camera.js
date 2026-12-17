/* Camera rig: every camera move beyond the three classic ones (outside / inside / dive), plus effect layers
   that stack on any move. ring.js owns the audio analysis (beat tracker period/phase, relative energy, kick
   impulse); this file turns those into a camera pose each frame.

   Rules: every motion follows the music, silence = stillness, smooth > jerky. So:
   - All motion comes from audio clocks: angles are accumulated increments (rate x dt), never clock x factor.
   - Rates scale with "drive" = relative energy x groove (kick density), springs smooth it, so ambient stays calm.
   - Cuts are the only discontinuity, and they land on detected kicks on a downbeat (or a forced beat).

   Modes (look.camera): orbit, orbitdive, spiral, flythrough, skim, pendulum, topdown, auto (the built-in director).
   Effects (look.cameraFx, any subset, also on outside/inside/dive): shake, punch, roll, cuts, vertigo, drift.
   API (ring.js forwards): setMode(mode, opts), cut(opts), state.                                           */

const TAU = Math.PI * 2, LEG = 1777.78;
export const CAMERA_MODES = ["orbit", "orbitdive", "spiral", "flythrough", "skim", "track", "trackorbit", "pendulum", "topdown", "auto"];
export const CAMERA_FX = ["shake", "punch", "roll", "cuts", "vertigo", "drift"];

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const nrm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const sph = (yaw, elev, r) => [-Math.cos(elev) * Math.sin(yaw) * r, Math.sin(elev) * r, -Math.cos(elev) * Math.cos(yaw) * r];
// rotate v about unit axis k by angle a (Rodrigues)
const rotA = (v, k, a) => { const c = Math.cos(a), s = Math.sin(a), d = dot(k, v), x = cross(k, v);
  return [v[0] * c + x[0] * s + k[0] * d * (1 - c), v[1] * c + x[1] * s + k[1] * d * (1 - c), v[2] * c + x[2] * s + k[2] * d * (1 - c)]; };
// deterministic hash in [0,1)
const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
// smooth 1D value noise in [-1,1] (quintic fade), plus a 2-octave sum
const vnoise = (x, seed) => { const i = Math.floor(x), f = x - i, u = f * f * f * (f * (f * 6 - 15) + 10);
  return lerp(hash(i + seed * 57.3) * 2 - 1, hash(i + 1 + seed * 57.3) * 2 - 1, u); };
const noise2 = (x, seed) => vnoise(x, seed) * 0.7 + vnoise(x * 2.13 + 5.1, seed + 9) * 0.3;

// critically damped spring: {x, v}; k = stiffness (1/s^2)
const spring = (s, target, k, dt) => { s.v += ((target - s.x) * k - s.v * 2 * Math.sqrt(k)) * dt; s.x += s.v * dt; return s.x; };

// camera frame <-> quaternion [x, y, z, w], for turning smoothly between two views that may face opposite ways
function toQuat(p) {
  const f = nrm(sub(p.tgt, p.eye)); let r = cross(p.up, f); if (Math.hypot(...r) < 1e-4) r = cross([0, 0, 1], f); r = nrm(r);
  const u = cross(f, r), t = r[0] + u[1] + f[2];
  let q; if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [(u[2] - f[1]) / s, (f[0] - r[2]) / s, (r[1] - u[0]) / s, s / 4]; }
  else if (r[0] > u[1] && r[0] > f[2]) { const s = Math.sqrt(1 + r[0] - u[1] - f[2]) * 2; q = [s / 4, (u[0] + r[1]) / s, (f[0] + r[2]) / s, (u[2] - f[1]) / s]; }
  else if (u[1] > f[2]) { const s = Math.sqrt(1 + u[1] - r[0] - f[2]) * 2; q = [(u[0] + r[1]) / s, s / 4, (f[1] + u[2]) / s, (f[0] - r[2]) / s]; }
  else { const s = Math.sqrt(1 + f[2] - r[0] - u[1]) * 2; q = [(f[0] + r[2]) / s, (f[1] + u[2]) / s, s / 4, (r[1] - u[0]) / s]; }
  return q;
}
const qdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
const near = (q, ref) => (ref && qdot(q, ref) < 0 ? q.map(x => -x) : q);     // same rotation, sign continuous with ref
function slerp(a, b, t) { const d = clamp(qdot(a, b), -1, 1), o = Math.acos(d), s = Math.sin(o);
  const wa = s < 1e-3 ? 1 - t : Math.sin((1 - t) * o) / s, wb = s < 1e-3 ? t : Math.sin(t * o) / s;
  const q = a.map((x, i) => x * wa + b[i] * wb), l = Math.hypot(...q) || 1; return q.map(x => x / l); }
const qup = ([x, y, z, w]) => [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)];
const qfwd = ([x, y, z, w]) => [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
// distance of the 4D eye (for the 4D spaces), the classic camera's rule
const eye4Of = p => { if (p.eye4 !== undefined) return p.eye4; const d = clamp(1 - Math.hypot(...p.eye) / LEG); return 2.2 - 1.12 * d * d * (3 - 2 * d); };

/* A pose is {eye, tgt, up, focal}. Modes compute one from the rig's clocks and their own params; a cut re-rolls the
   params (a new angle), deterministically from a seed. */
function newParams(seed) {
  const h = k => hash(seed * 13.37 + k);
  return {
    yaw0: (h(1) < 0.5 ? 0 : Math.PI) + (h(9) - 0.5) * 1.6, dir: h(2) < 0.5 ? -1 : 1, elev: (h(3) - 0.5) * 0.9, dist: 0.72 + 0.3 * h(4),
    sign: h(5) < 0.65 ? 1 : -1, tilt: (h(6) - 0.5) * 1.2, h: 1.3 + 0.35 * h(7), ax: h(8) * TAU,
  };
}
// The bright band of the orb is a hoop in the XY plane, so a side-on view collapses to a line. Orbits pass that
// side quickly and linger on the open ones (smooth: the rate varies between 0.5x and 1.5x).
const linger = a => a - 0.25 * Math.sin(2 * a);
const MODES = {
  // steady orbit; speed from the spin clock (one turn per 4 bars at full drive), gentle elevation wave
  orbit(r, p) {
    const yaw = linger(p.yaw0 + r.spin * p.dir), elev = 0.15 * p.sign + 0.42 * Math.sin(r.spin * 0.37 + p.ax);
    const dist = LEG * p.dist * (1 - 0.12 * r.depth.x);
    return { eye: sph(yaw, elev, dist), tgt: [0, 0, 0], up: [0, 1, 0], focal: LEG };
  },
  // orbit + dive: orbits faster while the drive spring pulls it right up to the hoop, in and out on a 4-bar breath
  orbitdive(r, p) {
    const d = r.depth.x * (0.6 - 0.4 * Math.cos(r.spin + 0.9)), e = d * d * (3 - 2 * d);
    const yaw = linger(p.yaw0 + r.spin * 1.2 * p.dir), elev = p.elev * 0.4 + 0.45 * Math.sin(r.spin * 0.5 + p.ax);
    return { eye: sph(yaw, elev, lerp(LEG * p.dist, 290, e)), tgt: [0, 0, 0], up: [0, 1, 0], focal: lerp(LEG, 520, e) };
  },
  // spiral in and out (spiral clock), yaw speeds up when close (angular momentum)
  spiral(r, p) {
    const s = 0.5 - 0.5 * Math.cos(r.spiral), e = s * s * (3 - 2 * s);
    const yaw = linger(p.yaw0 + r.spiralYaw * p.dir), elev = p.elev * 0.4 + 0.55 * Math.sin(r.spiral * 0.5 + p.ax);
    return { eye: sph(yaw, elev, LEG * p.dist * Math.pow(0.2, e)), tgt: [0, 0, 0], up: [0, 1, 0], focal: lerp(LEG, 400, e) };
  },
  // fly-through: dives straight through the orb. It looks at the centre on the way in, turns round while it is
  // inside (particles on every side), then backs out the far side still watching the orb. The axis slowly turns,
  // so every pass comes from somewhere new. Slow near the centre (sin^2), one pass per 2 bars at full drive.
  flythrough(r, p) {
    const th = r.fly, k = Math.round(th / Math.PI), x = th - k * Math.PI, sg = (k & 1 ? -1 : 1) * Math.sign(x);
    const d = 1350 * sg * Math.pow(Math.abs(Math.sin(x)), 2), turn = k + sstep(-0.9, 0.65, x);
    const yaw = 0.8 * Math.sin(th * 0.4 + p.ax), elev = 0.3 * Math.sin(th * 0.31 + p.yaw0);   // always through the hoop's open side
    const eye = sph(yaw, elev, d), view = sph(yaw + Math.PI * turn * p.dir, elev * Math.cos(Math.PI * turn), 1);
    return { eye, tgt: add(eye, mul(view, Math.max(300, Math.abs(d)))), up: [0, 1, 0], focal: lerp(250, LEG * 0.85, sstep(150, 1300, Math.abs(d))) };
  },
  // skim: races round the hoop from just inside it, banked like a curve on a track, so the band sweeps past the
  // lens close by and bends away ahead; weaves gently
  skim(r, p) {
    const a = r.skim * p.dir, rad = b => [Math.cos(b), Math.sin(b), 0], side = p.sign, weave = Math.sin(r.skim * 0.7 + p.ax);
    const u = rad(a), eye = add(mul(u, 130 + 30 * weave), [0, 0, side * (150 + 40 * weave)]);
    return { eye, tgt: mul(rad(a + p.dir * 1.05), 215), up: nrm(add(mul(u, -0.45), [0, 0, side])), focal: 400 };
  },
  // track: rides round the hoop like a racetrack, level (no banking, no weave): the band's plane is the horizon and
  // the band runs straight ahead, curving away.
  track(r, p) {
    const a = r.skim * p.dir, rad = b => [Math.cos(b), Math.sin(b), 0], side = p.sign, u = rad(a);
    const eye = add(mul(u, 175), [0, 0, side * 55]);
    return { eye, tgt: add(mul(rad(a + p.dir * 0.9), 215), [0, 0, side * 20]), up: [0, 0, side], focal: 380 };
  },
  // trackorbit: the same ride, while the camera slowly circles the band itself (one turn per 8 bars at full drive),
  // looking along it.
  trackorbit(r, p) {
    const a = r.skim * p.dir, rad = b => [Math.cos(b), Math.sin(b), 0], u = rad(a), b = r.spin * 0.5 + p.ax;
    const off = add(mul(u, -70 * Math.cos(b)), [0, 0, 70 * Math.sin(b)]);     // circle round the band's cross-section
    const eye = add(mul(u, 215), off), ahead = mul(rad(a + p.dir * 0.9), 215);
    return { eye, tgt: add(ahead, mul(off, 0.3)), up: nrm(off), focal: 380 };
  },
  // pendulum: swings side to side, one swing per bar, amplitude follows the drive (silent = hangs still)
  pendulum(r, p) {
    const sw = Math.sin(Math.PI * r.beats / 4), amp = r.amp.x;
    const yaw = Math.round(p.yaw0 / Math.PI) * Math.PI + 1.05 * amp * sw, elev = 0.3 * p.sign * (1 - 1.6 * amp * sw * sw);
    return { eye: sph(yaw, elev, LEG * 0.95 * p.dist), tgt: [0, 0, 0], up: [0, 1, 0], focal: LEG };
  },
  // top-down (or bottom-up on some cuts): looks down the vertical axis while the view spins
  topdown(r, p) {
    const yaw = p.yaw0 + r.spin * p.dir * 1.2, el = p.sign * (1.25 + 0.12 * Math.sin(r.spin * 0.5));
    return { eye: sph(yaw, el, LEG * 0.85 * p.dist * (1 - 0.25 * r.depth.x)), tgt: [0, 0, 0], up: [-Math.sin(yaw), 0, -Math.cos(yaw)], focal: LEG };
  },
};
// the built-in director's menu: in drops it cuts between these; calm parts crossfade between the gentle ones
const LOUD_MOVES = ["topdown", "orbitdive", "flythrough", "topdown", "skim", "spiral"];
const CALM_MOVES = ["orbit", "pendulum", "spiral"];

export function createCameraRig() {
  const r = {
    spin: 0, fly: 0, skim: 0, spiral: 0, spiralYaw: 0, beats: 0,
    depth: { x: 0, v: 0 }, amp: { x: 0, v: 0 }, drive: { x: 0, v: 0 },
  };
  let mode = "orbit", lookMode = null, autoMode = "orbit", seed = 1, params = newParams(1);
  let shot = null;     // the angle a cut gave the classic cameras
  let prev = null;     // soft move change: the move we are leaving stays alive while it fades {mode, params, prev, w, beats}
  let lastBeatV = 0, kd = 0, hi = 0.2, lo = 0.1, fluxAvg = 0.02, hitAge = 9, punch = 0, punchImp = 0, eSlow = 0, eSlow2 = 0, tension = 0, trauma = 0, drv = 0, inDrop = 0;
  let live = 0, lastMode = "outside", lastPhase = 0; const lastBands = [];
  let dropState = 0, lowSince = 99, dropAge = 99, barBase = 0, lastCutBeat = 0, pendingCut = null, cuts = 0;
  const rollA = { x: 0, v: 0 }, vert = { x: 0, v: 0 }, st = {};

  function doCut(o = {}) {
    cuts++; seed = o.seed ?? (seed * 1.618 + 0.37) % 997;
    if (o.mode && CAMERA_MODES.includes(o.mode)) mode = lookMode = o.mode;
    if (mode === "auto") {
      const menu = inDrop > 0.5 || dropState ? LOUD_MOVES : CALM_MOVES;
      let pick = menu[Math.floor(hash(seed) * menu.length)];
      if (pick === autoMode) pick = menu[(menu.indexOf(pick) + 1) % menu.length];
      autoMode = pick;
    }
    params = { ...newParams(seed), ...(o.params || {}) };
    const m = mode === "auto" ? autoMode : mode;            // start each shot at a good moment of its move
    if (m === "flythrough") r.fly = Math.round(r.fly / Math.PI) * Math.PI - 1.0;
    if (m === "spiral") r.spiral = 0.9;
    shot = { yaw: params.yaw0, elev: (cuts & 2 ? -1 : 1) * (0.35 + 0.45 * hash(seed + 5)), dist: cuts & 1 ? 0.48 + 0.12 * hash(seed + 7) : 0.8 + 0.2 * hash(seed + 7) }   // close / wide in turn;
    prev = null; lastCutBeat = r.beats; st.cut = true;
  }
  // crossfade to a new move; both keep moving during the fade, so the speed never jumps
  const current = () => (mode === "auto" ? autoMode : mode);
  function soft(m, beats, o = {}, from = current()) {
    prev = { mode: from, params, prev, w: 0, beats }; mode = m;
    params = { ...newParams(seed), ...(o.params || {}) };
  }
  // Blend two poses around the orb (yaw / elevation / distance) when both stay outside it, else in a straight line.
  // The choice and the way round are kept for the whole fade (node n), so two moving poses can't make it flip.
  function mix(n, a, b, w) {
    const ra = Math.hypot(...a.eye), rb = Math.hypot(...b.eye);
    n.round ??= ra > 300 && rb > 300 && n.mode !== "flythrough" && current() !== "flythrough";
    n.qa = near(toQuat(a), n.qa); n.qb = near(toQuat(b), n.qb ?? n.qa);
    const q = slerp(n.qa, n.qb, w), up = qup(q), focal = lerp(a.focal, b.focal, w), eye4 = lerp(eye4Of(a), eye4Of(b), w);
    if (n.round && Math.min(ra, rb) > 1) {
      const ya = Math.atan2(-a.eye[0], -a.eye[2]), dy = Math.atan2(-b.eye[0], -b.eye[2]) - ya, ea = Math.asin(a.eye[1] / ra), eb = Math.asin(b.eye[1] / rb);
      n.dy = dy - TAU * Math.round((dy - (n.dy ?? 0)) / TAU);
      return { eye: sph(ya + n.dy * w, lerp(ea, eb, w), lerp(ra, rb, w)), tgt: lerp3(a.tgt, b.tgt, w), up, focal, eye4 };
    }
    const eye = lerp3(a.eye, b.eye, w);
    return { eye, tgt: add(eye, mul(qfwd(q), LEG)), up, focal, eye4 };
  }

  /* a = { dt, t, sounding, period, phase, energy, beat, bands, mode, fx (Set), legacy: {yaw, pitch, camD, focal, eye4} } */
  function update(a) {
    const dt = a.dt, fx = a.fx, snd = a.sounding;
    st.cut = false;
    // ---- audio features ----
    const kick = a.beat > lastBeatV + 0.3; lastBeatV = a.beat;
    // hits: kicks, plus any sudden rise across the bands (snares, growl stabs: continuous sub hides the kicks)
    let flux = 0; if (a.bands) for (let k = 0; k < 8; k++) { flux += Math.max(0, a.bands[k] - (lastBands[k] ?? 0)); lastBands[k] = a.bands[k]; }
    flux /= Math.max(dt, 1e-3) * 60; hitAge += dt;
    const hit = snd && (kick || (flux > 0.1 && flux > fluxAvg * 2.4)) && hitAge > 0.2; if (hit) hitAge = 0;
    fluxAvg += (flux - fluxAvg) * Math.min(1, dt / 1.2);
    kd += (hit ? 1 : 0) - kd * dt / 2;                               // leaky hit count, ~2 s memory
    // 1 = a hit on most beats; a loud wall of sound (dubstep sub, where hits drown) counts as groove too
    const groove = Math.max(clamp(kd * a.period / 2 / 0.7), 0.8 * sstep(0.1, 0.32, a.loud));
    // energy against the song's own loud level; the floor can't creep up to it, so long drops stay "high"
    hi = Math.max(a.loud, 0.22, hi - dt * 0.002); lo = Math.min(a.loud, lo + dt * 0.004, hi * 0.5);
    const energy = clamp((a.loud - lo) / Math.max(0.08, hi - lo) * 1.1);
    const D = clamp(spring(r.drive, snd ? energy * (0.25 + 0.75 * groove) : 0, 6, dt));
    // build-up tension: energy has been rising for a while (slow follower above an even slower one) with highs
    eSlow += (energy - eSlow) * Math.min(1, dt / 1.0); eSlow2 += (energy - eSlow2) * Math.min(1, dt / 7);
    const highs = a.bands ? (a.bands[5] + a.bands[6] + a.bands[7]) / 3 : 0;
    const rising = clamp((eSlow - eSlow2) * 10) * sstep(0.08, 0.25, highs) * sstep(0.1, 0.22, a.loud) * clamp(1 - 2 * inDrop);
    tension += ((rising > 0.15 ? rising : 0) - tension) * Math.min(1, dt / (rising > tension ? 1.2 : 0.35));
    const crossed = Math.floor(a.phase) !== Math.floor(lastPhase); lastPhase = a.phase;   // a beat of the grid passed
    // drop: energy jumps high after a low stretch, on a kick
    lowSince = energy < 0.5 ? 0 : lowSince + dt;
    dropAge += dt;
    if (dropState === 0 && energy > 0.75 && lowSince < 4 && (hit || crossed) && dropAge > 8) { dropState = 1; dropAge = 0; barBase = Math.round(a.phase); }
    if (dropState === 1 && energy < 0.4) dropState = 0;
    inDrop += ((dropState || (D > 0.7 && groove > 0.7) ? 1 : 0) - inDrop) * Math.min(1, dt / 0.5);
    // ---- audio clocks (advance only while sounding, rate from drive) ----
    live += ((snd ? 1 : 0) - live) * Math.min(1, dt / 0.15); if (live < 0.004) live = 0;   // glide to a stop, never slam
    const beatRate = 1 / a.period, go = dt * live;
    if (live) {
      r.beats += go * beatRate + (a.phase - r.beats) * (Math.abs(a.phase - r.beats) > 2 ? 1 : Math.min(1, dt * 1.5));   // follows the beat grid without its jumps
      r.spin += go * TAU / (a.period * 16) * (0.08 + 0.92 * D);       // 1 turn per 4 bars at full drive
      r.fly += go * Math.PI / (a.period * 8) * (0.08 + 0.92 * D);       // one pass per 2 bars
      r.skim += go * TAU / (a.period * 24) * (0.1 + 0.9 * D) * 2;
      r.spiral += go * TAU / (a.period * 32) * (0.15 + 0.85 * D);
      drv += go * D;
      const s = 0.5 - 0.5 * Math.cos(r.spiral), e = s * s * (3 - 2 * s);
      r.spiralYaw += go * TAU / (a.period * 16) * (0.1 + 0.9 * D) * (1 + 1.6 * e);
    }
    spring(r.depth, snd ? Math.min(1, 0.05 + 0.95 * D * D * (3 - 2 * D)) : 0, 5, dt);
    spring(r.amp, snd ? D : 0, 3, dt);

    // ---- moves and beat-locked cuts ----
    const rigMode = CAMERA_MODES.includes(a.mode);
    if (a.mode !== lookMode) { if (rigMode || MODES[lastMode]) soft(a.mode, 4, {}, lastMode); else mode = a.mode; lookMode = a.mode; } lastMode = current();
    if (a.snap) prev = null;   // the look changed the move
    const beatIdx = Math.round(a.phase - barBase);
    const onBeat = (hit && Math.abs(a.phase - barBase - beatIdx) < 0.35) || (crossed && hitAge > 0.3);   // the grid itself when no hit lands
    const auto = mode === "auto", cutting = fx.has("cuts") || auto;
    let cutNow = cutting && dropState === 1 && dropAge === 0;           // the drop lands: cut
    if (pendingCut) {
      const at = pendingCut.at || "beat";
      if (at === "now" || (at === "beat" && (kick || crossed))
          || (at === "bar" && onBeat && ((beatIdx % 4) + 4) % 4 === 0)) { const o = pendingCut; pendingCut = null; doCut(o); }
    }
    if (!cutNow && !st.cut && cutting && inDrop > 0.6 && onBeat) {
      const every = D > 0.72 ? 8 : 16;                                    // 2 bars in the hardest parts, else 4
      if (((beatIdx % every) + every) % every === 0 && r.beats - lastCutBeat > every - 1.5) cutNow = true;
    }
    if (auto && !cutNow && inDrop < 0.3 && snd && r.beats - lastCutBeat > 48 && onBeat && ((beatIdx % 16) + 16) % 16 === 0) {
      // calm parts: no cut, a slow 2-bar crossfade to another gentle move
      seed = (seed * 1.618 + 0.37) % 997; lastCutBeat = r.beats;
      let pick = CALM_MOVES[Math.floor(hash(seed) * 3)]; if (pick === autoMode) pick = CALM_MOVES[(CALM_MOVES.indexOf(pick) + 1) % 3];
      const from = autoMode; autoMode = pick; soft("auto", 16, {}, from); prev.calm = true;
    }
    if (cutNow) doCut();

    // ---- base pose ----
    const classic = () => {
      const L = a.legacy, c = fx.has("cuts") ? shot : null;             // after a cut: same move, new side and framing
      const yaw = L.yaw + (c ? c.yaw : 0), pit = L.pitch + (c ? c.elev * L.camD / LEG : 0), camD = L.camD * (c ? c.dist : 1);
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pit), sp = Math.sin(pit);
      const f = [-cp * sy, sp, cp * cy];
      return { eye: mul(f, -camD), tgt: mul(f, LEG - camD), up: [sp * sy, cp, -sp * cy], focal: L.focal, eye4: L.eye4 };
    };
    let pose = rigMode ? MODES[current()](r, params) : classic();
    if (prev) {
      const fade = (n, to) => {
        n.w = Math.min(1, n.w + (n.calm ? go : dt) * beatRate / n.beats);
        let from = MODES[n.mode] ? MODES[n.mode](r, n.params) : classic();
        if (n.prev) { from = fade(n.prev, from); if (n.prev.w >= 1) n.prev = null; }
        return mix(n, from, to, n.w * n.w * n.w * (n.w * (n.w * 6 - 15) + 10));
      };
      pose = fade(prev, pose); if (prev.w >= 1) prev = null;
    }
    st.pose = { ...pose };

    // ---- effect layers ----
    const baseFocal = pose.focal;
    // vertigo (dolly zoom): on build-ups move in while the lens widens, the orb keeps its size, perspective warps
    if (fx.has("vertigo")) {
      const v = spring(vert, inDrop > 0.5 ? 0 : tension, tension > vert.x ? 2 : 10, dt), k = 1 - 0.7 * clamp(v);
      pose.eye = add(pose.tgt, mul(sub(pose.eye, pose.tgt), k)); pose.focal *= k;
    }
    // camera frame
    let f = nrm(sub(pose.tgt, pose.eye));
    let rgt = cross(pose.up, f); if (Math.hypot(...rgt) < 1e-4) rgt = cross([0, 0, 1], f); rgt = nrm(rgt);
    let up = cross(f, rgt);
    let roll = 0, yawJ = 0, pitchJ = 0, off = [0, 0, 0];
    // barrel roll: winds up with build-up tension, then settles on the next full turn
    if (fx.has("roll")) {
      if (snd && tension > 0.1) { rollA.v += (TAU / (a.period * 8) * tension * 1.6 - rollA.v) * Math.min(1, dt * 3); rollA.x += rollA.v * dt; }
      else spring(rollA, (rollA.v > 0 ? Math.ceil : Math.round)(rollA.x / TAU - 1e-3) * TAU, 3, dt);
      roll += rollA.x;
    }
    // trauma shake: kicks add trauma, builds pre-ramp it, the drop maxes it; shake = trauma^2 x smooth noise
    if (fx.has("shake")) {
      if (hit) trauma += 0.06 + 0.34 * D * inDrop;
      trauma = Math.max(trauma, tension * 0.55);
      if (dropState === 1 && dropAge < dt * 1.5) trauma = 1;
      trauma = clamp(trauma - dt * 1.1);
      const s = trauma * trauma, nt = a.t * 9;
      yawJ += 0.045 * s * noise2(nt, 1); pitchJ += 0.045 * s * noise2(nt, 2); roll += 0.07 * s * noise2(nt, 3);
      off = add(off, [30 * s * noise2(nt, 4), 30 * s * noise2(nt, 5), 0]);
    } else trauma = 0;
    // handheld drift: slow noise, amplitude from drive; noise time runs on audio clocks (still when silent)
    if (fx.has("drift")) {
      const s = 0.25 + 0.75 * D, nt = drv * 0.6 + r.beats * 0.05;
      yawJ += 0.05 * s * noise2(nt, 6); pitchJ += 0.035 * s * noise2(nt, 7); roll += 0.04 * s * noise2(nt * 0.8, 8);
      off = add(off, [25 * s * noise2(nt, 9), 20 * s * noise2(nt, 10), 30 * s * noise2(nt, 11)]);
    }
    if (yawJ) { f = rotA(f, up, yawJ); rgt = nrm(cross(up, f)); }
    if (pitchJ) { f = rotA(f, rgt, pitchJ); up = cross(f, rgt); }
    if (roll) { const c = Math.cos(roll), s = Math.sin(roll), r0 = rgt; rgt = add(mul(r0, c), mul(up, s)); up = add(mul(r0, -s), mul(up, c)); }
    const eye = add(pose.eye, add(add(mul(rgt, off[0]), mul(up, off[1])), mul(f, off[2])));
    // FOV punch: a quick zoom on each kick, deeper in drops (zooms in: the "bass zoom")
    let focal = pose.focal;
    if (fx.has("punch")) {
      if (hit) punchImp = 1;
      punch += (punchImp - punch) * (1 - Math.exp(-dt / 0.03)); punchImp *= Math.exp(-dt / 0.14);
      focal *= 1 + punch * (0.05 + 0.18 * D * (0.4 + 0.6 * inDrop));
    }
    Object.assign(st, { mode: mode === "auto" ? "auto:" + autoMode : a.mode, eye, fwd: f, up, rgt, focal, zoom: focal / baseFocal,
      drive: D, energy, groove, hit, tension, trauma, inDrop, dropState, cuts, kick,
      speed: rigMode ? clamp(0.1 + 0.9 * D) : null,
      eye4: eye4Of(pose), fading: !!prev });
    // GL matrices: rows are camera right / up / forward; uCamRot is column-major; C = R P - R eye
    st.rot = [rgt[0], up[0], f[0], rgt[1], up[1], f[1], rgt[2], up[2], f[2]];
    st.off = [dot(rgt, eye), dot(up, eye), dot(f, eye)];
    return st;
  }
  return {
    update, state: st,
    cut: (o = {}) => { pendingCut = { at: "beat", ...o }; },
    setMode: (m, o = {}) => {
      if (!CAMERA_MODES.includes(m)) return;
      lookMode = m;
      if (o.cut) pendingCut = { at: o.cut === true ? "beat" : o.cut, mode: m, params: o.params };
      else soft(m, o.blend ?? 4, o);
    },
  };
}
