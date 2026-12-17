import { createRing, LOOKS, LOOK_OPTIONS, SHADER_NAMES, COLORS, PALETTES, TUNE } from "./ring.js";
import { FX_AMT_MAX } from "./fx/fx.js";
import { CURATED_LIST, proposeColors, createFeelMeter, lookCss, oklch, rgbToHex, basePalette } from "./fx/color.js";

const $ = id => document.getElementById(id);
const audio = $("audio");
let songs = new Map(), vocab = [], songTags = {}, songMoods = {}, palettes = [], selTag = null, editingId = null;

/* ---------- ring + audio ---------- */
let actx = null, analyser = null;
function ensureGraph() {
  if (actx) { actx.resume(); return; }
  actx = new (window.AudioContext || window.webkitAudioContext)();
  analyser = actx.createAnalyser(); analyser.fftSize = 4096; analyser.smoothingTimeConstant = 0.5;
  analyser.minDecibels = -80; analyser.maxDecibels = -18;
  actx.createMediaElementSource(audio).connect(analyser); analyser.connect(actx.destination);
}
const ring = createRing($("ring"), { analyser: () => analyser, playing: () => !audio.paused });
let lyricsFor = null;
async function loadLyrics(s) {
  lyricsFor = s.id; ring.setLyrics(null);
  try { const r = await fetch(`/api/lyrics/${s.id}`); if (r.ok && lyricsFor === s.id) { const d = await r.json(); if (lyricsFor === s.id) ring.setLyrics(d.synced || null, { time: () => audio.currentTime, words: d.words }); } } catch { /* none */ }
}
const syncIcon = () => $("playIcon").setAttribute("d", audio.paused ? "M7 4.5v15L19.5 12z" : "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z");
audio.addEventListener("play", syncIcon); audio.addEventListener("pause", syncIcon);
$("playBtn").onclick = () => { if (!audio.src) { const first = $("examples").querySelector(".ex"); if (first) first.click(); return; } ensureGraph(); audio.paused ? audio.play() : audio.pause(); };
function playSong(s) {
  ensureGraph();
  audio.src = `/api/stream/${s.id}`; loadLyrics(s);
  const startAt = s._t ?? null;
  audio.onloadedmetadata = () => { audio.currentTime = startAt ?? (audio.duration || 0) * 0.25; audio.onloadedmetadata = null; };
  audio.play().catch(() => {});
  $("nowTitle").textContent = s.title;
  const moods = (songMoods[s.id] || []).map(m => m[0]);
  $("nowSub").textContent = `${s.artist} · ${(songTags[s.id] || []).map(t => t[0]).join(", ")}${moods.length ? ` · feels ${moods.join(", ")}` : ""}`;
  for (const e of document.querySelectorAll(".ex")) e.classList.toggle("on", e.dataset.id === s.id);
  feel.reset(); feelSong = s; feelKey = ""; renderFeel();
}

