/* Regular 4D polytopes, the new way (look keys below). ring.js keeps the classic look when projection = "classic".

   projection  "classic"     the original: straight edges, perspective 4D -> 3D, flow colours, drifting 4D spin
               "perspective" straight edges, perspective 4D -> 3D (Schlegel-like), with the new lighting
               "stereo"      Jenn3d-style: vertices on the 3-sphere, edges are great arcs (slerped), stereographic
                             projection from the pole w = 1, so edges come out as curved arcs, cells nest inside
                             each other, and 4D rotation pours cells out of the centre
   polyColor   "flow" (old: per-edge stripes) | "layer" (by the edge's 4D layer, rotates with the shape)
               | "depth" (by its current 4D depth w)
   polyPeel    "off" | "shell": a band of 4D depth sweeps from the far side to the near side every 2 bars;
               only edges inside it are lit (the rest stays a faint ghost)
               | "layer": the same, but by the edge's layer in the shape's own frame (shells that tumble with it)
               | "core": only the far half of the 3-sphere (the small cells nested in the middle), no outer arcs
   polyNodes   true: glowing vertex nodes that flare on beats
   polyPulse   true: on every beat a packet of light leaves each vertex along its edges, meeting mid-edge
   polySpin    "drift" (old: three planes, speed = loudness) | "music": isoclinic double rotation (xw and yz by the
               same angle, so every point flows along a Hopf circle and the picture stays organised) at a speed set
               by the song's energy (quarter turn per 4 bars at full energy), plus a slow rigid xy turn; on big hits
               (strong kick at high energy, at most every 2 bars) it turns a further 90 degrees over about a second (a soft spring), which is
               a symmetry of every shape but the 5-cell, so it pours a whole layer of cells through and lands clean.
   The new styles normalise line brightness per pixel (from each edge's projected length), so dense cores never
   blow out to white and long outer arcs don't fade to dots. Cost: one extra 4D projection per particle. */

export const POLY_OPTIONS = {
  projection: ["classic", "perspective", "stereo"],
  polyColor: ["flow", "layer", "depth"],
  polyPeel: ["off", "shell", "layer", "core"],
  polyNodes: [false, true],
  polyPulse: [false, true],
  polySpin: ["drift", "music"],
};

export function polyLook(cfg, l) {
  for (const [k, vals] of Object.entries(POLY_OPTIONS)) cfg[k] = vals.includes(l[k]) ? l[k] : vals[0];
}

export const POLY_GLSL = `
uniform float uPStyle, uPColor, uPPeel, uPShell, uPNodes, uPBeat, uPPulse, uPPulseT, uPDeg, uPZoom, uPThick;
vec3 polyProj(vec4 v){ return uPStyle > 1.5 ? v.xyz / max(1.0 - v.w, 0.04) : v.xyz * (uEye4 / (uEye4 - v.w)); }
vec4 polyAt(vec4 a, vec4 b, float t){ vec4 v = mix(a, b, t); return uPStyle > 1.5 ? normalize(v) : v; }
// One particle of the polytope: position (orb units), colour, brightness, size factor, and the spacing to its
// neighbour on the same edge (orb units; < 0 for vertex nodes) so the caller can even out line brightness.
vec3 polyPoint(int id, vec3 D3, out float col, out float bright, out float sz, out float len){
  int e = id % uE, kk = id / uE, per = max(1, (uN*uN) / uE);
  vec4 a = texelFetch(uEdges, ivec2(2*e, 0), 0), b = texelFetch(uEdges, ivec2(2*e + 1, 0), 0);
  float dir = (e & 1) == 0 ? 1.0 : -1.0;
  bool node = uPNodes > 0.5 && kk < 2;
  float tt = node ? float(kk) : fract(float(kk) / float(per) + uTime * 0.12 * dir);
  float K = (uPStyle > 1.5 ? 0.62 : 0.8) * uPZoom;
  vec4 r = uRot4 * polyAt(a, b, tt);
  vec3 h = polyProj(r);
  vec3 h2 = polyProj(uRot4 * polyAt(a, b, tt + (tt > 0.5 ? -0.02 : 0.02)));
  len = length(h2 - h) / 0.02 / float(per) * K;
  float w = r.w, near = clamp((w + 1.0) * 0.5, 0.0, 1.0);         // 0 = far side of the 3-sphere, 1 = at the eye
  bright = mix(1.0, 0.3, smoothstep(0.0, 1.0, near));              // near cells: huge and dim; far: small and bright
  sz = mix(0.75, 1.8, near * near) * uPThick;
  if(uPStyle > 1.5){ bright *= 1.0 - smoothstep(0.6, 0.95, w); if(length(h) * uPZoom > 8.0) bright = 0.0; }
  float lay = (a.w + b.w) * 0.5;                                     // the edge's 4D layer in the shape's own frame
  if(uPPeel > 2.5) bright *= 1.5 * smoothstep(0.35, -0.15, w);           // core: only the far half (the small inner cells)
  else if(uPPeel > 0.5){ float d = ((uPPeel > 1.5 ? lay : w) - uPShell) / 0.3; bright *= 0.08 + 0.92 * exp(-d * d); }
  if(node){
    bright *= 1.4 / uPDeg * (1.0 + 2.2 * uPBeat); sz *= 3.2 * (1.0 + 1.2 * uPBeat); len = -1.0;
  } else if(uPPulse > 0.5){
    float s = fract(uPPulseT), x0 = tt - s, x1 = (1.0 - tt) - s;
    float pulse = (exp(-x0 * x0 * 140.0) + exp(-x1 * x1 * 140.0)) * pow(1.0 - s, 2.0);   // fired on the beat, fading by the next one
    bright *= 0.3 + 2.8 * pulse;
  }
  col = uPColor < 0.5 ? uColorPhase + float(e % 12) / 12.0 + tt * 0.25 + w * 0.2
      : (uPColor < 1.5 ? uColorPhase + lay * 0.6 + tt * 0.06 : uColorPhase + w * 0.5);
  h += D3 / uRadius * 0.015;                                         // the music's noise, a light ripple
  return h * K;
}`;

