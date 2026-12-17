/* Music player web app. Full-screen visualizer by default; Q flies it into a card and brings in the library shell.
   Talks to server.py (see its docstring for the API). User data (notes, likes, removals) is written by the server. */
import { createRing, LOOKS, LOOK_OPTIONS, COLORS, PALETTES } from "./ring.js";
import { lookCss } from "./fx/color.js";

const $ = id => document.getElementById(id);
const audio = $("audio");
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const fold = s => (s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
const fmt = t => !isFinite(t) || t < 0 ? "0:00" : `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const api = async (url, opts = {}) => {
  const r = await fetch(url, opts.body ? { ...opts, headers: { "Content-Type": "application/json" }, body: JSON.stringify(opts.body) } : opts);
  if (!r.ok) throw new Error((await r.text().catch(() => "")) || r.status);
  return r.json();
};
const post = (url, body, method = "POST") => api(url, { method, body });
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

/* ---------------- toasts + context menu ---------------- */
function toast(msg, action) {
  const t = el("div", "toast"); t.append(document.createTextNode(msg));
  if (action) { const b = el("button", "", esc(action.label)); b.onclick = () => { action.run(); close(); }; t.append(b); }
  $("toasts").append(t);
  const close = () => { t.classList.add("out"); setTimeout(() => t.remove(), 300); };
  setTimeout(close, action ? 5000 : 2600);
}
function menu(items, x, y) {
  const m = $("menu"); m.replaceChildren();
  for (const it of items) {
    if (it === "-") { m.append(el("hr")); continue; }
    const b = el("button", it.danger ? "danger" : "", esc(it.label)); b.setAttribute("role", "menuitem");
    b.onclick = () => { hideMenu(); it.run(); }; m.append(b);
  }
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + "px"; m.style.top = Math.min(y, innerHeight - r.height - 8) + "px";
  m.querySelector("button")?.focus();
}
const hideMenu = () => { $("menu").hidden = true; };
addEventListener("pointerdown", e => { if (!e.target.closest("#menu")) hideMenu(); });

/* ---------------- library + feedback ---------------- */
let songs = [], byId = new Map(), feedback = {};
const artistsOf = s => (s.artist || "Unknown").split(/\s*,\s*|\s+&\s+|\s+x\s+(?=[A-Z])/).map(a => a.trim()).filter(Boolean);
async function loadLibrary() {
  const data = await api("/api/library");
  songs = data.songs.map(s => ({ ...s, _hay: fold(`${s.title} ${s.artist} ${s.album}`), _t: fold(s.title), _a: fold(s.artist), _artists: artistsOf(s) }));
  byId = new Map(songs.map(s => [s.id, s]));
  try { feedback = await api("/api/feedback"); } catch { feedback = {}; }
}
const isLiked = id => feedback[id]?.kind === "like", isDisliked = id => feedback[id]?.kind === "dislike";
async function setFeedback(s, kind) {
  const prev = feedback[s.id]?.kind;
  const k = prev === kind ? "clear" : kind;
  try { await post("/api/feedback", { id: s.id, kind: k }); } catch { toast("Couldn't save that"); return; }
  if (k === "clear") delete feedback[s.id]; else feedback[s.id] = { kind: k, at: Date.now() / 1000 };
  if (k === "like") toast(`Liked “${s.title}”`);
  else if (k === "dislike") toast(`“${s.title}” is in the removal queue (you confirm later)`, { label: "Undo", run: () => setFeedback(s, "dislike") });
  syncNp(); refreshRows();
}
const search = q => {
  const tokens = fold(q).split(/\s+/).filter(Boolean);
  if (!tokens.length) return songs;
  const whole = tokens.join(" "), out = [];
  for (const s of songs) {
    if (!tokens.every(t => s._hay.includes(t))) continue;
    let score = 0;
    if (s._t.startsWith(whole)) score += 6; else if (s._t.includes(whole)) score += 3;
    if (s._a.startsWith(whole)) score += 4; else if (s._a.includes(whole)) score += 2;
    out.push([score, s]);
  }
  return out.sort((a, b) => b[0] - a[0]).map(x => x[1]);
};

/* ---------------- art ---------------- */
const hue = str => { let h = 0; for (const c of str || "") h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; };
function artEl(s, cls = "art", label) {
  const d = el("div", cls), key = label || s?.artist || "?";
  d.style.setProperty("--ph", `linear-gradient(135deg, hsl(${hue(key)} 55% 32%), hsl(${(hue(key) + 50) % 360} 60% 16%))`);
  d.append(el("span", "ph", esc(key.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2).toUpperCase())));
  if (s?.art) { const img = new Image(); img.loading = "lazy"; img.alt = ""; img.src = `/api/art/${s.id}`; img.onerror = () => img.remove(); d.append(img); }
  return d;
}

/* ---------------- audio graph + playback ---------------- */
let actx = null, analyser = null, gain = null;
function ensureAudio() {
  if (actx) { actx.resume(); return; }
  actx = new (window.AudioContext || window.webkitAudioContext)();
  analyser = actx.createAnalyser(); analyser.fftSize = 4096; analyser.smoothingTimeConstant = 0.5;
  analyser.minDecibels = -80; analyser.maxDecibels = -18;
  gain = actx.createGain(); gain.gain.value = muted ? 0 : volume;            // volume after the analyser: the visualizer ignores it
  actx.createMediaElementSource(audio).connect(analyser); analyser.connect(gain); gain.connect(actx.destination);
}
let queue = [], qi = -1, current = null, shuffle = store.get("shuffle", false), repeat = store.get("repeat", "off");
let volume = store.get("volume", 0.9), muted = false, playStart = 0;
const setGain = () => { if (gain) gain.gain.setTargetAtTime(muted ? 0 : volume * volume, actx.currentTime, 0.03); paintVol(); };
function playList(list, i = 0) {
  if (!list.length) return;
  let order = list.slice(), start = order[i];
  if (shuffle) { order.splice(i, 1); for (let k = order.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [order[k], order[j]] = [order[j], order[k]]; } order.unshift(start); i = 0; }
  queue = order; qi = i; ensureAudio(); load(queue[qi], true); renderQueueBits();
}
function logListen(event) { if (current) post("/api/listen", { id: current.id, event, at: audio.currentTime || 0, dur: audio.duration || 0 }).catch(() => {}); }
function load(s, autoplay, at = 0) {
  if (current && current !== s && audio.currentTime > 3 && audio.duration && audio.currentTime < audio.duration * 0.85) logListen("skip");
  current = s; audio.src = `/api/stream/${s.id}`;
  if (at) audio.addEventListener("loadedmetadata", () => { audio.currentTime = at; }, { once: true });
  applyLook(); loadLyrics(s);
  if (autoplay) { audio.play().catch(() => {}); playStart = Date.now(); logListen("play"); }
  syncNp(); refreshRows(); renderQueueBits();
  document.title = `${s.title} · ${s.artist}`;
  if ("mediaSession" in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: s.title, artist: s.artist, album: s.album || "", artwork: s.art ? [{ src: `/api/art/${s.id}`, sizes: "512x512" }] : [] });
  if (autoplay) hello(s);
  saveSession();
}
function toggle() {
  if (!current) { const list = viewSongs.length ? viewSongs : songs; playList(list, 0); return; }
  ensureAudio(); audio.paused ? audio.play() : audio.pause();
}
function next(auto = false) {
  if (auto && repeat === "one") { audio.currentTime = 0; audio.play(); return; }
  if (qi < queue.length - 1) { qi++; load(queue[qi], true); }
  else if (repeat === "all" && queue.length) { qi = 0; load(queue[0], true); }
  else if (auto) { audio.pause(); }
}
function prev() { if (audio.currentTime > 3 || qi <= 0) audio.currentTime = 0; else { qi--; load(queue[qi], true); } }
audio.addEventListener("ended", () => { logListen("finish"); next(true); });
const playNext = s => { if (!current) return playList([s]); queue.splice(qi + 1, 0, s); renderQueueBits(); toast(`“${s.title}” plays next`); saveSession(); };
const addToQueue = s => { if (!current) return playList([s]); queue.push(s); renderQueueBits(); toast(`Added “${s.title}” to the queue`); saveSession(); };
const syncPlaying = () => { document.body.classList.toggle("playing", !audio.paused); document.body.classList.toggle("paused", !!current && audio.paused); idleKick(); };
audio.addEventListener("play", syncPlaying); audio.addEventListener("pause", syncPlaying);
document.addEventListener("click", e => { const b = e.target.closest("[data-act]"); if (b) ({ toggle, next: () => next(), prev })[b.dataset.act](); });
function saveSession() { store.set("session", { q: queue.slice(Math.max(0, qi - 50), qi + 200).map(s => s.id), qi: Math.min(qi, 50), t: audio.currentTime || 0 }); }
setInterval(() => { if (current && !audio.paused) saveSession(); }, 5000);

/* shuffle / repeat / volume */
function paintModes() { $("shuffleBtn").setAttribute("aria-pressed", String(shuffle)); $("repeatBtn").dataset.mode = repeat; $("repeatBtn").title = `Repeat: ${repeat} (R)`; }
$("shuffleBtn").onclick = () => {
  shuffle = !shuffle; store.set("shuffle", shuffle); paintModes();
  if (current && queue.length > qi + 1) {                     // reshuffle what's left, keep what's playing
    const rest = queue.slice(qi + 1);
    if (shuffle) for (let k = rest.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [rest[k], rest[j]] = [rest[j], rest[k]]; }
    queue = [...queue.slice(0, qi + 1), ...rest]; renderQueueBits();
  }
  toast(shuffle ? "Shuffle on" : "Shuffle off");
};
$("repeatBtn").onclick = () => { repeat = { off: "all", all: "one", one: "off" }[repeat]; store.set("repeat", repeat); paintModes(); toast(`Repeat ${repeat === "one" ? "this song" : repeat}`); };
const paintVol = () => { $("vol").style.setProperty("--p", `${(muted ? 0 : volume) * 100}%`); $("muteBtn").classList.toggle("muted", muted || volume === 0); };
$("muteBtn").onclick = () => { muted = !muted; setGain(); };
const setVolume = v => { volume = Math.max(0, Math.min(1, v)); muted = false; store.set("volume", volume); setGain(); };

/* draggable tracks: seek (bar + full screen) and volume */
function dragTrack(track, onMove, onEnd) {
  track.addEventListener("pointerdown", e => {
    track.setPointerCapture(e.pointerId); track.classList.add("drag");
    const at = ev => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)); };
    onMove(at(e));
    const move = ev => onMove(at(ev)), up = ev => { track.classList.remove("drag"); track.removeEventListener("pointermove", move); track.removeEventListener("pointerup", up); onEnd?.(at(ev)); };
    track.addEventListener("pointermove", move); track.addEventListener("pointerup", up);
  });
}
let seeking = null;
for (const t of document.querySelectorAll("[data-seek]")) dragTrack(t, p => { seeking = p; paintTime(); }, p => { if (audio.duration) audio.currentTime = p * audio.duration; seeking = null; });
dragTrack($("vol"), setVolume);
function paintTime() {
  const d = audio.duration || 0, p = seeking ?? (d ? audio.currentTime / d : 0);
  for (const t of document.querySelectorAll("[data-seek]")) t.style.setProperty("--p", `${p * 100}%`);
  for (const c of document.querySelectorAll("[data-cur]")) c.textContent = fmt(seeking != null ? seeking * d : audio.currentTime);
  for (const c of document.querySelectorAll("[data-dur]")) c.textContent = fmt(d);
}
audio.addEventListener("timeupdate", () => {
  paintTime();
  if ("mediaSession" in navigator && audio.duration && navigator.mediaSession.setPositionState) try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: audio.currentTime, playbackRate: 1 }); } catch { /* ignore */ }
});
audio.addEventListener("durationchange", paintTime);
if ("mediaSession" in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler("play", () => audio.play()); ms.setActionHandler("pause", () => audio.pause());
  ms.setActionHandler("nexttrack", () => next()); ms.setActionHandler("previoustrack", prev);
  ms.setActionHandler("seekto", d => { audio.currentTime = d.seekTime; });
}

/* ---------------- visualizer, looks, lyrics ---------------- */
let ring = null;
try { ring = createRing($("ring"), { analyser: () => analyser, playing: () => !audio.paused }); } catch (e) { console.warn("Visualizer off:", e); }
const viz = { look: store.get("look", "Dream bubble"), camera: store.get("camera", ""), lyrics: store.get("lyricStyle", ""), intensity: store.get("intensity", ""), photosafe: store.get("photosafe", true) };
if (!LOOKS[viz.look]) viz.look = "Classic orb";
let lyricsOn = store.get("lyricsOn", true);
function applyLook() {
  const own = current && current._look;
  const look = { ...(own ? { ...LOOKS["Classic orb"], ...own } : LOOKS[viz.look]) };
  if (viz.camera) look.camera = viz.camera;
  if (viz.lyrics) look.lyrics = viz.lyrics;
  if (viz.intensity !== "") look.intensity = viz.intensity === "auto" ? "auto" : +viz.intensity;
  look.photosafe = viz.photosafe;
  if (!lyricsOn) look.lyrics = "off";
  ring?.setLook(look);
}
function paintLyricsToggle() {
  for (const b of [$("lyricsToggle"), ...document.querySelectorAll("[data-lyr-toggle]")]) {
    b.setAttribute("aria-pressed", String(lyricsOn));
    b.innerHTML = b.id ? `<span class="dot"></span>Lyrics <b>${lyricsOn ? "on" : "off"}</b>` : `<span class="dot"></span>Lyrics`;
  }
}
const toggleLyrics = () => { lyricsOn = !lyricsOn; store.set("lyricsOn", lyricsOn); paintLyricsToggle(); applyLook(); toast(lyricsOn ? "Lyrics on" : "Lyrics off"); };
$("lyricsToggle").onclick = toggleLyrics;
for (const b of document.querySelectorAll("[data-lyr-toggle]")) b.onclick = toggleLyrics;
let lyricsFor = null;
async function loadLyrics(s) {
  lyricsFor = s.id; ring?.setLyrics(null);
  try { const d = await api(`/api/lyrics/${s.id}`); if (lyricsFor === s.id) ring?.setLyrics(d.synced || null, { time: () => audio.currentTime, words: d.words }); } catch { /* none */ }
}
/* the UI takes its accent from the visualizer's live palette */
const toHex = c => "#" + c.map(v => Math.round(Math.max(0, Math.min(1, v > 1.5 ? v / 255 : v)) * 255).toString(16).padStart(2, "0")).join("");
const lum = c => { const [r, g, b] = c.map(v => (v > 1.5 ? v / 255 : v)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const sat = c => { const v = c.map(x => (x > 1.5 ? x / 255 : x)); return Math.max(...v) - Math.min(...v); };
setInterval(() => {
  const pal = ring?.live?.()?.pal; if (!pal || pal.length < 2) return;
  const ranked = pal.slice().sort((a, b) => (sat(b) + lum(b) * 0.6) - (sat(a) + lum(a) * 0.6));
  const lift = c => c.map(v => { const x = v > 1.5 ? v / 255 : v; return x + (1 - x) * 0.25; });
  const a = lift(ranked[0]), b = lift(ranked[1]), root = document.documentElement.style;
  root.setProperty("--acc", toHex(a)); root.setProperty("--acc2", toHex(b));
  root.setProperty("--acc-ink", lum(a) > 0.55 ? "#08080e" : "#ffffff");
}, 700);

/* ---------------- modes: full-screen visualizer <-> shell (Q) ---------------- */
let mode = store.get("mode2", "immersive");
function placeStage() {
  const root = document.documentElement.style, st = $("stage").style;
  root.setProperty("--vw", innerWidth); root.setProperty("--vh", innerHeight);
  if (mode === "immersive") { st.setProperty("--tx", "0px"); st.setProperty("--ty", "0px"); st.setProperty("--s", "1"); st.setProperty("--r", "0px"); return; }
  // the card's final spot from layout offsets (they ignore transforms: the panel may still be sliding in)
  const slot = $("slot"); let x = 0, y = 0;
  for (let n = slot; n; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
  if (!slot.offsetWidth) return;
  const s = slot.offsetWidth / innerWidth;
  st.setProperty("--tx", x + "px"); st.setProperty("--ty", y + "px"); st.setProperty("--s", String(s)); st.setProperty("--r", (14 / s) + "px");
}
function setMode(m) {
  mode = m; store.set("mode2", m);
  document.body.classList.toggle("immersive", m === "immersive"); document.body.classList.toggle("shell", m === "shell");
  requestAnimationFrame(() => requestAnimationFrame(placeStage));
  idleKick();
}
const toggleMode = () => setMode(mode === "immersive" ? "shell" : "immersive");
addEventListener("resize", () => { placeStage(); });
new ResizeObserver(() => placeStage()).observe($("slot"));
$("slot").onclick = () => setMode("immersive");
$("stage").onclick = () => { if (mode === "shell") setMode("immersive"); };
$("immShrink").onclick = () => setMode("shell");
$("fullBtn").onclick = () => setMode("immersive");
let idleT = 0;
function idleKick() {
  document.body.classList.remove("idle"); clearTimeout(idleT);
  if (mode === "immersive" && !audio.paused) idleT = setTimeout(() => document.body.classList.add("idle"), 2800);
}
for (const ev of ["pointermove", "pointerdown", "keydown", "wheel"]) addEventListener(ev, idleKick, { passive: true });
function hello(s) {
  if (mode !== "immersive") return;
  $("helloTitle").textContent = s.title; $("helloArtist").textContent = s.artist;
  const h = $("immHello"); h.classList.remove("show"); void h.offsetWidth; h.classList.add("show");
}

/* ---------------- now playing (bar, full screen, right panel) ---------------- */
function syncNp() {
  const s = current;
  for (const [t, a] of [["barTitle", "barArtist"], ["immTitle", "immArtist"]]) { $(t).textContent = s ? s.title : "Nothing playing"; $(a).textContent = s ? (s.album ? `${s.artist} · ${s.album}` : s.artist) : "—"; }
  $("npTitle").textContent = s ? s.title : "Nothing playing";
  $("npArtist").replaceChildren(...(s ? s._artists.flatMap((a, i) => { const b = el("button", "", esc(a)); b.onclick = () => go("artist", a); return i ? [document.createTextNode(", "), b] : [b]; }) : [document.createTextNode("—")]));
  for (const id of ["barArt", "immArt"]) $(id).replaceWith(Object.assign(s ? artEl(s) : el("div", "art"), { id }));
  $("likeBtn").classList.toggle("on", !!s && isLiked(s.id)); $("dislikeBtn").classList.toggle("on", !!s && isDisliked(s.id));
}
$("likeBtn").onclick = () => current && setFeedback(current, "like");
$("dislikeBtn").onclick = () => current && setFeedback(current, "dislike");
$("editLyricsBtn").onclick = () => current ? openLyricsEditor() : toast("Play a song first");
$("noteBtn").onclick = () => openNote(); $("immNote").onclick = () => openNote();
function renderQueueBits() {
  const n = Math.max(0, queue.length - qi - 1);
  $("qCount").hidden = !n; $("qCount").textContent = n;
  const ul = $("upNext"); ul.replaceChildren();
  for (let i = qi + 1; i < Math.min(queue.length, qi + 30); i++) {
    const s = queue[i], li = el("li"), tx = el("div"); tx.style.minWidth = "0";
    tx.append(el("div", "mt", esc(s.title)), el("div", "ms", esc(s.artist)));
    li.append(artEl(s), tx); li.onclick = () => { qi = i; load(s, true); };
    ul.append(li);
  }
  if (!n) ul.append(el("li", "ms", "Nothing queued"));
  if (route.view === "queue") render();
}

/* ---------------- song rows ---------------- */
let viewSongs = [];
function songMenu(s, x, y, ctx = {}) {
  menu([
    { label: "▶  Play", run: () => playList(ctx.list || [s], ctx.i || 0) },
    { label: "⤵  Play next", run: () => playNext(s) },
    { label: "＋  Add to queue", run: () => addToQueue(s) },
    "-",
    ...s._artists.slice(0, 3).map(a => ({ label: `◎  Go to ${a}`, run: () => go("artist", a) })),
    ...(s.album ? [{ label: `◉  Go to ${s.album}`, run: () => go("album", albumKey(s)) }] : []),
    "-",
    { label: isLiked(s.id) ? "♡  Unlike" : "♥  Like", run: () => setFeedback(s, "like") },
    { label: isDisliked(s.id) ? "↺  Keep this song (out of the removal queue)" : "⊘  Don't want this (removal queue)", run: () => setFeedback(s, "dislike"), danger: !isDisliked(s.id) },
    ...(ctx.queueIndex != null ? [{ label: "✕  Remove from queue", run: () => { queue.splice(ctx.queueIndex, 1); if (ctx.queueIndex < qi) qi--; renderQueueBits(); } }] : []),
    { label: "✎  Note a problem with this song", run: () => openNote(s) },
  ], x, y);
}
function songRow(s, i, list, extra = {}) {
  const li = el("li", "row in"); li.tabIndex = 0; li.dataset.id = s.id; li.style.setProperty("--i", Math.min(i % 150, 30));
  if (current?.id === s.id) li.classList.add("playing");
  if (isDisliked(s.id)) li.classList.add("disliked");
  const tx = el("div"); tx.style.minWidth = "0";
  tx.append(el("div", "r-title", esc(s.title)), el("div", "r-sub", esc(s.artist)));
  const more = el("button", "more", "···"); more.setAttribute("aria-label", "More");
  more.onclick = e => { e.stopPropagation(); const r = more.getBoundingClientRect(); songMenu(s, r.left - 180, r.bottom + 4, { list, i, ...extra }); };
  li.append(el("span", "num", String(extra.num ?? i + 1)), artEl(s), tx, el("div", "r-album", esc(s.album || "")), el("span", "r-dur", fmt(s.duration)), more);
  if (isLiked(s.id)) li.append(el("span", "liked-dot"));
  li.onclick = () => extra.onPlay ? extra.onPlay() : playList(list, i);
  li.onkeydown = e => { if (e.key === "Enter") li.click(); };
  li.oncontextmenu = e => { e.preventDefault(); songMenu(s, e.clientX, e.clientY, { list, i, ...extra }); };
  return li;
}
function songList(list, { head = true, sortable = false, num = null } = {}) {
  const wrap = el("div");
  if (head) {
    const h = el("div", "list-head");
    const col = (label, key) => { if (!sortable) return el("span", "", label); const b = el("button", sortKey === key ? "on" : "", label + (sortKey === key ? (sortDir > 0 ? " ↑" : " ↓") : "")); b.onclick = () => { if (sortKey === key) sortDir = -sortDir; else { sortKey = key; sortDir = 1; } store.set("sort", [sortKey, sortDir]); render(); }; return b; };
    h.append(el("span", "", "#"), el("span"), col("Title", "title"), col("Album", "album"), col("Time", "duration"), el("span"));
    wrap.append(h);
  }
  const ul = el("ol", "list"); wrap.append(ul);
  let shown = 0;
  const more = () => { const f = document.createDocumentFragment(); const end = Math.min(list.length, shown + 120); for (let i = shown; i < end; i++) f.append(songRow(list[i], i, list, num ? { num: num(i) } : {})); shown = end; ul.append(f); };
  more();
  const sc = $("view"); sc.onscroll = () => { if (sc.scrollTop + sc.clientHeight > sc.scrollHeight - 700 && shown < list.length) more(); };
  if (!list.length) ul.append(el("li", "empty", "Nothing here yet."));
  return wrap;
}
function refreshRows() {
  for (const r of document.querySelectorAll(".row")) { const id = r.dataset.id; r.classList.toggle("playing", current?.id === id); r.classList.toggle("disliked", isDisliked(id)); }
}

/* ---------------- router + views ---------------- */
let route = { view: "songs" }, history = [], sortKey = store.get("sort", ["recent", -1])[0], sortDir = store.get("sort", ["recent", -1])[1];
function go(view, param, push = true) {
  if (push && (route.view !== view || route.param !== param)) history.push(route);
  route = { view, param }; if (view !== "songs") $("q").value = "";
  if (mode === "immersive") setMode("shell");
  render();
}
const back = () => { if (history.length) { route = history.pop(); render(); } };
const crumbs = (title, sub, withBack) => {
  const c = $("crumbs"); c.replaceChildren();
  if (withBack) { const b = el("button", "", "‹ "); b.onclick = back; c.append(b); }
  c.append(document.createTextNode(title)); if (sub) c.append(el("span", "sub", esc(sub)));
};
const albumKey = s => `${s.album}\u0001${s._artists[0]}`;
function tiles(items, { round = false, onOpen, onPlay }) {
  const g = el("div", "tiles");
  items.forEach((it, i) => {
    const t = el("div", "tile in" + (round ? " round" : "")); t.style.setProperty("--i", Math.min(i, 40)); t.tabIndex = 0; t.style.position = "relative";
    t.append(artEl(it.cover, "art", it.name), el("div", "tt", esc(it.name)), el("div", "ts", esc(it.sub)));
    const fab = el("button", "play-fab", '<svg viewBox="0 0 24 24"><path d="M7 4.5v15L19.5 12z"/></svg>'); fab.setAttribute("aria-label", `Play ${it.name}`);
    fab.onclick = e => { e.stopPropagation(); onPlay(it); }; t.querySelector(".art").append(fab);
    t.onclick = () => onOpen(it); t.onkeydown = e => { if (e.key === "Enter") onOpen(it); };
    g.append(t);
  });
  return g;
}
function hero(cover, name, meta, list, round) {
  const h = el("div", "hero" + (round ? " round" : ""));
  const tx = el("div"); tx.append(el("h1", "", esc(name)), el("div", "meta", esc(meta)));
  const acts = el("div", "acts");
  const play = el("button", "pill primary", '<svg viewBox="0 0 24 24"><path d="M7 4.5v15L19.5 12z"/></svg>Play'); play.onclick = () => { if (shuffle) { shuffle = false; paintModes(); } playList(list, 0); };
  const shuf = el("button", "pill", "Shuffle"); shuf.onclick = () => { shuffle = true; store.set("shuffle", true); paintModes(); playList(list, Math.floor(Math.random() * list.length)); };
  acts.append(play, shuf); tx.append(acts);
  h.append(artEl(cover, "art", name), tx);
  return h;
}
let playlists = null;
async function render() {
  const v = $("view"); v.classList.remove("enter"); void v.offsetWidth; v.classList.add("enter"); v.replaceChildren(); v.onscroll = null; v.scrollTop = 0;
  for (const n of document.querySelectorAll(".nav")) n.toggleAttribute("aria-current", n.dataset.go === route.view || (route.view === "artist" && n.dataset.go === "artists") || (route.view === "album" && n.dataset.go === "albums") || (route.view === "playlist" && n.dataset.go === "playlists"));
  for (const n of document.querySelectorAll(".nav[aria-current]")) n.setAttribute("aria-current", "page");
  const q = $("q").value.trim();
  switch (route.view) {
    case "songs": {
      let list = q ? search(q) : songs.slice();
      if (!q) {
        const k = { title: s => s._t, album: s => fold(s.album), duration: s => s.duration || 0, recent: s => s._mtime || 0, artist: s => s._a }[sortKey] || (s => s._mtime);
        list.sort((a, b) => (k(a) > k(b) ? 1 : k(a) < k(b) ? -1 : 0) * sortDir);
      }
      viewSongs = list;
      crumbs(q ? `“${q}”` : "Songs", q ? `${list.length.toLocaleString()} matches` : `${songs.length.toLocaleString()} songs`);
      const tools = el("div", "tools"); tools.append(el("span", "count", ""));
      if (!q) {
        const sel = el("select", "pill"); for (const [k, l] of [["recent", "Recently added"], ["title", "Title"], ["artist", "Artist"], ["album", "Album"], ["duration", "Length"]]) sel.add(new Option(l, k));
        sel.value = sortKey; sel.onchange = () => { sortKey = sel.value; sortDir = sortKey === "recent" ? -1 : 1; store.set("sort", [sortKey, sortDir]); render(); };
        tools.append(sel);
      }
      const pa = el("button", "pill primary", '<svg viewBox="0 0 24 24"><path d="M7 4.5v15L19.5 12z"/></svg>Play all'); pa.onclick = () => playList(list, 0);
      const sh = el("button", "pill", "Shuffle"); sh.onclick = () => { shuffle = true; store.set("shuffle", true); paintModes(); playList(list, Math.floor(Math.random() * list.length)); };
      tools.append(sh, pa); v.append(tools, songList(list, { sortable: !q }));
      break;
    }
    case "artists": {
      const m = new Map();
      for (const s of songs) for (const a of s._artists) { const e = m.get(a) || { name: a, songs: [], cover: null }; e.songs.push(s); if (!e.cover && s.art) e.cover = s; m.set(a, e); }
      const list = [...m.values()].filter(a => a.songs.length > 1 || m.size < 300).sort((a, b) => b.songs.length - a.songs.length);
      crumbs("Artists", `${list.length} artists with 2+ songs`);
      v.append(tiles(list.map(a => ({ ...a, sub: `${a.songs.length} songs` })), { round: true, onOpen: a => go("artist", a.name), onPlay: a => playList(a.songs, 0) }));
      break;
    }
    case "artist": {
      const list = songs.filter(s => s._artists.includes(route.param)), cover = list.find(s => s.art);
      crumbs("Artists", null, true);
      const albums = new Set(list.map(s => s.album).filter(Boolean));
      v.append(hero(cover, route.param, `${list.length} songs · ${albums.size} albums · ${hm(list.reduce((a, s) => a + (s.duration || 0), 0))}`, list, true), songList(list));
      break;
    }
    case "albums": {
      const m = new Map();
      for (const s of songs) { if (!s.album) continue; const k = albumKey(s); const e = m.get(k) || { key: k, name: s.album, artist: s._artists[0], songs: [], cover: null }; e.songs.push(s); if (!e.cover && s.art) e.cover = s; m.set(k, e); }
      const list = [...m.values()].filter(a => a.songs.length > 1).sort((a, b) => b.songs.length - a.songs.length);
      crumbs("Albums", `${list.length} albums`);
      v.append(tiles(list.map(a => ({ ...a, sub: `${a.artist} · ${a.songs.length}` })), { onOpen: a => go("album", a.key), onPlay: a => playList(albumOrder(a.songs), 0) }));
      break;
    }
    case "album": {
      const list = albumOrder(songs.filter(s => s.album && albumKey(s) === route.param)), s0 = list[0];
      crumbs("Albums", null, true);
      if (!s0) { v.append(el("p", "empty", "Album not found.")); break; }
      v.append(hero(list.find(s => s.art) || s0, s0.album, `${s0._artists[0]} · ${list.length} songs · ${hm(list.reduce((a, s) => a + (s.duration || 0), 0))}`, list), songList(list, { num: i => list[i].track || i + 1 }));
      break;
    }
    case "playlists": {
      crumbs("Playlists", "Made by Haiku from your library, every song with its own visualizer look");
      if (!playlists) try { playlists = (await api("/api/playlists")).playlists; } catch { playlists = []; }
      const items = playlists.map((p, i) => { const tr = plTracks(p); return { i, name: p.name, sub: `${tr.length} songs`, cover: tr.find(s => s.art), tracks: tr }; });
      v.append(items.length ? tiles(items, { onOpen: it => go("playlist", it.i), onPlay: it => playList(it.tracks, 0) }) : el("p", "empty", "No playlists yet."));
      break;
    }
    case "playlist": {
      if (!playlists) try { playlists = (await api("/api/playlists")).playlists; } catch { playlists = []; }
      const p = playlists[route.param]; crumbs("Playlists", null, true);
      if (!p) break;
      const tr = plTracks(p); v.append(hero(tr.find(s => s.art), p.name, p.description || "", tr), songList(tr));
      break;
    }
    case "liked": {
      const list = songs.filter(s => isLiked(s.id)).sort((a, b) => feedback[b.id].at - feedback[a.id].at);
      crumbs("Liked", `${list.length} songs`);
      v.append(list.length ? songList(list) : el("p", "empty", "Songs you like (♥ in the right panel or the ··· menu) show up here."));
      break;
    }
    case "queue": renderQueueView(v); break;
    case "advanced": renderAdvanced(v); break;
  }
}
const hm = secs => { const m = Math.round(secs / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
const albumOrder = list => list.slice().sort((a, b) => (a.track || 999) - (b.track || 999) || a._t.localeCompare(b._t));
const plTracks = p => p.tracks.map(t => byId.get(t.id) && { ...byId.get(t.id), _look: t.look }).filter(Boolean);
for (const n of document.querySelectorAll("[data-go]")) n.addEventListener("click", () => { history = []; go(n.dataset.go); });
let qT; $("q").addEventListener("input", () => { clearTimeout(qT); qT = setTimeout(() => { if (route.view !== "songs") { history.push(route); route = { view: "songs" }; } render(); }, 90); });

/* queue view: reorder by dragging */
function renderQueueView(v) {
  crumbs("Queue", current ? `Playing “${current.title}” · ${Math.max(0, queue.length - qi - 1)} up next` : "Nothing playing");
  const tools = el("div", "tools"); tools.append(el("span", "count", "Drag to reorder. Right-click for more."));
  const clear = el("button", "pill", "Clear up next"); clear.onclick = () => { queue = queue.slice(0, qi + 1); renderQueueBits(); };
  tools.append(clear); v.append(tools);
  const ul = el("ol", "list"); v.append(ul);
  queue.forEach((s, i) => {
    if (i < qi) return;
    const li = songRow(s, i, queue, { queueIndex: i, num: i === qi ? "▶" : i - qi, onPlay: () => { qi = i; load(s, true); } });
    li.classList.remove("in");
    if (i > qi) {
      li.draggable = true;
      li.ondragstart = e => { e.dataTransfer.setData("text/plain", String(i)); li.classList.add("dragging"); };
      li.ondragend = () => li.classList.remove("dragging");
      li.ondragover = e => { e.preventDefault(); li.classList.add("drop-before"); };
      li.ondragleave = () => li.classList.remove("drop-before");
      li.ondrop = e => { e.preventDefault(); li.classList.remove("drop-before"); const from = +e.dataTransfer.getData("text/plain"); if (from === i) return; const [s2] = queue.splice(from, 1); queue.splice(from < i ? i - 1 : i, 0, s2); renderQueueBits(); saveSession(); };
    }
    ul.append(li);
  });
}

/* ---------------- advanced ---------------- */
let notes = [];
async function renderAdvanced(v) {
  crumbs("Advanced", "Visualizer, your fix list, library health, removals, metadata fixes");
  const g = el("div", "adv"); v.append(g);
  const card = (title, desc, span) => { const c = el("section", "card in" + (span ? " span" : "")); c.style.setProperty("--i", g.children.length); c.append(el("h3", "", title)); if (desc) c.append(el("p", "desc", desc)); g.append(c); return c; };

  /* fix list */
  const nc = card("✎ Fix list", "Note anything that looks or works wrong, as a to-do list for fixing the player. N opens it from anywhere.", true);
  const comp = el("div", "compose");
  const ta = el("textarea"); ta.placeholder = "What needs fixing?";
  const seg = el("div", "seg"); let area = "visualizer";
  for (const a of ["visualizer", "lyrics", "library", "player", "other"]) { const b = el("button", "", a[0].toUpperCase() + a.slice(1)); b.type = "button"; b.setAttribute("role", "radio"); b.setAttribute("aria-checked", String(a === area)); b.onclick = () => { area = a; for (const x of seg.children) x.setAttribute("aria-checked", String(x === b)); }; seg.append(b); }
  const r2 = el("div", "row2"); const save = el("button", "pill primary", "Add to fix list"); const showDone = el("button", "pill", "Show done");
  r2.append(seg, save); comp.append(ta, r2); nc.append(comp);
  const ul = el("ol", "notes"); nc.append(ul); const foot = el("div", "links"); foot.append(showDone); nc.append(foot);
  let withDone = false;
  const paintNotes = () => {
    ul.replaceChildren();
    const list = notes.filter(n => n.status !== "archived" && (withDone || n.status === "open")).sort((a, b) => b.at - a.at);
    for (const n of list) {
      const li = el("li", "note in" + (n.status === "done" ? " done" : ""));
      const ctx = n.context || {}, when = new Date(n.at * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
      const tx = el("div"); tx.append(el("div", "nt", esc(n.text)), el("div", "nc", esc([when, ctx.title && `${ctx.title} @ ${fmt(ctx.time)}`, ctx.look].filter(Boolean).join(" · "))));
      const acts = el("div", "acts");
      const done = el("button", "", n.status === "done" ? "Reopen" : "Done"); done.onclick = async () => { await patchNote(n, n.status === "done" ? "open" : "done"); paintNotes(); };
      const arch = el("button", "", "Archive"); arch.onclick = async () => { await patchNote(n, "archived"); paintNotes(); };
      acts.append(done, arch); li.append(el("span", "tag", esc(n.area)), tx, acts); ul.append(li);
    }
    if (!list.length) ul.append(el("li", "hint", withDone ? "No notes yet." : "Nothing open. Nice."));
    paintBadges();
  };
  showDone.onclick = () => { withDone = !withDone; showDone.textContent = withDone ? "Hide done" : "Show done"; paintNotes(); };
  save.onclick = async () => { if (!ta.value.trim()) return ta.focus(); await saveNote(ta.value, area); ta.value = ""; paintNotes(); };
  try { notes = (await api("/api/notes")).notes; } catch { notes = []; }
  paintNotes();

  /* visualizer */
  const vc = card("Visualizer", "The look used when a song doesn't bring its own. Fine-tune looks in the Playground.");
  const field = (label, node) => { const f = el("div", "field"); f.append(el("span", "", label), node); vc.append(f); return node; };
  const sel = (opts, val, on) => { const s = el("select"); for (const [v2, l] of opts) s.add(new Option(l, v2)); s.value = val; s.onchange = () => on(s.value); return s; };
  field("Look", sel(Object.keys(LOOKS).map(k => [k, k]), viz.look, x => { viz.look = x; store.set("look", x); applyLook(); }));
  field("Camera", sel([["", "From the look"], ...LOOK_OPTIONS.camera.map(c => [c, c])], viz.camera, x => { viz.camera = x; store.set("camera", x); applyLook(); }));
  field("Lyrics style", sel([["", "From the look"], ["glow", "Glow"], ["words", "Word by word"], ["orbit", "Around the orb"]], viz.lyrics, x => { viz.lyrics = x; store.set("lyricStyle", x); applyLook(); }));
  field("Wildness", sel([["", "From the look"], ["auto", "Follow the music"], ["0", "Calm"], ["0.5", "Medium"], ["1", "Always full"]], viz.intensity, x => { viz.intensity = x; store.set("intensity", x); applyLook(); }));
  const sw = (on, set) => { const b = el("button", "switch"); b.type = "button"; b.setAttribute("role", "switch"); b.setAttribute("aria-checked", String(on)); b.onclick = () => { const v2 = b.getAttribute("aria-checked") !== "true"; b.setAttribute("aria-checked", String(v2)); set(v2); }; return b; };
  field("Lyrics", sw(lyricsOn, () => toggleLyrics()));
  field("Limit flashing", sw(viz.photosafe, x => { viz.photosafe = x; store.set("photosafe", x); applyLook(); }));
  const links = el("div", "links"); links.innerHTML = `<a class="pill" href="lab.html">Playground ↗</a><a class="pill" href="testlab.html">Test Lab ↗</a>`;
  const keys = el("button", "pill", "Shortcuts"); keys.onclick = () => $("keysDlg").showModal(); links.append(keys); vc.append(links);

  /* library health */
  const hc = card("Library health", "What's been indexed, tagged, fingerprinted and given lyrics.");
  const bars = el("div", "bars"); hc.append(bars); const stats = el("div", "stats"); hc.append(stats);
  const rescan = el("button", "pill", "Rescan the music folder"); rescan.onclick = async () => { rescan.disabled = true; rescan.textContent = "Scanning…"; try { const r = await post("/api/rescan", {}); toast(r.ok ? "Library rescanned" : "Rescan had problems"); await loadLibrary(); } catch { toast("Rescan failed"); } rescan.disabled = false; rescan.textContent = "Rescan the music folder"; };
  const hl = el("div", "links"); hl.append(rescan); hc.append(hl);
  api("/api/status").then(st => {
    const names = { metadata: "Metadata", art: "Cover art", tags: "Genre tags", clap: "Sound print", vocals: "Vocals", lyrics: "Lyrics", script: "Song map" };
    for (const [k, s] of Object.entries(st.steps)) {
      const row = el("div", "bar-row"), tot = s.done + s.left, b = el("div", "b"), i2 = el("i"); b.append(i2);
      row.append(el("span", "", names[k] || k), b, el("span", "n", `${s.done.toLocaleString()} / ${tot.toLocaleString()}`)); bars.append(row);
      requestAnimationFrame(() => { i2.style.width = `${tot ? s.done / tot * 100 : 0}%`; });
    }
    stats.innerHTML = `<div class="stat"><b>${st.songs.toLocaleString()}</b><span>songs</span></div><div class="stat"><b>${st.likes}</b><span>liked</span></div><div class="stat"><b>${st.removals}</b><span>to remove</span></div>`;
  }).catch(() => bars.append(el("p", "hint", "Status not available yet.")));

  /* removal queue */
  const rc = card("Removal queue", "Songs you marked “don't want this”. Nothing is deleted: remove them yourself when you're ready, or keep any of them.");
  const rl = songs.filter(s => isDisliked(s.id));
  if (!rl.length) rc.append(el("p", "hint", "Empty."));
  else { const box = el("div", "scroll"); box.append(songList(rl, { head: false })); rc.append(box); }

  /* metadata fixes */
  const fc = card("Metadata fixes", "Haiku's suggested title / artist / album cleanups. Nothing changes until you apply.", true);
  const fl = el("ol", "list scroll"), ft = el("div", "links");
  const all = el("button", "pill", "Select all"), none = el("button", "pill", "Select none"), apply = el("button", "pill primary", "Apply selected");
  ft.append(all, none, apply); fc.append(fl, ft);
  api("/api/proposals").then(fx => {
    const ids = Object.keys(fx);
    if (!ids.length) { fl.append(el("li", "hint", "No fixes waiting.")); ft.hidden = true; return; }
    for (const id of ids) {
      const f = fx[id], li = el("li", "fix-row"), cb = el("input"); cb.type = "checkbox"; cb.checked = !!f.confident; cb.dataset.id = id;
      const lab = el("label"); lab.append(el("div", "fix-new", esc(`${f.title} — ${f.artist}${f.album && f.album !== f.was.album ? ` · ${f.album}` : ""}`)), el("div", "fix-was", esc(`${f.was.title} — ${f.was.artist}`)));
      if (!f.confident) lab.append(el("div", "unsure", "Haiku wasn't sure"));
      lab.onclick = () => { cb.checked = !cb.checked; }; li.append(cb, lab); fl.append(li);
    }
  }).catch(() => fl.append(el("li", "hint", "Couldn't load fixes.")));
  all.onclick = () => fl.querySelectorAll("input").forEach(c => { c.checked = true; });
  none.onclick = () => fl.querySelectorAll("input").forEach(c => { c.checked = false; });
  apply.onclick = async () => {
    const ids = [...fl.querySelectorAll("input:checked")].map(c => c.dataset.id); if (!ids.length) return toast("Nothing selected");
    apply.disabled = true;
    try { const r = await post("/api/proposals/apply", { ids }); toast(`Applied ${r.applied} fixes`); await loadLibrary(); render(); } catch { toast("Couldn't apply the fixes"); } finally { apply.disabled = false; }
  };

  /* lyrics */
  const lc = card("Lyrics", "Fix wrong words or timing for the song that's playing. Your version always wins.");
  const le = el("button", "pill primary", "Edit lyrics for this song"); le.onclick = () => current ? openLyricsEditor() : toast("Play a song first");
  const ll = el("div", "links"); ll.append(le); lc.append(ll);
}
async function patchNote(n, status) { try { Object.assign(n, await post(`/api/notes/${n.id}`, { status }, "PATCH")); } catch { toast("Couldn't update the note"); } }
async function saveNote(text, area, s = current) {
  const ctx = s ? { id: s.id, title: s.title, artist: s.artist, time: s === current ? Math.round(audio.currentTime) : null } : {};
  try { const lk = ring?.getLook?.(); if (lk) { ctx.look = current?._look ? "song's own look" : viz.look; ctx.lookKeys = { space: lk.space, camera: lk.camera, shaders: lk.shaders, lyrics: lk.lyrics }; } } catch { /* ignore */ }
  ctx.mode = mode;
  try { const n = await post("/api/notes", { text, area, context: ctx }); notes.push(n); toast("Added to your fix list"); paintBadges(); }
  catch { toast("Couldn't save the note"); }
}
async function paintBadges() {
  let open = notes.filter(n => n.status === "open").length;
  if (!notes.length) try { notes = (await api("/api/notes")).notes; open = notes.filter(n => n.status === "open").length; } catch { /* ignore */ }
  $("advCount").hidden = !open; $("advCount").textContent = open;
}

/* note dialog (N, from anywhere) */
let noteFor = null;
function openNote(s = current) {
  noteFor = s;
  $("noteCtx").textContent = s ? `${s.title} · ${s.artist}${s === current ? ` · at ${fmt(audio.currentTime)}` : ""}` : "General note";
  $("noteText").value = ""; $("noteDlg").showModal(); $("noteText").focus();
}
for (const b of $("noteArea").children) b.onclick = () => { for (const x of $("noteArea").children) x.setAttribute("aria-checked", String(x === b)); };
$("noteSave").onclick = async () => {
  const text = $("noteText").value.trim(); if (!text) return $("noteText").focus();
  const area = [...$("noteArea").children].find(b => b.getAttribute("aria-checked") === "true")?.dataset.v || "other";
  $("noteDlg").close(); await saveNote(text, area, noteFor);
  if (route.view === "advanced") render();
};
$("noteText").addEventListener("keydown", e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("noteSave").click(); });

/* ---------------- lyrics editor ---------------- */
const fmtT = t => `${String(Math.floor(t / 60)).padStart(2, "0")}:${(t % 60).toFixed(2).padStart(5, "0")}`;
const parseT = v => { const m = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(v.trim()); return m ? +m[1] * 60 + +m[2] : null; };
function leRow(t, text) {
  const li = el("li");
  li.innerHTML = `<input class="tm" aria-label="Start time"><input class="txt" aria-label="Words"><button type="button" title="Set to now" aria-label="Set to the current time">⏱</button><button type="button" title="Play from here" aria-label="Play from here">▶</button><button type="button" title="Delete line" aria-label="Delete line">✕</button>`;
  const [tm, tx, now, play, del] = li.children;
  tm.value = fmtT(t); tx.value = text;
  now.onclick = () => { tm.value = fmtT(audio.currentTime); li.nextElementSibling?.querySelector("button")?.focus(); };
  play.onclick = () => { const v = parseT(tm.value); if (v !== null) { audio.currentTime = Math.max(0, v - 1); audio.play().catch(() => {}); } };
  del.onclick = () => li.remove();
  return li;
}
async function openLyricsEditor() {
  const s = current;
  $("leSub").textContent = `${s.title} · ${s.artist}`; $("leStatus").textContent = ""; $("leInstr").checked = false; $("leLines").replaceChildren();
  let d = null;
  try { const r = await fetch(`/api/lyrics/${s.id}`); if (r.ok) d = await r.json(); else if ((await r.text()).includes("Instrumental")) $("leInstr").checked = true; } catch { /* none */ }
  if (d?.synced) for (const raw of d.synced.split("\n")) { const m = /^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/.exec(raw.trim()); if (m) $("leLines").append(leRow(+m[1] * 60 + +m[2], m[3].trim())); }
  else if (d?.plain) d.plain.split("\n").filter(Boolean).forEach((w, i) => $("leLines").append(leRow(i * 3, w)));
  $("leStatus").textContent = d ? `From ${d.source === "user" ? "your edit" : d.source === "whisper" ? "the transcription (machine)" : "LRCLIB"}` : "No lyrics yet: add lines";
  $("lyrEditor").showModal();
}
$("leAdd").onclick = () => {
  const t = audio.currentTime, row = leRow(t, "");
  const after = [...$("leLines").children].filter(li => (parseT(li.children[0].value) ?? 0) <= t).pop();
  after ? after.after(row) : $("leLines").prepend(row); row.children[1].focus();
};
const leShift = d => { for (const li of $("leLines").children) { const v = parseT(li.children[0].value); if (v !== null) li.children[0].value = fmtT(Math.max(0, v + d)); } };
$("leEarlier").onclick = () => leShift(-0.1); $("leLater").onclick = () => leShift(0.1);
$("leSave").onclick = async () => {
  const rows = [...$("leLines").children].map(li => ({ t: parseT(li.children[0].value), w: li.children[1].value.trim(), li }));
  const bad = rows.find(r => r.t === null); if (bad) { $("leStatus").textContent = "One of the times isn't mm:ss.xx"; bad.li.children[0].focus(); return; }
  const synced = rows.sort((a, b) => a.t - b.t).map(r => `[${fmtT(r.t)}] ${r.w}`).join("\n");
  $("leStatus").textContent = "Saving…";
  try { await post(`/api/lyrics/${current.id}`, { synced, instrumental: $("leInstr").checked }, "PUT"); $("lyrEditor").close(); loadLyrics(current); toast("Lyrics saved. Word timing gets redone."); }
  catch (e) { $("leStatus").textContent = `Couldn't save: ${e.message}`; }
};
setInterval(() => {
  if (!$("lyrEditor").open) return;
  const t = audio.currentTime; let cur = null;
  for (const li of $("leLines").children) { const v = parseT(li.children[0].value); if (v !== null && v <= t) cur = li; li.classList.remove("now"); }
  cur?.classList.add("now");
}, 250);

