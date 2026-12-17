/* Lyrics as objects in the ring's 3D scene (not an overlay). ring.js calls draw() in its scene pass, right after
   the particles, so the text gets the same camera, glow, trails, smoke and lens effects as the orb.

   - glow / words: each line is a panel placed ahead of where the camera is heading; it drifts after the camera with
     a lag, so camera moves give it real perspective and parallax instead of sticking it to the glass.
   - orbit: the line is written on an arc that hangs round the orb itself (world origin), facing the camera.
   - when a line ends it dissolves: its own pixels become points that drift off in world space.
   look.lyrics picks the style; the host gives the lyrics with ring.setLyrics(lrc, { time }) (time = song clock fn)
   or { at } (song time now; the ring then advances its own clock while playing, e.g. on the render farm). */

export const LYRIC_STYLES = ["glow", "words", "orbit", "off"];
const FONT = '"Chakra Petch", "Avenir Next", system-ui, sans-serif';
const LEAD = 0.12;                 // show a word a touch early: reading lags hearing
const MAX_PARTS = 3500;
const PW = 1536, PH = 768;         // text panel texture

export function parseLrc(text) {
  const out = [];
  for (const raw of (text || "").split("\n")) {
    const tags = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!tags.length) continue;
    const words = raw.replace(/\[[^\]]*\]/g, "").replace(/[♪♫]/g, "").replace(/\s+/g, " ").trim();
    for (const m of tags) out.push({ t: +m[1] * 60 + +m[2], text: words });
  }
  out.sort((a, b) => a.t - b.t);
  const lines = [];
  out.forEach((l, i) => {
    if (!l.text || !/\p{L}|\p{N}/u.test(l.text)) return;                 // blank lines mark gaps
    const next = out[i + 1]?.t ?? l.t + 8, guess = 1.4 + 0.075 * l.text.length;
    const end = Math.min(next - 0.05, l.t + Math.max(2.2, guess * 1.6));
    lines.push({ start: l.t, end: Math.max(l.t + 0.8, end), text: l.text });
  });
  for (const l of lines) {                                                  // per-word timing from character counts
    const ws = l.text.split(/\s+/), span = Math.min(l.end - l.start, Math.max(0.6, 0.28 * ws.length + 0.25)) * 0.85;
    const total = ws.reduce((s, w) => s + w.length + 2, 0); let acc = 0;
    l.words = ws.map(w => { const at = l.start + span * acc / total; acc += w.length + 2; return { w, at }; });
  }
  return lines;
}

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const easeOut = x => 1 - Math.pow(1 - clamp(x), 3);
const easeBack = x => { x = clamp(x); const c = 1.9; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
const to255 = c => c.map(v => Math.round(clamp(v > 1.5 ? v / 255 : v) * 255));
const lift = (c, k) => c.map(v => Math.round(v + (255 - v) * k));
const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const nrm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp3 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
// camera axes in world space from ring.js's column-major uCamRot (world -> camera): row i of R
const axis = (R, i) => [R[i], R[3 + i], R[6 + i]];

const PROJECT = `
uniform mat3 uCamR; uniform vec3 uOff; uniform float uCamD, uFocal, uS; uniform vec2 uRes;
vec4 project(vec3 P, out float zc){          // ring.js's camera; w = depth, so textures stay perspective-correct
  vec3 C = uCamR*P - uOff; zc = uCamD + C.z;
  return vec4(C.xy*uFocal*uS/(uRes*0.5), 0.0, zc);
}`;
const PANEL_VS = `#version 300 es
precision highp float;
uniform vec3 uC, uRt, uUp; out vec2 vUV;
${PROJECT}
void main(){
  vec2 q = vec2[6](vec2(0,0), vec2(1,0), vec2(0,1), vec2(0,1), vec2(1,0), vec2(1,1))[gl_VertexID];
  float zc; gl_Position = project(uC + uRt*(q.x*2.0 - 1.0) + uUp*(q.y*2.0 - 1.0), zc);
  vUV = vec2(q.x, 1.0 - q.y);
}`;
const PANEL_FS = `#version 300 es
precision highp float; in vec2 vUV; out vec4 o; uniform sampler2D uTex; uniform float uGain;
void main(){ vec4 c = texture(uTex, vUV); o = vec4(c.rgb*uGain, 0.0); }`;
const DUST_VS = `#version 300 es
precision highp float;
in vec3 aPos; in vec4 aCol; in float aSize; out vec4 vCol;
${PROJECT}
void main(){
  float zc; gl_Position = project(aPos, zc);
  gl_PointSize = zc > 6.0 ? clamp(aSize*uFocal/zc*uS, 1.0, 18.0) : 0.0;
  vCol = vec4(aCol.rgb, aCol.a*smoothstep(25.0, 220.0, zc));   // fades as it reaches the lens
}`;
const DUST_FS = `#version 300 es
precision highp float; in vec4 vCol; out vec4 o; uniform float uGain;
void main(){ float d = length(gl_PointCoord - 0.5); o = vec4(vCol.rgb*vCol.a*uGain*(1.0 - smoothstep(0.2, 0.5, d)), 0.0); }`;

/* Word timing from pc/align_words.py (forced alignment of each line's words to the vocal stem):
   words = [{ t: lineStart, words: [[word, start, end, score], ...] }]. Matched to our lines by start time + word count;
   lines without a match keep the estimate from character counts. */
export function attachWords(lines, words) {
  if (!Array.isArray(words) || !words.length) return;
  lines.forEach((l, i) => {
    const m = words.find(x => Math.abs(x.t - l.start) < 0.3 && x.words.length === l.words.length);
    if (!m || !m.words.some(w => w[3] > 0)) return;
    l.words.forEach((w, j) => { w.at = m.words[j][1]; w.end = m.words[j][2]; });
    l.sync = true;
    const next = lines[i + 1]?.start ?? Infinity, last = m.words.at(-1)[2];
    l.end = Math.max(l.end, Math.min(next - 0.05, last + 0.5));      // stay up until the last word has been sung
  });
}

export function createLyrics3D(gl, program) {
  const cv = document.createElement("canvas"); cv.width = PW; cv.height = PH;
  const c = cv.getContext("2d", { willReadFrequently: true });
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const P = { panel: program(gl, PANEL_VS, PANEL_FS), dust: program(gl, DUST_VS, DUST_FS) };
  const keepVao = () => [gl.getParameter(gl.VERTEX_ARRAY_BINDING), gl.getParameter(gl.ARRAY_BUFFER_BINDING)];   // ring.js keeps one VAO bound for good
  const restore = ([v, b]) => { gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, b); };
  const saved = keepVao();
  const vao = gl.createVertexArray(), buf = gl.createBuffer();
  gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  const STRIDE = 8 * 4;
  [["aPos", 3, 0], ["aCol", 4, 12], ["aSize", 1, 28]].forEach(([n, k, o]) => { const l = gl.getAttribLocation(P.dust, n); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, k, gl.FLOAT, false, STRIDE, o); });
  restore(saved);

  let lines = [], style = "glow", timeFn = null, clock = 0, dissolved = new Set(), parts = [], lastT = -1e9;
  let pose = null, shown = -1, texKey = "", pal = [[120, 200, 255], [170, 120, 255], [255, 110, 200], [120, 255, 220]];

  /* ---------- panel drawing (canvas space, PW x PH) ---------- */
  const colAt = f => { f = ((f % 1) + 1) % 1; const x = f * 4, i = Math.floor(x) % 4, k = x - Math.floor(x), a = pal[i], b = pal[(i + 1) % 4];
    return [0, 1, 2].map(j => Math.round(a[j] + (b[j] - a[j]) * k)); };
  /* Layout is done once per line (cached on the line) and never redone while the line is up: re-wrapping every frame
     against a changing width made words hop between rows. Line breaks are balanced (rows of similar width, no lonely
     last word); a web font that finishes loading only affects lines laid out after it. */
  let fontsVer = 0;
  document.fonts?.ready?.then(() => { fontsVer++; });
  const graphemes = t => (typeof Intl !== "undefined" && Intl.Segmenter) ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t)].map(x => x.segment) : [...t];
  function balanced(widths, sp, maxW, rowsWanted) {          // best split of words into n rows: smallest widest row
    const n = widths.length; let best = null;
    const rowW = (i, j) => widths.slice(i, j).reduce((s, w) => s + w, 0) + sp * (j - i - 1);
    const tryCuts = cuts => {
      const bounds = [0, ...cuts, n], rows = [], ws = [];
      for (let k = 0; k < bounds.length - 1; k++) { if (bounds[k + 1] <= bounds[k]) return; rows.push([bounds[k], bounds[k + 1]]); ws.push(rowW(bounds[k], bounds[k + 1])); }
      const widest = Math.max(...ws); if (widest > maxW) return;
      const lonely = rows.length > 1 && rows.at(-1)[1] - rows.at(-1)[0] === 1 && n > 2 ? maxW * 0.15 : 0;
      const score = widest + lonely + (Math.max(...ws) - Math.min(...ws)) * 0.1;
      if (!best || score < best.score) best = { score, rows };
    };
    if (rowsWanted === 1) tryCuts([]);
    else if (rowsWanted === 2) for (let i = 1; i < n; i++) tryCuts([i]);
    else for (let i = 1; i < n; i++) for (let j = i + 1; j < n; j++) tryCuts([i, j]);
    return best && best.rows;
  }
  function layout(line) {
    const key = style + "|" + (line._fv ?? (line._fv = fontsVer));
    if (line._lay && line._layKey === key) return line._lay;
    let L;
    if (style === "orbit") {                     // arc over the orb: panel centre = the orb
      let px = 50; const R = () => PH * 0.5 * 0.8 + px * 0.55;
      c.font = `700 ${px}px ${FONT}`; let w = c.measureText(line.text).width;
      while (w / R() > Math.PI * 1.1 && px > 22) { px -= 2; c.font = `700 ${px}px ${FONT}`; w = c.measureText(line.text).width; }
      const r = R(), a0 = -Math.PI / 2 - w / r / 2, glyphs = []; let x = 0, wi = 0;
      for (const ch of graphemes(line.text)) { const cw = c.measureText(ch).width; if (ch === " ") wi++; glyphs.push({ ch, a: a0 + (x + cw / 2) / r, r, wi }); x += cw; }
      L = { px, glyphs };
    } else {
      const weight = style === "words" ? 800 : 600, maxW = PW * 0.9, ws = line.words.map(x => x.w);
      let px = style === "words" ? 120 : 96, rows = null;
      for (; px >= 30; px -= 4) {
        c.font = `${weight} ${px}px ${FONT}`;
        const widths = ws.map(w => c.measureText(w).width), sp = c.measureText(" ").width;
        for (let n = 1; n <= Math.min(3, ws.length) && !rows; n++) if (n * px * 1.25 <= PH * 0.86) rows = balanced(widths, sp, maxW, n);
        if (rows) break;
      }
      if (!rows) { px = 30; c.font = `${weight} ${px}px ${FONT}`; rows = [[0, ws.length]]; }
      const sp = c.measureText(" ").width, lh = px * 1.25, y0 = PH / 2 - (rows.length - 1) * lh / 2, words = [];
      rows.forEach(([i0, i1], ri) => {
        const wsz = ws.slice(i0, i1).map(w => c.measureText(w).width), rw = wsz.reduce((s, w) => s + w, 0) + sp * (wsz.length - 1);
        let x = PW / 2 - rw / 2;
        for (let i = i0; i < i1; i++) { words[i] = { x, y: y0 + ri * lh, w: wsz[i - i0] }; x += wsz[i - i0] + sp; }
      });
      L = { px, words };
    }
    line._lay = L; line._layKey = key; return L;
  }
  // draws the line at time t; returns true while something is still animating (the texture then needs refreshing)
  function paint(line, t, { mask = false, fade = 1 } = {}) {
    c.clearRect(0, 0, PW, PH);
    const L = layout(line); let busy = fade < 1;
    c.save(); c.textBaseline = "middle";
    if (style === "orbit") {
      c.font = `700 ${L.px}px ${FONT}`; c.textAlign = "center";
      const n = L.glyphs.length;
      L.glyphs.forEach((g, i) => {
        if (g.ch === " ") return;
        const at = line.words[Math.min(g.wi, line.words.length - 1)].at + 0.025 * (i % 6), age = t + LEAD - at;
        const k = mask ? 1 : easeOut(age / 0.3); if (k <= 0) { busy = true; return; } if (k < 1) busy = true;
        const r = g.r + (1 - k) * L.px * 1.2, col = colAt(i / n * 0.75);
        c.save(); c.translate(PW / 2 + Math.cos(g.a) * r, PH / 2 + Math.sin(g.a) * r); c.rotate(g.a + Math.PI / 2);
        if (mask) c.fillStyle = "#fff"; else { c.fillStyle = css(col, k * fade); c.shadowColor = css(col, 0.8 * fade); c.shadowBlur = 18; }
        c.fillText(g.ch, 0, 0); c.restore();
      });
      c.restore(); return busy;
    }
    c.textAlign = "left"; c.font = `${style === "words" ? 800 : 600} ${L.px}px ${FONT}`;
    line.words.forEach((wd, i) => {
      const p = L.words[i]; if (!p) return;
      // with aligned timing (line.sync) a word fades in right as it's sung and glows while it's being sung
      const age = t + (line.sync ? 0.04 : LEAD) - wd.at, dur = line.sync ? (style === "words" ? 0.16 : 0.2) : (style === "words" ? 0.35 : 0.45);
      const k = mask ? 1 : clamp(age / dur);
      if (k <= 0) { busy = true; return; } if (k < 1) busy = true;
      const sing = !mask && wd.end && age >= 0 ? clamp(1 - (t - wd.at) / Math.max(0.2, wd.end - wd.at + 0.15)) : 0;
      if (sing > 0) busy = true;
      const col0 = colAt((p.x + p.w / 2) / PW * 0.75), col = col0.map(v => Math.round(v + (255 - v) * 0.45 * sing));
      c.save();
      if (style === "words" && !mask) {
        const s = easeBack(age / 0.28), white = clamp(1 - age / 0.35);
        c.translate(p.x + p.w / 2, p.y); c.scale(s, s); c.translate(-(p.x + p.w / 2), -p.y);
        c.fillStyle = css(col.map(v => Math.round(v + (255 - v) * Math.max(white, 0.5 * sing))), clamp(age / 0.12) * fade);
        c.shadowColor = css(col, fade); c.shadowBlur = 24 + 40 * white;
        c.fillText(wd.w, p.x, p.y);
      } else {
        if (mask) c.fillStyle = "#fff";
        else { c.fillStyle = css(col, easeOut(k) * fade); c.shadowColor = css(col0, 0.8 * fade); c.shadowBlur = 30 * (1.6 - 0.6 * k) + 30 * sing; }
        c.fillText(wd.w, p.x, p.y + (mask ? 0 : (1 - easeOut(k)) * L.px * 0.45));
      }
      c.restore();
    });
    c.restore(); return busy;
  }

  /* ---------- where the panel lives in the world ---------- */
  function targetPose(cam) {
    const R = cam.rot || [1, 0, 0, 0, 1, 0, 0, 0, 1], off = cam.off || [0, 0, 0], d = cam.camD ?? 1777.78;
    const e = [off[0], off[1], off[2] - d], eye = [0, 1, 2].map(i => R[i * 3] * e[0] + R[i * 3 + 1] * e[1] + R[i * 3 + 2] * e[2]);
    const rt = axis(R, 0), up = axis(R, 1), fwd = axis(R, 2), orbR = cam.R ?? 220;
    if (style === "orbit") { const hh = orbR * 1.5; return { c: [0, 0, 0], rt, up, fwd, eye, D: 0, hw: hh * PW / PH, hh }; }
    const dist = Math.hypot(eye[0], eye[1], eye[2]), D = clamp(dist, 420, 1777.78);   // at the orb's depth from outside, ahead of us inside
    const pxPerUnit = (cam.focal ?? 1777.78) / D * (cam.S ?? 1);
    const hw = 0.36 * (cam.W ?? 1280) / pxPerUnit;    // about 70% of the screen wide when it appears
    return { c: add(eye, mul(fwd, D)), rt, up, fwd, eye, D, hw, hh: hw * PH / PW };
  }
  /* Following the camera: the camera movement feeds the simulation and the text moves towards a setpoint, without
     glitching. Orientation is always exactly the camera's, so the text faces you and stays upright
     even when the camera rolls; blending orientation vectors used to flip and wobble. Position and size chase their
     setpoint with a critically damped spring (a PD controller with no overshoot), stepped in small substeps so a
     slow frame can't kick it. A guard keeps the text in front of the lens when the camera overtakes it. */
  const SPRING = 9;                                   // stiffness (1/s^2); damping = 2*sqrt(k) -> settles in about 1 s
  let vel = [0, 0, 0], vSize = 0, prevTg = null, tgVel = [0, 0, 0];
  function follow(cam, dt, snap) {
    const tg = targetPose(cam);
    if (!pose || snap) { pose = { ...tg }; vel = [0, 0, 0]; vSize = 0; prevTg = tg.c; tgVel = [0, 0, 0]; return; }
    // feed-forward: the setpoint's own velocity (smoothed), so a steadily moving setpoint (racetrack curve) is tracked
    // without the constant lag a plain spring has
    if (prevTg && dt > 0) tgVel = lerp3(tgVel, mul(add(tg.c, mul(prevTg, -1)), 1 / dt), Math.min(1, dt * 6));
    prevTg = tg.c;
    pose.eye = tg.eye;
    const k = style === "orbit" ? SPRING * 4 : SPRING, d = 2 * Math.sqrt(k), n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
    let c = pose.c, hw = pose.hw;
    for (let i = 0; i < n; i++) {
      const acc = [0, 1, 2].map(j => k * (tg.c[j] - c[j]) + d * (tgVel[j] - vel[j]));
      vel = add(vel, mul(acc, h)); c = add(c, mul(vel, h));
      vSize += (k * (tg.hw - hw) - d * vSize) * h; hw += vSize * h;
    }
    if (style !== "orbit") {                          // never behind the lens or in our face: at least 60% of the setpoint's depth
      const ahead = (c[0] - tg.eye[0]) * tg.fwd[0] + (c[1] - tg.eye[1]) * tg.fwd[1] + (c[2] - tg.eye[2]) * tg.fwd[2];
      if (ahead < tg.D * 0.6) { c = add(c, mul(tg.fwd, tg.D * 0.6 - ahead)); const vf = vel[0] * tg.fwd[0] + vel[1] * tg.fwd[1] + vel[2] * tg.fwd[2]; if (vf < 0) vel = add(vel, mul(tg.fwd, -vf)); }
    }
    pose = { c, rt: tg.rt, up: tg.up, hw, hh: hw * PH / PW, eye: tg.eye };
  }
  const toWorld = (x, y) => add(pose.c, add(mul(pose.rt, pose.hw * (x / PW * 2 - 1)), mul(pose.up, pose.hh * (1 - y / PH * 2))));

  /* ---------- dissolve into world-space dust ---------- */
  function dissolve(line, t) {
    if (!pose) return;
    paint(line, t, { mask: true });
    const img = c.getImageData(0, 0, PW, PH).data;
    let n = 0; for (let i = 3; i < img.length; i += 16) if (img[i] > 140) n++;
    const step = Math.max(2, Math.ceil(Math.sqrt(n * 4 / Math.max(1, MAX_PARTS - parts.length))));
    const unit = pose.hw * 2 / PW, size = unit * step * 1.1;
    const fwd = nrm([pose.rt[1] * pose.up[2] - pose.rt[2] * pose.up[1], pose.rt[2] * pose.up[0] - pose.rt[0] * pose.up[2], pose.rt[0] * pose.up[1] - pose.rt[1] * pose.up[0]]);
    for (let y = 0; y < PH; y += step) for (let x = 0; x < PW; x += step) {
      if (img[(y * PW + x) * 4 + 3] < 140) continue;
      const p = toWorld(x, y), dx = x / PW * 2 - 1, dy = 1 - y / PH * 2;
      const col = colAt(style === "orbit" ? Math.atan2(dy, dx) / 6.283 + 0.5 : x / PW * 0.75);
      // explode towards the camera: aimed at the lens, fanning out from the panel's centre, so it blows past us
      const toEye = pose.eye ? add(pose.eye, mul(p, -1)) : mul(fwd, -pose.hw * 3), dist = Math.hypot(...toEye) || 1;
      const out = style === "orbit" ? add(mul(pose.rt, dx), mul(pose.up, dy)) : add(mul(pose.rt, dx), mul(pose.up, dy));
      const v = add(mul(toEye, (0.55 + 0.35 * Math.random()) / 1.0), mul(out, pose.hw * (0.5 + 0.4 * Math.random())));
      if (dist < 1) continue;
      parts.push({ p, v, age: 0, life: 1.3 + Math.random() * 0.8, col: col.map(x => x / 255), s: size * (0.7 + Math.random() * 0.8), ph: Math.random() * 100, u: pose.hw });
    }
    if (parts.length > MAX_PARTS * 1.4) parts.splice(0, parts.length - MAX_PARTS * 1.4);
  }
  let arr = new Float32Array(1024);
  function stepDust(dt, lv) {
    const push = 1 + 1.8 * (lv.loud ?? 0.4) + 2.5 * (lv.beat ?? 0);
    let w = 0;
    for (const q of parts) {
      q.age += dt; if (q.age >= q.life) continue;
      const s = 1 / q.u, tt = q.ph + q.age * 0.8, [x, y, z] = q.p;    // smooth swirl in world space
      const f = [Math.sin(y * s * 2.1 + tt) + Math.cos(z * s * 1.7 - tt), Math.cos(x * s * 1.9 + tt * 1.1) - Math.sin(z * s * 2.3 + tt), Math.sin(x * s * 1.3 - tt * 0.7)];
      q.v = add(mul(q.v, 0.99), mul(f, q.u * 0.2 * dt * push));
      q.p = add(q.p, mul(q.v, dt));
      parts[w++] = q;
    }
    parts.length = w;
    if (arr.length < w * 8) arr = new Float32Array(w * 8 * 2);
    parts.forEach((q, i) => { const a = Math.pow(1 - q.age / q.life, 1.6), o = i * 8;
      arr[o] = q.p[0]; arr[o + 1] = q.p[1]; arr[o + 2] = q.p[2]; arr[o + 3] = q.col[0]; arr[o + 4] = q.col[1]; arr[o + 5] = q.col[2]; arr[o + 6] = a; arr[o + 7] = q.s; });
  }

  function camUniforms(p, cam, W, H) {
    gl.uniformMatrix3fv(p.u("uCamR"), false, cam.rot || [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.uniform3fv(p.u("uOff"), cam.off || [0, 0, 0]); gl.uniform1f(p.u("uCamD"), cam.camD ?? 1777.78);
    gl.uniform1f(p.u("uFocal"), cam.focal ?? 1777.78); gl.uniform1f(p.u("uS"), cam.S ?? 1); gl.uniform2f(p.u("uRes"), W, H);
  }

  return {
    load(lrc, { time = null, at = null, words = null } = {}) { lines = parseLrc(lrc); attachWords(lines, words); timeFn = time; clock = at ?? 0; dissolved = new Set(); parts.length = 0; shown = -1; pose = null; texKey = ""; lastT = -1e9; },
    setStyle(s) { const n = LYRIC_STYLES.includes(s) ? s : "glow"; if (n !== style) { style = n; parts.length = 0; pose = null; texKey = ""; } },
    get style() { return style; },
    get count() { return lines.length; },
    /* called by ring.js in its scene pass (additive blending on, scene framebuffer bound) */
    draw({ dt, playing, cam, palette, W, H, gain, lv }) {
      if (style === "off" || !lines.length) { parts.length = 0; return; }
      if (!timeFn && playing) clock += dt;
      const t = timeFn ? timeFn() : clock;
      if (palette && palette.length >= 4) pal = palette.slice(0, 4).map(to255).map(x => lift(x, 0.2));
      const seek = t < lastT - 0.5 || t > lastT + 2; lastT = t;
      if (seek) { parts.length = 0; dissolved = new Set(lines.map((l, i) => l.end < t ? i : -1).filter(i => i >= 0)); }
      follow(cam, dt, seek || !pose);
      lines.forEach((l, i) => { if (t >= l.end && !dissolved.has(i)) { dissolved.add(i); if (t - l.end < 0.5) dissolve(l, t); } });
      const i = lines.findIndex(l => t + LEAD >= l.start && t < l.end);
      if (i >= 0) {
        const l = lines[i], fade = clamp((l.end - t) / 0.12);
        if (i !== shown) { shown = i; texKey = ""; }
        const key = `${i}|${style}`;
        if (texKey !== key || fade < 1) {                             // repaint only while the line is animating
          const busy = paint(l, t, { fade });
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          texKey = busy ? "" : key;
        }
        const p = P.panel; gl.useProgram(p); camUniforms(p, cam, W, H);
        gl.uniform3fv(p.u("uC"), pose.c); gl.uniform3fv(p.u("uRt"), mul(pose.rt, pose.hw)); gl.uniform3fv(p.u("uUp"), mul(pose.up, pose.hh));
        gl.uniform1f(p.u("uGain"), gain);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(p.u("uTex"), 0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      } else shown = -1;
      stepDust(dt, lv || {});
      if (parts.length) {
        const p = P.dust; gl.useProgram(p); camUniforms(p, cam, W, H); gl.uniform1f(p.u("uGain"), gain);
        const was = keepVao(); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, arr.subarray(0, parts.length * 8), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.POINTS, 0, parts.length);
        restore(was);
      }
    },
  };
}
