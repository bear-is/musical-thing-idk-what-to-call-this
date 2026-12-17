/* Director: a song script (pc/song_script.py) -> a timeline the ring plays.

     const plan = direct(script, { options: LOOK_OPTIONS, tags, seed, palette, propose });
     const d = createDirector(ring, plan);
     every animation frame:  d.update(audio.currentTime, !audio.paused)
     leaving directed mode:  d.stop()

   direct() options, all optional:
     options   LOOK_OPTIONS of the ring in use. The kits below ask for the wildest thing first ("orbitdive|dive") and fall
               back to what this ring knows, so the same director gets wilder as features are added.
     tags      [[tag, score], ...] from song_tags.json (or { styles }): picks the style family. Without it, a guess.
     family    force one: dubstep, melodic, future, dnb, synthwave, hard, ambient, house
     seed      any number/string: another seed = another version of the visual. Default: the song's id.
     palette   "Glitch hop" | ["#ff2bd6", ...] | { base, drop, calm } (each a name or hex list). Default: by the song's feel.
     palettes  fx/color.js's CURATED_LIST, when the ring has it: more named palettes to choose from, matched by tag + feel.

   The plan (plain JSON):
     sections  [{ start, end, label, group, look, drop? }]   same group = the same music = the same look
     cues      [{ t, type: "look", look, cut, style, bars } | { t, type: "impact", strength, flash }]
     curve     { dt, drive[], tension[] }, holds [[from, to]]  (the dark half beat before each drop)

   Ring methods used: setLook (required); snap, setDrive, setTension, impact, directorOff (fx/director_fx.js); setIntensity (fx/fx.js);
   morphTo (fx/morph.js); cameraCut (fx/camera.js). All but setLook are optional. */

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ---------------- what kind of song ---------------- */
const FAMILIES = [
  ["melodic", /melodic dubstep|chillstep|future garage/i],
  ["dubstep", /dubstep|riddim|brostep|drumstep|trap/i],
  ["future", /future bass|kawaii|j-pop|dance-pop|synth-?pop|chiptune/i],
  ["dnb", /drum n bass|drum & bass|jungle|neurofunk|breaks/i],
  ["hard", /hardstyle|hardcore|hard trance|gabber|metal|industrial/i],
  ["synthwave", /synthwave|retrowave|darksynth|disco/i],
  ["ambient", /ambient|downtempo|new age|chill|lo-fi|classical|piano|score|ballad|folk/i],
  ["house", /house|techno|trance|electro|glitch|idm/i],
];
function familyOf(script, tags) {
  const list = (tags?.styles || (Array.isArray(tags) ? tags : [])).map(s => Array.isArray(s) ? s[0] : s);
  for (const name of list) for (const [f, re] of FAMILIES) if (re.test(name)) return f;      // best tag first
  // no tags: guess. flux = how much hits stand out (drums ~2.6+, pads < 2)
  const m = script.mood, majors = script.drops.filter(d => d.kind === "major").length;
  if ((m.flux ?? 3) < 2) return "ambient";
  if (script.tempo > 155 && majors < 2) return "dnb";
  if (majors >= 2) return script.key.mode === "minor" ? "dubstep" : "future";
  return majors ? "melodic" : "house";
}
/* where each family sits on (valence, arousal) before the song itself has a say (Palmer et al. 2013) */
const FEEL = { dubstep: [0.4, 0.95], melodic: [0.45, 0.6], future: [0.8, 0.7], dnb: [0.5, 0.9], hard: [0.3, 1], synthwave: [0.6, 0.6], ambient: [0.6, 0.15], house: [0.6, 0.6] };
const PALETTE_FEEL = {
  "Melodic dubstep": [0.4, 0.55], "Drum & bass": [0.45, 0.85], "House": [0.55, 0.5], "Future bass": [0.8, 0.7],
  "Trap": [0.15, 0.85], "Electro": [0.7, 0.8], "Chill": [0.7, 0.2], "Glitch hop": [0.55, 1.0],
};

/* ---------------- look kits ----------------
   Round 2: only looks that reviewed well in the Test Lab. Round 1 (warp/mirror/chroma/shock stacks, shake, cuts,
   shape swaps and palette flips at drops) reviewed poorly: too shaky, hard to tell what's going on.
   So: readable shapes, smooth music-locked cameras, and drops that hit with energy (drive, glow, smoke), not chaos.
   "a|b" = a if this ring has it, else b. Drops are pairs [a, b]: a on the hit, b blends in after 8 bars. */