/* ---------------- keyboard ---------------- */
addEventListener("keydown", e => {
  if (document.querySelector("dialog[open]")) return;
  const typing = e.target.matches("input[type=search], input[type=text], textarea, select");
  if (typing) { if (e.key === "Escape") { if (e.target.id === "q") { e.target.value = ""; render(); } e.target.blur(); } return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (k === "/") { e.preventDefault(); if (mode === "immersive") setMode("shell"); setTimeout(() => $("q").focus(), 50); }
  else if (k === "q" || k === "Q") toggleMode();
  else if (k === "l" || k === "L") toggleLyrics();
  else if (k === "n" || k === "N") { e.preventDefault(); openNote(); }
  else if (k === "s" || k === "S") $("shuffleBtn").click();
  else if (k === "r" || k === "R") $("repeatBtn").click();
  else if (k === "m" || k === "M") $("muteBtn").click();
  else if (k === "f" || k === "F") { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.(); }
  else if (k === "?") $("keysDlg").showModal();
  else if (k === "Escape") { hideMenu(); if (history.length) back(); }
  else if (e.code === "Space") { e.preventDefault(); toggle(); }
  else if (k === "ArrowRight") { e.preventDefault(); if (e.shiftKey) next(); else audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5); }
  else if (k === "ArrowLeft") { e.preventDefault(); if (e.shiftKey) prev(); else audio.currentTime = Math.max(0, audio.currentTime - 5); }
  else if (k === "ArrowUp") { e.preventDefault(); setVolume(volume + 0.05); toast(`Volume ${Math.round(volume * 100)}%`); }
  else if (k === "ArrowDown") { e.preventDefault(); setVolume(volume - 0.05); toast(`Volume ${Math.round(volume * 100)}%`); }
});

/* ---------------- start ---------------- */
paintModes(); paintVol(); paintLyricsToggle(); syncNp(); renderQueueBits(); setMode(mode); applyLook();
loadLibrary().then(() => {
  render(); paintBadges();
  const ses = store.get("session", null);
  if (ses?.q?.length) {
    queue = ses.q.map(id => byId.get(id)).filter(Boolean); qi = Math.min(Math.max(0, ses.qi), queue.length - 1);
    if (queue[qi]) load(queue[qi], false, ses.t || 0);
  }
  renderQueueBits(); syncNp();
}).catch(() => { crumbs("Can't reach the server", "Is the music player service running?"); });