/* ---------- form ---------- */
const FIELDS = ["era", "color", "secondColor", "space", "shape", "morph", "camera", "particles", "colorBy"];
for (const f of FIELDS) for (const v of LOOK_OPTIONS[f]) $("f-" + f).add(new Option(String(v), String(v)));
for (const k of Object.keys(LOOKS)) $("f-preset").add(new Option(k, k));
const DULL = ["echo", "leaks", "poster"];          // scored badly; still work in looks that use them, not offered here
for (const k of LOOK_OPTIONS.shaders) {
  if (k === "warp") $("f-shaders").append(Object.assign(document.createElement("span"), { className: "sep", textContent: "Wilder the harder the song hits:" }));
  const b = document.createElement("button"); b.type = "button"; b.textContent = SHADER_NAMES[k] || k; b.dataset.k = k; b.hidden = DULL.includes(k); b.setAttribute("aria-pressed", "false");
  b.onclick = () => { b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")); preview(); };
  $("f-shaders").append(b);
}
for (const k of LOOK_OPTIONS.colorFx) {
  const b = document.createElement("button"); b.type = "button"; b.textContent = k; b.dataset.k = k; b.setAttribute("aria-pressed", "false");
  b.onclick = () => { b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")); preview(); };
  $("f-colorFx").append(b);
}
/* ---------- options that only some looks use. Each one shows up only if ring.js has it, and is saved only when it isn't the default. ---------- */
const isPoly = space => /-cell$/.test(space);
const STEREO = { projection: "perspective", polySpin: "music", polyColor: "layer", polyNodes: true, polyPulse: true };   // the good-looking polytope setup
const EXTRAS = [
  { k: "transition", at: "shape", label: "Change style", tip: "How one shape turns into the next" },
  { k: "transitionBars", at: "shape", label: "Change length", say: v => `${v} bar${v > 1 ? "s" : ""}` },
  { k: "morphMode", at: "shape", label: "Bending" },
  { k: "projection", at: "shape", label: "4D view", poly: true, say: v => ({ classic: "classic (old)", perspective: "straight edges", stereo: "curved, nested" })[v] },
  { k: "polyPeel", at: "shape", label: "Show", poly: true, say: v => ({ off: "everything", shell: "a moving shell", layer: "layer by layer", core: "only the core" })[v] },
  { k: "polyColor", at: "shape", label: "Line colors", poly: true, say: v => ({ flow: "flowing", layer: "by layer", depth: "by depth" })[v] },
  { k: "polySpin", at: "shape", label: "Spin", poly: true, say: v => ({ drift: "slow drift", music: "with the music" })[v] },
  { k: "polyNodes", at: "shape", label: "Glowing corners", poly: true }, { k: "polyPulse", at: "shape", label: "Light pulses", poly: true },
  { k: "cameraFx", at: "camera", label: "Camera extras", multi: true },
  { k: "intensity", at: "fx", label: "Wildness", say: v => ({ auto: "follow the music", 0: "calm", 0.25: "a little", 0.5: "medium", 0.75: "wild", 1: "always full" })[v] },
  { k: "photosafe", at: "fx", label: "Limit flashing" },
  { k: "lyrics", at: "fx", label: "Lyrics", say: v => ({ glow: "glow", words: "word by word", orbit: "around the orb", off: "off" })[v] },
].filter(x => LOOK_OPTIONS[x.k]);
const extraDefault = x => x.multi ? [] : LOOK_OPTIONS[x.k][0];
for (const x of EXTRAS) {
  const opts = LOOK_OPTIONS[x.k], row = document.createElement("div"), lab = document.createElement("label");
  row.className = "field"; lab.textContent = x.label; lab.htmlFor = "x-" + x.k; if (x.tip) row.title = x.tip;
  let el;
  if (x.multi) {
    el = document.createElement("div"); el.className = "chips";
    for (const v of opts) { const b = document.createElement("button"); b.type = "button"; b.textContent = v; b.dataset.k = v; b.setAttribute("aria-pressed", "false");
      b.onclick = () => { b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")); preview(); }; el.append(b); }
    x.get = () => [...el.children].filter(b => b.getAttribute("aria-pressed") === "true").map(b => b.dataset.k);
    x.set = v => { for (const b of el.children) b.setAttribute("aria-pressed", String((v || []).includes(b.dataset.k))); };
  } else if (typeof opts[0] === "boolean") {
    el = document.createElement("input"); el.type = "checkbox"; el.style.justifySelf = "start"; el.onchange = () => preview();
    x.get = () => el.checked; x.set = v => { el.checked = v ?? opts[0]; };
  } else {
    el = document.createElement("select"); opts.forEach((v, i) => el.add(new Option(x.say?.(v) ?? String(v), String(i)))); el.onchange = () => preview();
    x.get = () => opts[+el.value]; x.set = v => { el.value = String(Math.max(0, opts.indexOf(v ?? opts[0]))); };
  }
  el.id = "x-" + x.k; x.row = row; row.append(lab, el); $("x-" + x.at).append(row);
}
const showExtras = () => { for (const x of EXTRAS) if (x.poly) x.row.hidden = !isPoly($("f-space").value); };
let carry = {};            // look keys the form has no control for: kept as they are, so nothing gets lost on save

/* ---------- your own colours: a row of swatches (1-6), each a native colour picker ---------- */
let myColors = [];
function renderColors() {
  const box = $("f-colors"); box.replaceChildren();
  myColors.forEach((c, i) => {
    const w = document.createElement("div"); w.className = "sw1";
    const inp = document.createElement("input"); inp.type = "color"; inp.value = c; inp.setAttribute("aria-label", `Color ${i + 1}`);
    inp.oninput = () => { myColors[i] = inp.value; preview(); };
    const x = document.createElement("button"); x.type = "button"; x.textContent = "×"; x.setAttribute("aria-label", `Remove color ${i + 1}`);
    x.onclick = () => { myColors.splice(i, 1); renderColors(); preview(); };
    w.append(inp, x); box.append(w);
  });
  $("addColor").disabled = myColors.length >= 6;
  $("clearColors").hidden = !myColors.length;
  $("f-color").disabled = myColors.length > 0;
}
$("addColor").onclick = () => {
  // start from the look's current colours, then keep adding hues around the wheel
  if (!myColors.length) myColors = basePalette({ ...readLook(), colors: null }, { PALETTES, COLORS }).slice(0, 4).map(rgbToHex).filter((c, i, a) => a.indexOf(c) === i);
  else myColors.push(rgbToHex(oklch(0.7, 0.2, (myColors.length * 67 + 20) % 360)));
  myColors = myColors.slice(0, 6); renderColors(); preview();
};
$("clearColors").onclick = () => { myColors = []; $("f-accentOn").checked = false; renderColors(); preview(); };
$("f-accent").oninput = () => { $("f-accentOn").checked = true; preview(); };
$("f-accentOn").onchange = preview;
function presetCard(p, onPick) {
  const b = document.createElement("button"); b.type = "button"; b.className = "preset";
  b.innerHTML = `<span class="bar"></span><span class="nm"></span>${p.why ? `<span class="why"></span>` : ""}`;
  b.querySelector(".bar").style.background = `linear-gradient(90deg, ${p.colors.join(",")} 88%, ${p.accent} 88%)`;
  b.querySelector(".nm").textContent = p.name; if (p.why) b.querySelector(".why").textContent = p.why;
  b.onclick = () => onPick(p); return b;
}
function useColors(p) {
  myColors = p.colors.slice(0, 6); $("f-accent").value = p.accent; $("f-accentOn").checked = true;
  if (p.colorFx) for (const b of $("f-colorFx").children) b.setAttribute("aria-pressed", String(p.colorFx.includes(b.dataset.k)));
  renderColors(); preview();
}
for (const c of CURATED_LIST) {
  const p = { name: c.name, colors: c.stops.map(s => rgbToHex(oklch(...s))), accent: rgbToHex(oklch(...c.accent)) };
  $("curPresets").append(presetCard(p, useColors));
}
/* feel-matched ideas for the playing song: tags + CLAP moods, then live audio once it has been heard for a while */
const feel = createFeelMeter(); let feelSong = null, feelKey = "";
function renderFeel() {
  if (!feelSong) return;
  const audioFeel = feel.read();
  const ideas = proposeColors(songTags[feelSong.id] || [], songMoods[feelSong.id] || [], audioFeel);
  const key = ideas.map(i => i.name + i.colors.join()).join("|"); if (key === feelKey) return; feelKey = key;
  $("feelHead").textContent = `For “${feelSong.title}”${audioFeel ? ` (heard: ${audioFeel.key}, energy ${Math.round(audioFeel.energy * 100)}%)` : ""}`;
  const box = $("feelPresets"); box.replaceChildren(...ideas.map(p => presetCard(p, useColors)));
}
(function feelLoop() { if (analyser && !audio.paused) feel.push(analyser); requestAnimationFrame(feelLoop); })();
setInterval(() => { const f = feel.read(); if (feelSong && !audio.paused && f && f.frames < 2400) renderFeel(); }, 6000);   // settles after ~40 s, so the ideas stop moving around
function readLook() {
  const l = { ...carry };
  for (const f of FIELDS) { const v = $("f-" + f).value; l[f] = f === "particles" ? +v : v; }
  l.shaders = [...$("f-shaders").children].filter(b => b.getAttribute("aria-pressed") === "true").map(b => b.dataset.k);
  l.motionBlur = $("f-motionBlur").checked; l.shiftOnDrops = $("f-shiftOnDrops").checked;
  if (myColors.length) l.colors = [...myColors];
  if ($("f-accentOn").checked) l.accent = $("f-accent").value;
  const fx = [...$("f-colorFx").children].filter(b => b.getAttribute("aria-pressed") === "true").map(b => b.dataset.k);
  if (fx.length) l.colorFx = fx;
  if (l.colorBy === "flow") delete l.colorBy;
  const tn = Object.fromEntries(Object.entries(tune).filter(([, v]) => v !== 1)); if (Object.keys(tn).length) l.tune = tn;
  const am = Object.fromEntries(Object.entries(fxAmt).filter(([k, v]) => v !== 1 && l.shaders.includes(k))); if (Object.keys(am).length) l.fxAmt = am;
  for (const x of EXTRAS) {
    if (x.poly && !isPoly(l.space)) continue;
    const v = x.get(); if (JSON.stringify(v) !== JSON.stringify(extraDefault(x))) l[x.k] = v;
  }
  return l;
}
function writeLook(l) {
  const base = { ...LOOKS["Classic orb"], camera: "outside", ...l };
  for (const f of FIELDS) $("f-" + f).value = String(base[f] ?? LOOK_OPTIONS[f][0]);
  for (const b of $("f-shaders").children) b.setAttribute("aria-pressed", String((base.shaders || []).includes(b.dataset.k)));
  $("f-motionBlur").checked = !!base.motionBlur; $("f-shiftOnDrops").checked = !!base.shiftOnDrops;
  myColors = Array.isArray(base.colors) ? base.colors.slice(0, 6) : []; renderColors();
  $("f-accentOn").checked = !!base.accent; if (base.accent) $("f-accent").value = base.accent;
  for (const b of $("f-colorFx").children) b.setAttribute("aria-pressed", String((base.colorFx || []).includes(b.dataset.k)));
  for (const x of EXTRAS) x.set(base[x.k]);
  tune = { ...(base.tune || {}) }; fxAmt = { ...(base.fxAmt || {}) };
  const known = new Set(["tune", "fxAmt", ...FIELDS, "shaders", "motionBlur", "shiftOnDrops", "colors", "accent", "colorFx", ...EXTRAS.map(x => x.k)]);
  carry = Object.fromEntries(Object.entries(l).filter(([k, v]) => !known.has(k) && v !== undefined));
  preview();
}
function preview() { showExtras(); renderDials(); ring.setLook(readLook()); }
$("f-space").addEventListener("change", e => {      // picking a 4D shape by hand: start from the setup that looks good
  if (isPoly(e.target.value) && LOOK_OPTIONS.projection && EXTRAS.find(x => x.k === "projection").get() === "classic")
    for (const x of EXTRAS) if (x.k in STEREO) x.set(STEREO[x.k]);
});
for (const f of [...FIELDS, "motionBlur", "shiftOnDrops"]) $("f-" + f).addEventListener("change", preview);
$("f-preset").onchange = e => { if (LOOKS[e.target.value]) writeLook(LOOKS[e.target.value]); e.target.value = ""; };

/* ---------- dials: continuous knobs on the core form (look.tune) and on each effect that's on (look.fxAmt), 1 = as designed ---------- */
let tune = {}, fxAmt = {};
const TUNE_SAY = { size: "Size", bend: "Bend", speed: "Flow speed", evolve: "Churn", react: "Bass bounce", glow: "Glow" };
const AMT_KEYS = ["warp", "echo", "chroma", "punch", "shock", "rays", "streak", "glitch", "fisheye", "nebula", "haze", "edges", "sort", "thermal", "poster", "leaks"];
function dial(label, val, min, max, onInput) {
  const row = document.createElement("div"); row.className = "dial";
  const id = "d-" + label.replace(/\W/g, ""), lab = document.createElement("label"); lab.textContent = label; lab.htmlFor = id;
  const r = document.createElement("input"); r.type = "range"; r.id = id; r.min = min; r.max = max; r.step = 0.01; r.value = val;
  const out = document.createElement("output"); out.textContent = (+val).toFixed(2);
  r.oninput = () => { out.textContent = (+r.value).toFixed(2); onInput(+r.value); ring.setLook(readLook()); };
  r.ondblclick = () => { r.value = 1; r.oninput(); };          // double-click: back to as designed
  row.append(lab, r, out); return row;
}
function renderDials() {
  const box = $("dials"); box.replaceChildren();
  box.append(Object.assign(document.createElement("div"), { className: "dialHead", textContent: "Shape (double-click a dial to reset)" }));
  for (const [k, [lo, hi]] of Object.entries(TUNE)) box.append(dial(TUNE_SAY[k] || k, tune[k] ?? 1, lo, hi, v => { tune[k] = v; }));
  const on = [...$("f-shaders").children].filter(b => b.getAttribute("aria-pressed") === "true" && AMT_KEYS.includes(b.dataset.k)).map(b => b.dataset.k);
  if (on.length) box.append(Object.assign(document.createElement("div"), { className: "dialHead", textContent: "Effect strength" }));
  for (const k of on) box.append(dial(SHADER_NAMES[k] || k, fxAmt[k] ?? 1, 0, FX_AMT_MAX, v => { fxAmt[k] = v; }));
}

/* ---------- explore: mutate the current look by a temperature, or start from a liked look; 👍/👎 are logged as data ---------- */
const temp = () => +$("temp").value;
$("temp").oninput = () => { $("tempOut").textContent = temp().toFixed(2); };
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
const pickOne = a => a[Math.floor(Math.random() * a.length)];
const chance = p => Math.random() < p;
// what the mutator may switch to: the parts that reviewed best in the Test Lab, not the whole menu
const GOOD = {
  shaders: ["rays", "grade", "soap", "ethereal", "streak", "fisheye", "chroma", "warp"],
  camera: ["outside", "orbit", "orbitdive", "topdown", "track", "trackorbit"],
  space: ["sphere", "hypersphere", "torus"], colorBy: ["flow", "height", "depth"], colorFx: ["barHue", "mono", "dynamics", "grade"],
};
const LIKED = ["Anamorphic", "Hyperwarp", "Twisted ring", "Dodecaplex", "Racetrack"];
function mutate(look, T) {
  const l = structuredClone(look), ok = (k, v) => LOOK_OPTIONS[k]?.includes(v);
  const jiggle = (v, lo, hi) => Math.max(lo, Math.min(hi, v * Math.exp(gauss() * 0.55 * T)));
  l.tune = { ...(l.tune || {}) };
  for (const [k, [lo, hi]] of Object.entries(TUNE)) if (chance(0.3 + 0.7 * T)) l.tune[k] = +jiggle(l.tune[k] ?? 1, lo, hi).toFixed(2);
  l.shaders = [...(l.shaders || [])];
  if (chance(0.45 * T)) { const k = pickOne(GOOD.shaders.filter(x => ok("shaders", x))); l.shaders = l.shaders.includes(k) ? l.shaders.filter(x => x !== k) : [...l.shaders, k]; }
  if (l.shaders.length > 4) l.shaders = l.shaders.slice(-4);                     // busy stacks reviewed poorly
  l.fxAmt = { ...(l.fxAmt || {}) };
  for (const k of l.shaders) if (AMT_KEYS.includes(k)) l.fxAmt[k] = +jiggle(l.fxAmt[k] ?? 1, 0, FX_AMT_MAX).toFixed(2);
  if (chance(0.3 * T)) { const c = pickOne(GOOD.camera.filter(x => ok("camera", x))); l.camera = c; l.cameraFx = c === "topdown" ? ["punch", "roll"] : c === "orbitdive" ? ["drift"] : []; }
  if (chance(0.35 * T)) { l.color = pickOne(LOOK_OPTIONS.color); delete l.colors; }
  if (chance(0.25 * T)) l.colorBy = pickOne(GOOD.colorBy);
  if (chance(0.25 * T)) { const k = pickOne(GOOD.colorFx); const fx = l.colorFx || []; l.colorFx = fx.includes(k) ? fx.filter(x => x !== k) : [...fx, k]; }
  if (chance(0.12 * T)) { const sp = pickOne(GOOD.space.filter(x => ok("space", x))); if (sp) l.space = sp; }
  if (chance(0.2 * T)) l.morph = pickOne(["gentle", "wild"]);
  return l;
}
let lastSource = "edit";
function doMutate() { lastSource = "mutate"; writeLook(mutate(readLook(), temp())); }
function doSurprise() {
  lastSource = "surprise";
  const mine = palettes.filter(p => !selTag || p.tags.includes(selTag)).map(p => p.look);
  const base = mine.length && chance(0.7) ? pickOne(mine) : LOOKS[pickOne(LIKED.filter(n => LOOKS[n]))];
  writeLook(mutate(base, Math.max(0.3, temp())));
}
async function vote(v) {
  const s = feelSong, look = readLook();
  $("voteStatus").textContent = v > 0 ? "👍 noted." : "👎 noted, trying another…";
  try {
    const r = await fetch("/api/lab/vote", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vote: v, look, song: s?.id || null, tags: s ? (songTags[s.id] || []) : [], at: s ? Math.round(audio.currentTime) : null, temperature: temp(), source: lastSource }) });
    const j = await r.json(); if (!r.ok) throw 0;
    $("voteStatus").textContent = (v > 0 ? "👍 noted." : "👎 noted.") + ` ${j.total} votes so far (${j.up} 👍).`;
  } catch { $("voteStatus").textContent = "Couldn't save the vote. Is the player server running?"; }
  if (v < 0) doMutate();
}
$("mutate").onclick = doMutate; $("surprise").onclick = doSurprise;
$("voteUp").onclick = () => vote(1); $("voteDown").onclick = () => vote(-1);
document.addEventListener("keydown", e => {
  if (e.target.closest("input[type=text], select, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === "m") doMutate(); else if (k === "r") doSurprise();
  else if (e.key === "ArrowUp") { e.preventDefault(); vote(1); } else if (e.key === "ArrowDown") { e.preventDefault(); vote(-1); }
  else return;
});
for (const id of ["f-shaders"]) $(id).addEventListener("click", () => { lastSource = "edit"; });

/* ---------- tags ---------- */
const palCount = tag => palettes.filter(p => p.tags.includes(tag)).length;
function renderTags() {
  const ul = $("tags"); ul.replaceChildren();
  const sorted = [...vocab].filter(v => v.songs > 0).sort((a, b) => (b.primary || b.songs * 0.5) - (a.primary || a.songs * 0.5) || b.songs - a.songs);
  for (const v of sorted) {
    const li = document.createElement("li"); li.className = "tag"; li.tabIndex = 0; li.setAttribute("aria-selected", String(v.tag === selTag));
    const n = palCount(v.tag);
    li.innerHTML = `<span class="n"></span><span class="c"></span><span class="g"></span><span class="p ${n ? "" : "none"}"></span>`;
    li.querySelector(".n").textContent = v.tag;
    li.querySelector(".c").textContent = `${v.primary || v.songs} songs`;
    li.querySelector(".g").textContent = v.songs > v.primary ? `${v.group} · ${v.primary ? `in ${v.songs} incl. mixes` : `${v.songs} songs, as a second tag`}` : v.group;
    li.querySelector(".p").textContent = n ? `${n} palette${n > 1 ? "s" : ""}` : "no palette yet";
    li.onclick = li.onkeydown = e => { if (e.type === "click" || e.key === "Enter") selectTag(v.tag); };
    ul.append(li);
  }
  const also = $("alsoTags"); also.replaceChildren();
  for (const v of sorted) {
    const l = document.createElement("label"); const cb = document.createElement("input"); cb.type = "checkbox"; cb.value = v.tag;
    l.append(cb, document.createTextNode(v.tag)); also.append(l);
  }
}
function examplesFor(tag, n = 8) {
  const ids = Object.keys(songTags).filter(id => songs.has(id) && (songTags[id][0][0] === tag || (!vocab.find(v => v.tag === tag)?.primary && songTags[id].some(t => t[0] === tag))));
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  return ids.slice(0, n).map(id => songs.get(id));
}
function renderExamples() {
  const box = $("examples"); box.replaceChildren();
  $("exHead").textContent = selTag ? `Songs tagged ${selTag}` : "Songs";
  if (!selTag) return;
  for (const s of examplesFor(selTag)) {
    const d = document.createElement("div"); d.className = "ex"; d.dataset.id = s.id; d.tabIndex = 0;
    const left = document.createElement("div"); left.style.minWidth = "0";
    left.innerHTML = `<div class="t"></div><div class="a"></div>`;
    left.querySelector(".t").textContent = s.title; left.querySelector(".a").textContent = s.artist;
    const second = (songTags[s.id] || []).slice(1).map(t => t[0]).join(", ");
    const sm = document.createElement("span"); sm.className = "s"; sm.textContent = second ? `+ ${second}` : "";
    d.append(left, sm);
    d.onclick = d.onkeydown = e => { if (e.type === "click" || e.key === "Enter") playSong(s); };
    box.append(d);
  }
}
$("reroll").onclick = renderExamples;
function selectTag(tag) {
  selTag = tag; renderTags(); renderExamples(); renderPalettes();
  if (!feelSong) {          // no song yet: ideas from the tag alone
    $("feelHead").textContent = `For ${tag} (play a song to match it more closely)`;
    $("feelPresets").replaceChildren(...proposeColors([[tag, 1]], []).map(p => presetCard(p, useColors)));
  }
  const mine = palettes.filter(p => p.tags.includes(tag));
  if (mine.length) editPalette(mine[0].id); else newPalette();
}

/* ---------- palettes ---------- */
const swatchCss = look => lookCss(look, { PALETTES, COLORS });
function renderPalettes() {
  $("palHead").textContent = selTag ? `Palettes for ${selTag}` : "Palettes";
  const box = $("palList"); box.replaceChildren();
  const mine = palettes.filter(p => !selTag || p.tags.includes(selTag));
  if (!mine.length) { const e = document.createElement("p"); e.className = "empty"; e.textContent = selTag ? "None yet. Build one below and save it." : "Pick a tag on the left."; box.append(e); return; }
  for (const p of mine) {
    const d = document.createElement("div"); d.className = "pal" + (p.id === editingId ? " editing" : "");
    const sw = document.createElement("span"); sw.className = "sw"; sw.style.background = swatchCss(p.look);
    const nm = document.createElement("span"); nm.className = "nm"; nm.textContent = p.name + (p.tags.length > 1 ? `  (+${p.tags.length - 1} tags)` : "");
    const ed = document.createElement("button"); ed.textContent = "Edit"; ed.onclick = () => editPalette(p.id);
    const del = document.createElement("button"); del.textContent = "Delete";
    del.onclick = async () => {
      if (del.dataset.confirm !== "1") { del.dataset.confirm = "1"; del.textContent = "Really?"; setTimeout(() => { del.dataset.confirm = ""; del.textContent = "Delete"; }, 2500); return; }
      palettes = palettes.filter(x => x.id !== p.id); if (editingId === p.id) newPalette();
      await savePalettes(`Deleted “${p.name}”.`);
    };
    d.append(sw, nm, ed, del); box.append(d);
  }
}
function setAlso(tags) { for (const cb of $("alsoTags").querySelectorAll("input")) cb.checked = tags.includes(cb.value) && cb.value !== selTag; }
function editPalette(id) {
  const p = palettes.find(x => x.id === id); if (!p) return;
  editingId = id; $("f-name").value = p.name; writeLook(p.look); setAlso(p.tags);
  $("editHead").textContent = `Editing “${p.name}”`; $("save").textContent = "Save changes"; $("saveNew").hidden = false;
  renderPalettes();
}
function newPalette() {
  editingId = null; $("f-name").value = ""; setAlso([]);
  $("editHead").textContent = "New palette"; $("save").textContent = "Save palette"; $("saveNew").hidden = true;
  writeLook(LOOKS["Classic orb"]); renderPalettes();
}
$("newBtn").onclick = newPalette;
async function savePalettes(msg) {
  $("status").textContent = "Saving…";
  try {
    const r = await fetch("/api/palettes", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ palettes }) });
    if (!r.ok) throw new Error(r.status);
    $("status").textContent = msg;
  } catch { $("status").textContent = "Couldn't save. Is the player server running?"; }
  renderTags(); renderPalettes();
}
async function save(asCopy) {
  if (!selTag) { $("status").textContent = "Pick a tag first."; return; }
  const name = $("f-name").value.trim() || `${selTag} ${palCount(selTag) + 1}`;
  const tags = [selTag, ...[...$("alsoTags").querySelectorAll("input:checked")].map(c => c.value).filter(t => t !== selTag)];
  if (editingId && !asCopy) {
    const p = palettes.find(x => x.id === editingId);
    Object.assign(p, { name, look: readLook(), tags });
    await savePalettes(`Saved changes to “${name}”.`);
  } else {
    const p = { id: Math.random().toString(36).slice(2, 10), name, tags, look: readLook(), made: Date.now() };
    palettes.push(p); editingId = p.id;
    await savePalettes(`Saved “${name}” for ${tags.join(", ")}.`);
    editPalette(p.id);
  }
}
$("save").onclick = () => save(false);
$("saveNew").onclick = () => save(true);