const POLY = { projection: "stereo", polySpin: "music", polyColor: "layer", polyNodes: true, polyPulse: true, morph: "off" };
const orb = (shaders, more = {}) => ({ era: "2015", space: "sphere", morph: "gentle", particles: 400, shaders, camera: "outside", ...more });
const NEBULA = orb(["ethereal", "rays", "grade"], { particles: 250, camera: "orbit|outside" });              // was Nebula dream; the smoke was retired
const TUMBLE = orb([], { camera: "topdown|outside", cameraFx: ["punch", "roll"] });                            // Tumble 5*
const TUMBLE_RAYS = orb(["rays", "grade"], { camera: "topdown|outside", cameraFx: ["punch", "roll"] });
const SWOOP = orb(["soap"], { era: "2022", camera: "orbitdive|outside", cameraFx: ["drift"] });               // Swoop 5*
const TRACK = orb(["soap"], { era: "2022", camera: "track|skim|outside", cameraFx: ["punch"] });              // Racetrack 5* (levelled)
const LENS = orb(["fisheye", "chroma|split", "streak", "grade"], { particles: 250 });                         // Anamorphic 4*
const HYPERWARP = orb(["warp|zoom", "chroma|split"], { era: "2022", space: "hypersphere", particles: 600, camera: "dive" });   // Hyperwarp 5*
const TWIST = orb(["soap"], { era: "2022", space: "torus|sphere", morphMode: "twist", camera: "orbit|outside" });   // Twisted ring 4*
const DODECA = { ...orb([], { era: "2022", space: "120-cell|hypersphere", particles: 600, camera: "dive" }), ...POLY, polyPeel: "core" };   // Dodecaplex inside 4*
const KITS = {   // a drop's pair always shares its shape: swapping shapes mid-drop was a 2 s scribble (polytopes take that long to settle)
  dubstep:   { calm: [NEBULA, TWIST], verse: [TUMBLE, LENS], high: [SWOOP, TUMBLE_RAYS], drops: [[HYPERWARP, HYPERWARP], [TUMBLE_RAYS, SWOOP], [SWOOP, TUMBLE_RAYS]] },
  melodic:   { calm: [NEBULA, TWIST], verse: [SWOOP, TRACK], high: [TUMBLE_RAYS, SWOOP], drops: [[HYPERWARP, HYPERWARP], [SWOOP, TRACK], [TUMBLE_RAYS, SWOOP]] },
  future:    { calm: [NEBULA, TWIST], verse: [TRACK, SWOOP], high: [SWOOP, LENS], drops: [[TRACK, SWOOP], [HYPERWARP, HYPERWARP], [SWOOP, TUMBLE_RAYS]] },
  dnb:       { calm: [NEBULA, LENS], verse: [TRACK, LENS], high: [TRACK, SWOOP], drops: [[TRACK, SWOOP], [HYPERWARP, HYPERWARP]] },
  hard:      { calm: [NEBULA, LENS], verse: [TUMBLE, LENS], high: [SWOOP, TUMBLE], drops: [[HYPERWARP, HYPERWARP], [TUMBLE_RAYS, SWOOP]] },
  synthwave: { calm: [NEBULA, LENS], verse: [LENS, TRACK], high: [TRACK, LENS], drops: [[TRACK, LENS], [HYPERWARP, HYPERWARP]] },
  ambient:   { calm: [NEBULA, TWIST], verse: [NEBULA, TWIST], high: [TWIST, NEBULA], drops: [[NEBULA, NEBULA]] },
  house:     { calm: [NEBULA, TWIST], verse: [TUMBLE, TRACK], high: [SWOOP, TRACK], drops: [[SWOOP, TUMBLE_RAYS], [TRACK, SWOOP]] },
};
export const KIT_LOOKS = { NEBULA, TUMBLE, TUMBLE_RAYS, SWOOP, TRACK, LENS, HYPERWARP, TWIST, DODECA };   // DODECA: not in the kits (see above)
const REJECTED_OLD = ["5-cell", "16-cell", "24-cell", "120-cell", "600-cell"];   // only wanted with the new polytope styles