const plane = (i, j, t) => { const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], c = Math.cos(t), s = Math.sin(t);
  m[i * 4 + i] = c; m[i * 4 + j] = -s; m[j * 4 + i] = s; m[j * 4 + j] = c; return m; };
const mul = (A, B) => { const o = new Array(16).fill(0);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[i * 4 + j] += A[i * 4 + k] * B[k * 4 + j]; return o; };

/* Per-frame driver. Angles are accumulated from music-driven increments (never clock x changing factor).
   s = { dt, sounding, energy, period, loud, bass, bassSlow, beat, phase, N, E, V, flow } -> gain factor for uGain. */
export function createPoly() {
  let a = 0, b = 0, c = 0, snapT = 0, snapX = 0, snapV = 0, hitCool = 0, kickCool = 0, shell = 0;
  return function polyFrame(gl, p, cfg, isPoly, s) {
    const style = { classic: 0, perspective: 1, stereo: 2 }[cfg.projection] || 0;
    gl.uniform1f(p.u("uPStyle"), style);
    if (style === 0) return Math.min(1, Math.sqrt(150 / s.E));
    const dt = s.dt, Q = Math.PI / 2;
    // big hits: a strong kick while the song is near its loudest (at most once every 2 bars)
    kickCool -= dt; hitCool -= dt;
    if (s.bass - s.bassSlow > 0.07 && s.bass > 0.28 && kickCool <= 0) {
      kickCool = 0.2;
      if (s.energy > 0.8 && s.bass - s.bassSlow > 0.1 && hitCool <= 0) { snapT += Q; hitCool = s.period * 8; }
    }
    const k = 14; snapV += ((snapT - snapX) * k - snapV * 2 * Math.sqrt(k)) * dt; snapX += snapV * dt;
    if (s.sounding) {
      const w = Q / (s.period * 16) * (0.12 + 0.88 * s.energy);   // quarter turn per 4 bars at full energy
      a += w * dt; c += 0.3 * w * dt;
      shell += dt / (s.period * 8);                               // the peel shell sweeps once per 2 bars
    }
    if (isPoly && cfg.polySpin === "music") gl.uniformMatrix4fv(p.u("uRot4"), false, mul(plane(0, 1, c), mul(plane(0, 3, a + snapX), plane(1, 2, a + snapX))));
    gl.uniform1f(p.u("uPColor"), POLY_OPTIONS.polyColor.indexOf(cfg.polyColor));
    gl.uniform1f(p.u("uPPeel"), POLY_OPTIONS.polyPeel.indexOf(cfg.polyPeel));
    gl.uniform1f(p.u("uPShell"), -1.45 + 2.9 * (shell % 1));
    gl.uniform1f(p.u("uPNodes"), cfg.polyNodes ? 1 : 0);
    gl.uniform1f(p.u("uPPulse"), cfg.polyPulse ? 1 : 0);
    gl.uniform1f(p.u("uPBeat"), s.beat); gl.uniform1f(p.u("uPPulseT"), s.phase);
    gl.uniform1f(p.u("uPDeg"), 2 * s.E / s.V);
    // stereo: zoom so the central cell has a readable size (the 120-cell's edges are only 15 degrees of arc)
    gl.uniform1f(p.u("uPZoom"), (style === 2 ? { "120-cell": 1.7, "600-cell": 1.7 } : { "5-cell": 1.5, "16-cell": 1.2, "8-cell": 1.2 })[s.name] || 1);
    // few edges: thicker, hotter lines so the simple shapes still glow
    const few = s.E < 200;
    gl.uniform1f(p.u("uPThick"), few ? 1.8 : 1);
    return 0.9 * s.N / 250 * (few ? 1.5 : 1);                                      // cancels ring.js's 250/N density factor
  };
}