/* ---------- "Open in the live lab" from a Test Lab card: ?look=<preset name or look JSON>&from=<title> ---------- */
function openLink() {
  const q = new URLSearchParams(location.search); if (!q.has("look")) return;
  let l; try { l = JSON.parse(q.get("look")); } catch { l = q.get("look"); }
  if (typeof l === "string") l = LOOKS[l];
  else if (l?.preset) { const { preset, ...own } = l; l = { ...LOOKS[preset], ...own }; }
  $("from").hidden = false;
  if (!l || typeof l !== "object") { $("from").textContent = "That look isn't available anymore."; return; }
  writeLook(l);
  $("from").textContent = `From the Test Lab: ${q.get("from") || "a clip"}. Play a song, change anything, save it if you like it.`;
}

/* ---------- start ---------- */
(async () => {
  try {
    const [lib, tg, pl] = await Promise.all(["/api/library", "/api/tags", "/api/palettes"].map(u => fetch(u).then(r => r.json())));
    songs = new Map(lib.songs.map(s => [s.id, s])); vocab = tg.vocab; songTags = tg.songs; songMoods = tg.moods || {}; palettes = pl.palettes || [];
    if (!vocab.length) { $("nowTitle").textContent = "No tags yet"; $("nowSub").textContent = "The audio model hasn't finished tagging the library."; return; }
    renderTags();
    const first = [...vocab].sort((a, b) => b.primary - a.primary)[0];
    selectTag(first.tag);
    openLink();
    const q = new URLSearchParams(location.search);      // demo links: ?song=<id>&t=<seconds>&lyrics=<style>&look=<preset>
    if (q.has("lyrics")) { EXTRAS.find(x => x.k === "lyrics")?.set(q.get("lyrics")); preview(); }
    if (q.has("song") && songs.has(q.get("song"))) playSong({ ...songs.get(q.get("song")), _t: q.has("t") ? +q.get("t") : null });
  } catch { $("nowTitle").textContent = "Couldn't reach the player server"; }
})();