function resolver(options) {
  const has = (k, v) => !options || (options[k] || []).includes(v) && !(k === "space" && REJECTED_OLD.includes(v) && !options.projection);
  const first = (k, v) => typeof v === "string" ? v.split("|").find(x => has(k, x)) : has(k, v) ? v : undefined;
  return partial => {
    const o = { shape: "Circle", secondColor: "none", motionBlur: false, shiftOnDrops: false };
    for (const k of ["cameraFx", "colorFx"]) if (options?.[k]) o[k] = [];   // spelled out: ring.morphTo keeps keys it isn't given
    for (const [k, v] of Object.entries(partial)) {
      const r = Array.isArray(v) ? (options && !options[k] ? undefined : [...new Set(v.map(x => first(k, x)).filter(Boolean))]) : first(k, v);
      if (r !== undefined) o[k] = r;
    }
    if (o.space && partial.morph === "off" && !/cell/.test(o.space)) o.morph = "wild";   // a fallback space still has to move
    return o;
  };
}

function rngOf(seed) {
  let h = 2166136261; for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return () => { h = (h + 0x6D2B79F5) >>> 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/* palettes -> { base, drop, calm }, each a bit of look: { color } or { colors }, plus colour behaviours. The build and the
   drop get palettes of clearly different hue, so the drop also hits in colour. */
const TAG = { dubstep: "dubstep", melodic: "melodic dubstep", future: "future bass", dnb: "drum & bass", hard: "hardstyle", synthwave: "synthwave", ambient: "ambient", house: "house" };
const BUILTIN = { "Melodic dubstep": 255, "Drum & bass": 30, "House": 205, "Future bass": 330, "Trap": 10, "Electro": 130, "Chill": 320, "Glitch hop": 180 };   // rough hue
function palettesOf(script, fam, { palette, palettes, tags, options }, rnd) {
  const toLook = p => Array.isArray(p) ? { colors: p } : typeof p === "string" ? { color: p } : p;
  const fx = list => options?.colorFx ? { colorFx: list } : {};
  const dress = (b, d, c) => ({ base: { ...b, ...fx(["dynamics"]) }, drop: { ...d, ...fx(["dynamics"]) }, calm: { ...c, ...fx(["dynamics", "grade"]) } });
  if (palette) {
    const p = typeof palette === "object" && !Array.isArray(palette) ? palette : { base: palette };
    return dress(toLook(p.base), toLook(p.drop || p.base), toLook(p.calm || p.base));
  }
  const [pv, pa] = FEEL[fam], v = lerp(pv, script.mood.valence, 0.35), a = lerp(pa, script.mood.arousal, 0.35);
  const weight = Object.fromEntries(Array.isArray(tags) && tags.length ? tags : [[TAG[fam], 1]]);
  const all = Object.entries(PALETTE_FEEL).map(([name, [x, y]]) => ({ name, v: x, a: y, hue: BUILTIN[name], aff: 0 }))
    .concat((palettes || []).map(p => ({ name: p.name, v: (p.va[0] + 1) / 2, a: (p.va[1] + 1) / 2, hue: p.stops[1][2], aff: p.tags.reduce((s, t) => s + (weight[t] || 0), 0) })))
    .filter(p => !options || options.color.includes(p.name));
  const rank = (tv, ta) => all.map(p => [Math.hypot(p.v - tv, p.a - ta) - 0.3 * Math.min(1, p.aff) + 0.3 * rnd(), p]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
  const base = rank(v, a - 0.1)[0], hueGap = p => Math.abs(((p.hue - base.hue) % 360 + 540) % 360 - 180);
  return dress({ color: base.name }, { color: base.name }, { color: base.name });   // one palette per song: flips on drops reviewed poorly
}

/* ---------------- plan ---------------- */
const CALM = ["intro", "breakdown", "outro"];

export function direct(script, opts = {}) {
  const { options = null, tags = null, seed = script.id ?? 0, dt = 0.1 } = opts;
  const fam = KITS[opts.family] ? opts.family : familyOf(script, tags), kit = KITS[fam], calmSong = fam === "ambient";
  const rnd = rngOf(seed), resolve = resolver(options), pal = palettesOf(script, fam, opts, rnd);
  const bars = script.bars.t, bar = script.barLen, hold = clamp(bar / 8, 0.22, 0.45);   // half a beat of darkness

  // ---- which sections are drops. Ambient has none; a song without real drops gets "soft" ones where its energy steps up.
  const major = new Map(script.drops.filter(d => d.kind === "major").map(d => [d.t.toFixed(2), d]));
  const S = script.sections.map(s => ({ start: s.start, end: s.end, label: s.label, group: s.group ?? -1, energy: s.energy }));
  for (const s of S) {
    const d = major.get(s.start.toFixed(2));
    if (d && !calmSong) s.drop = { kind: "major", strength: d.strength };
    else if (s.label === "drop" && (calmSong || !s.drop)) s.label = "high";
    if (calmSong && s.label === "build") s.label = "verse";
  }
  if (!calmSong && !S.some(s => s.drop)) {
    const steps = S.map((s, k) => ({ s, up: k ? s.energy - S[k - 1].energy : 0 })).filter(x => x.up > 0.05 && x.s.energy > 0.7 && x.s.start > 8).sort((a, b) => b.up - a.up);
    const got = [];
    for (const { s } of steps) if (got.length < 3 && got.every(g => Math.abs(g.start - s.start) > 30)) { s.label = "drop"; s.drop = { kind: "soft", strength: 1 }; got.push(s); }
  }
  const drops = S.filter(s => s.drop), lastDrop = drops.length > 1 ? drops[drops.length - 1] : null;

  // ---- looks: one per (label, group), so a repeat comes back looking the same; the last drop escalates
  const off = { calm: Math.floor(rnd() * 2), verse: Math.floor(rnd() * 2), high: Math.floor(rnd() * 2), drops: Math.floor(rnd() * kit.drops.length) };
  const book = new Map(), count = { calm: 0, verse: 0, high: 0, drops: 0 };
  const pick = (kind, group) => {
    const key = kind + group;
    if (!book.has(key)) book.set(key, kit[kind][(off[kind] + count[kind]++) % kit[kind].length]);
    return book.get(key);
  };
  const paint = (partial, p) => ({ ...resolve(partial), ...p });
  let prev = null, prevAt = -1e9;
  S.forEach((s, k) => {
    const gap = s.start - prevAt;
    if (s.drop) {
      const [a, b] = pick("drops", s.group), esc = s === lastDrop ? { shiftOnDrops: true } : {};
      s.look = paint({ ...a, ...esc }, pal.drop); s.lookB = paint({ ...b, ...esc }, pal.drop);
    } else if (s.label === "build" && prev && S[k - 1].label !== "drop") s.look = prev;             // a build tightens the look it grew from
    else if (prev && gap < 8 * bar && !["breakdown", "drop"].includes(s.label) && S[k - 1].label !== "drop") s.look = prev;   // no flicker between short sections
    else if (CALM.includes(s.label)) s.look = paint(pick("calm", 0), pal.calm);
    else if (s.label === "high") s.look = paint(pick("high", s.group), pal.base);
    else s.look = paint(pick("verse", s.label === "build" ? -2 : s.group), pal.base);
    if (!same(s.look, prev)) prevAt = s.start;
    prev = s.look;
  });

  // ---- cues
  const cues = [], at = t => bars.findIndex(x => x >= t - 0.05);
  let cur = null;
  const lookCue = (t, look, more) => { if (!same(look, cur)) cues.push({ t, type: "look", look, ...more }); cur = look; };
  S.forEach((s, k) => {
    const afterDrop = k > 0 && S[k - 1].drop;
    lookCue(k ? s.start : 0, s.look, { cut: !k, style: "fade", bars: s.drop ? 1 : 2 });   // no hard cuts
    if (!s.drop) return;
    cues.push({ t: s.start, type: "impact", strength: s.drop.kind === "soft" ? 0.6 : s === lastDrop ? 1.25 : 1, flash: s.drop.kind === "soft" ? 0.25 : 0.5 });
    const b0 = at(s.start), step = bar > 2.4 ? 4 : 8;                     // about 13-18 s a phrase
    for (let b = b0 + step, n = 1; b < bars.length && bars[b] < s.end - 3 * bar; b += step, n++) {   // phrase change: blend to the other look on the downbeat
      lookCue(bars[b], n % 2 ? s.lookB : s.look, { cut: false, style: "fade", bars: 2 });
      cues.push({ t: bars[b], type: "impact", strength: 0.45, flash: 0 });
    }
  });
  if (!calmSong) for (const d of script.drops) if (d.kind !== "major" && !cues.some(c => Math.abs(c.t - d.t) < 2 * bar)) cues.push({ t: d.t, type: "impact", strength: 0.35, flash: 0 });
  cues.sort((x, y) => x.t - y.t);   // stable: at the same time the look comes before its impact

  // ---- curves
  const n = Math.ceil(script.duration / dt) + 1, drive = new Array(n), tension = new Array(n).fill(0), holds = [];
  const E = script.bars.energy, L = script.bars.low;
  let b = 0, k = 0;
  for (let i = 0; i < n; i++) {
    const t = i * dt;
    while (b < bars.length - 1 && bars[b + 1] <= t) b++;
    while (k < S.length - 1 && S[k + 1].start <= t) k++;
    const nb = Math.min(bars.length - 1, b + 1), f = clamp((t - bars[b]) / bar), e = lerp(E[b], E[nb], f), s = S[k];
    let x = 0.15 + 0.5 * e;
    if (s.drop) x = Math.max(x, (s.drop.kind === "soft" ? 0.7 : 0.8) + 0.12 * L[b] + (s === lastDrop ? 0.08 : 0));
    else if (s.label === "high") x = Math.max(x, 0.6);
    else if (CALM.includes(s.label)) x = Math.min(x, 0.25);
    drive[i] = clamp(calmSong ? 0.1 + 0.3 * e : x);
  }
  const sm = drive.slice();
  for (let i = 1; i < n; i++) sm[i] = sm[i - 1] + (drive[i] - sm[i - 1]) * (drive[i] > sm[i - 1] ? 0.5 : 0.2);
  for (const s of drops) {
    if (s.drop.kind !== "major") continue;
    holds.push([s.start - hold, s.start]);
    const bd = script.builds.find(x => Math.abs(x.drop - s.start) < 0.05); if (!bd) continue;
    for (let i = Math.max(0, Math.floor(bd.start / dt)); i < n && i * dt < bd.end; i++) {
      const x = clamp((i * dt - bd.start) / (bd.end - bd.start));
      tension[i] = Math.pow(x, 1.6) * (0.7 + 0.3 * bd.strength);
      sm[i] = Math.min(sm[i], lerp(0.3, 0.48, x));                      // hold back, so the drop has somewhere to go
    }
    const i0 = Math.ceil(s.start / dt); for (let i = i0; i < i0 + 5 && i < n; i++) sm[i] = Math.max(sm[i], 0.85);   // no ramp into a drop
  }
  const r3 = a => a.map(v => Math.round(v * 1000) / 1000);
  return { version: 2, song: script.id, family: fam, seed, duration: script.duration, palette: pal,
    sections: S.map(({ lookB, ...s }) => s), cues, holds, curve: { dt, drive: r3(sm), tension: r3(tension) } };
}

/* ---------------- live playback ----------------
   Everything is a function of song time. A seek lands in the right look with no leftover hits; a pause lets go of the
   pre-drop darkness, so pausing there never leaves a black screen. */
const sample = (arr, dt, t) => { const x = clamp(t / dt, 0, arr.length - 1), i = Math.min(arr.length - 2, Math.floor(x)); return lerp(arr[i], arr[i + 1], x - i); };

export function createDirector(ring, plan, { latency = 0 } = {}) {
  let last = null, ci = 0, movedAt = 0;
  const before = ring.getLook?.(), K = plan.curve;
  function show(c, seeking) {
    if (seeking || (c.cut && !ring.morphTo)) { ring.setLook(c.look); ring.snap?.(); return; }
    const now = ring.getLook?.();
    if (ring.morphTo && (c.cut || now?.space !== c.look.space)) ring.morphTo(c.look, { style: c.style, bars: c.bars });
    else ring.setLook(c.look);
    if (c.cut) ring.cameraCut?.({ at: "now" });
  }
  function seek(t) {
    ci = plan.cues.findIndex(c => c.t > t); if (ci < 0) ci = plan.cues.length;
    const c = plan.cues.slice(0, ci).filter(x => x.type === "look").pop() || plan.cues.find(x => x.type === "look");
    if (c) show(c, true);
  }
  function macros(t, live) {
    const x = sample(K.drive, K.dt, t), dark = live && plan.holds.some(([a, b]) => t >= a && t < b);
    ring.setDrive?.(x); ring.setIntensity?.(x);
    ring.setTension?.(live ? (dark ? 1 : sample(K.tension, K.dt, t)) : 0, dark ? 1 : 0);
  }
  return {
    plan,
    update(audioT, playing = true) {
      const t = Math.max(0, audioT - latency), now = performance.now();
      const jumped = last === null || t < last - 0.05 || t > last + 1;
      if (jumped) seek(t);
      if (jumped || t !== last) movedAt = now;
      const live = playing && now - movedAt < 250;                       // a stalled clock counts as paused
      while (ci < plan.cues.length && plan.cues[ci].t <= t) {
        const c = plan.cues[ci++];
        if (c.type === "look") show(c, false); else ring.impact?.(c.strength, { flash: c.flash });
      }
      macros(t, live);
      last = jumped ? t : Math.max(last, t);                              // audio clocks can step back a few ms
    },
    /** hand the ring back: the look from before, macros off, fx intensity automatic */
    stop() { ring.directorOff?.(); ring.setIntensity?.(null); if (before) { ring.setLook(before); ring.snap?.(); } last = null; },
  };
}
