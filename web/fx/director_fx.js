/* Director macros for ring.js: drive, tension and impact. They scale what the ring already does, so they work on any look.

   ring.setDrive(x)               x 0..1, how hard the song is going. 0.5 = neutral (exactly the plain look).
   ring.setTension(x, hold)       x 0..1, build-up: the orb contracts, colour drains, a slow push-in, a beat-locked pulse.
                                  hold 0..1 = the darkness right before a drop (it makes the hit bigger).
   ring.impact(strength, {flash}) a drop hit: flash (~200 ms), shockwave ring, particles kick outward. flash 0..1 scales
                                  only the flash (0 = none).
   ring.directorOff()             back to the plain ring.
   ring.directorState()           the smoothed values {on, drive, tension, hold, flash, shock}.

   Named setDrive, not setIntensity: exp/fx owns ring.setIntensity (the wildness of its post effects). web/director.js
   calls both when both exist.
   Until one of these is called nothing changes, to the bit: every multiplier is 1 and ring.js keeps its original final
   shader. The variant with the code below (#ifdef DIRECTOR) is compiled on first use.
   Flashes are limited to 3 per second, and to 60% white when the look has photosafe !== false. Cost: ~15 ALU per pixel. */

export const DIRECTOR_GLSL = `
uniform float uDFlash, uDShock, uDShockAmt, uDTension, uDGain, uDSat;
vec2 dirWarp(vec2 uv, vec2 c, vec2 res){
  vec2 asp = vec2(res.x / res.y, 1.0), q = (uv - c) * asp;
  float r = length(q);
  uv = c + (uv - c) * (1.0 - 0.07 * uDTension);          // tension: a push-in you feel more than see
  if(uDShockAmt > 0.001){                                // impact: a lens ring running outward from the orb
    float w = exp(-pow((r - uDShock * 1.6) * 9.0, 2.0)) * uDShockAmt;
    uv -= q / max(r, 1e-4) / asp * w * 0.05;
  }
  return uv;
}
vec3 dirGrade(vec3 col, vec2 v, vec2 c, vec2 res){
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  col = max(mix(vec3(l), col, uDSat), 0.0) * uDGain;     // drains in builds, full on drops; gain: hold, pulse, drive
  vec2 q = (v - c) * vec2(res.x / res.y, 1.0);
  // flash: an exposure blast of the picture plus a white core with a soft edge (a flat white sheet looks cheap)
  col = col * (1.0 + 2.5 * uDFlash) + vec3(uDFlash) * (0.06 + 0.8 * exp(-dot(q, q) * 7.0));
  return min(col, vec3(1.0));
}`;

/** the same shader with the director code switched on (#define goes right after the #version line) */
export const directorShader = src => src.replace(/^(\s*#version[^\n]*\n)/, "$1#define DIRECTOR\n");

const c01 = x => Math.max(0, Math.min(1, +x || 0));

export function createDirectorFx() {
  const s = { on: false, drive: 0.5, tension: 0, hold: 0, flash: 0, shock: 9, shockAmt: 0, kick: 0 };
  const tgt = { drive: 0.5, tension: 0, hold: 0 };
  let clock = 0, lastFlash = -9, safe = true, lastPhase = 0, rate = 2;
  const api = {
    setDrive: x => { s.on = true; tgt.drive = c01(x); },
    setTension: (x, hold = 0) => { s.on = true; tgt.tension = c01(x); tgt.hold = c01(hold); },
    impact: (strength = 1, { flash = 1 } = {}) => {
      const k = Math.max(0, Math.min(1.5, +strength || 0)); s.on = true;
      if (clock - lastFlash >= 0.34) { s.flash = Math.max(s.flash, Math.min(safe ? 0.6 : 1, 0.8 * k * c01(flash))); lastFlash = clock; }
      s.shock = 0; s.shockAmt = k; s.kick = Math.max(s.kick, k);
      s.tension = tgt.tension = s.hold = tgt.hold = 0;                  // release
    },
    directorOff: () => { Object.assign(s, { on: false, drive: 0.5, tension: 0, hold: 0, flash: 0, shock: 9, shockAmt: 0, kick: 0 }); Object.assign(tgt, { drive: 0.5, tension: 0, hold: 0 }); },
    directorState: () => ({ on: s.on, drive: s.drive, tension: s.tension, hold: s.hold, flash: s.flash, shock: s.shock }),
  };
  const IDLE = { radiusK: 1, dispK: 1, morphK: 1, speedK: 1, uniforms: {} };
  /* per frame: dt seconds, phase in beats (ring.js's tracker), cfg the current look. Returns multipliers for the core. */
  function step(dt, phase, cfg = {}) {
    if (!s.on) return IDLE;
    clock += dt; safe = cfg.photosafe !== false;
    const dp = phase - lastPhase; lastPhase = phase;
    if (dt > 0 && dp > 0 && dp < 0.5) rate += (dp / dt - rate) * Math.min(1, dt);   // beats per second
    s.drive += (tgt.drive - s.drive) * Math.min(1, dt * 2.5);
    s.tension += (tgt.tension - s.tension) * Math.min(1, dt * 6);
    s.hold += (tgt.hold - s.hold) * Math.min(1, dt * 18);               // fast: it lasts half a beat
    s.flash *= Math.exp(-dt / 0.13);
    s.shock += dt; s.shockAmt *= Math.exp(-dt / 0.45);
    s.kick *= Math.exp(-dt / 0.35);
    const i = s.drive - 0.5, T = s.tension;
    // pulse once a beat, twice when the build peaks, never more than 3 per second
    const sub = T > 0.6 && rate * 2 <= 3 ? 2 : 1, ph = (((phase * sub) % 1) + 1) % 1;
    const pulse = T > 0.2 && rate * sub <= 3.2 ? Math.pow(1 - ph, 3) : 0;
    return {
      radiusK: (1 - 0.36 * T * T) * (1 + 0.22 * s.kick),
      dispK: (1 + 0.6 * i) * (1 + 1.4 * s.kick) * (1 + 0.5 * T),
      morphK: (1 + i) * (1 + 0.8 * s.kick),
      speedK: 1 + 0.4 * i,
      uniforms: {
        uDFlash: s.flash, uDShock: s.shock, uDShockAmt: s.shockAmt, uDTension: T,
        uDGain: (1 - 0.92 * s.hold) * (1 + 0.12 * i) * (1 + 0.25 * T * pulse),
        uDSat: Math.max(0, 1 - 0.7 * T * T + 0.3 * i + 0.25 * s.kick),
      },
    };
  }
  function setUniforms(gl, prog, D) { for (const [k, v] of Object.entries(D.uniforms)) gl.uniform1f(prog.u(k), v); }
  return { api, step, setUniforms, on: () => s.on };
}
