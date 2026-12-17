"""Music player server (FastAPI). There is no login: bind it to localhost or a private network only.
Paths come from config.py (MUSIC_ROOT, MUSIC_CACHE).

API:
  GET  /api/library          all songs (id, title, artist, album, duration, art, ...)
  GET  /api/stream/{id}      the audio file, with Range support for seeking
  GET  /api/art/{id}         embedded cover art (extracted once, then cached); 404 if none
  POST /api/rescan           re-run the indexer
  GET  /api/playlists        playlists Haiku made, each track with a visualizer look
  GET  /api/proposals        Haiku's metadata fixes waiting for review
  POST /api/proposals/apply  {"ids": [...]}: approve fixes (written to overrides.json, then reindex)
  GET  /api/tags             genre tags from the audio model (vocabulary + per-song tags)
  GET  /api/lyrics/{id}      lyrics (your own edits first) + word timing; PUT saves corrected lyrics
  GET/POST /api/notes, PATCH /api/notes/{id}   fix-it notes ("this needs fixing")
  GET/POST /api/feedback     like / dislike (removal queue, confirmed later)
  POST /api/listen           play / skip / finish log
  GET  /api/status           library health
  GET  /api/palettes         saved palettes (looks assigned to tags); PUT replaces the list
  POST /api/lab/vote         playground 👍/👎 on a look (appended to cache/look_votes.jsonl)
Everything else serves the web app from ./web.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

import mutagen
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from config import ROOT, CACHE
LIB = CACHE / "library.json"
ART = CACHE / "art"
APP = Path(__file__).resolve().parent
MIME = {".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".flac": "audio/flac", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".wav": "audio/wav", ".aac": "audio/aac"}

app = FastAPI(title="music player")


@app.middleware("http")
async def no_stale_app(request, call_next):
    """App files (html/js/css) must never be served stale after an update; art and audio can cache."""
    resp = await call_next(request)
    if not request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp
songs = {}


def load():
    global songs
    data = json.loads(LIB.read_text()) if LIB.exists() else {"songs": []}
    songs = {s["id"]: s for s in data["songs"]}


load()


def song_path(sid):
    s = songs.get(sid)
    if not s:
        raise HTTPException(404, "No such song")
    p = (ROOT / s["path"]).resolve()
    if ROOT.resolve() not in p.parents or not p.is_file():
        raise HTTPException(404, "File missing")
    return p


@app.get("/api/library")
def library():
    return FileResponse(LIB, media_type="application/json", headers={"Cache-Control": "no-cache"})


@app.get("/api/stream/{sid}")
def stream(sid: str):
    p = song_path(sid)
    return FileResponse(p, media_type=MIME.get(p.suffix.lower(), "application/octet-stream"))


@app.get("/api/art/{sid}")
def art(sid: str):
    ART.mkdir(parents=True, exist_ok=True)
    for ext in (".jpg", ".png"):
        f = ART / (sid + ext)
        if f.exists():
            return FileResponse(f, headers={"Cache-Control": "public, max-age=31536000, immutable"})
    if (ART / (sid + ".none")).exists():
        raise HTTPException(404, "No art")
    data = None
    tags = mutagen.File(song_path(sid)).tags or {}
    for k in tags.keys():
        if k.startswith("APIC"):
            data = tags[k].data
            break
        if k == "covr" and tags[k]:
            data = bytes(tags[k][0])
            break
    if not data:
        (ART / (sid + ".none")).touch()
        raise HTTPException(404, "No art")
    f = ART / (sid + (".png" if data[:4] == b"\x89PNG" else ".jpg"))
    f.write_bytes(data)
    return FileResponse(f, headers={"Cache-Control": "public, max-age=31536000, immutable"})


@app.post("/api/rescan")
def rescan():
    out = subprocess.run([sys.executable, str(APP / "index_library.py")], capture_output=True, text=True, timeout=900)
    load()
    return {"ok": out.returncode == 0, "message": (out.stdout + out.stderr).strip()[-2000:]}


PLAYLISTS, PROPOSALS, OVERRIDES = CACHE / "playlists.json", CACHE / "proposals.json", CACHE / "overrides.json"


@app.get("/api/playlists")
def playlists():
    return json.loads(PLAYLISTS.read_text()) if PLAYLISTS.exists() else {"playlists": []}


@app.get("/api/proposals")
def proposals():
    """Haiku's metadata fixes that would change something and haven't been applied yet."""
    props = json.loads(PROPOSALS.read_text()) if PROPOSALS.exists() else {}
    done = json.loads(OVERRIDES.read_text()) if OVERRIDES.exists() else {}
    differs = lambda k, v: k not in done or any(done[k].get(f) != v.get(f) for f in ("title", "artist", "album"))
    return {k: v for k, v in props.items() if v.get("changed") and differs(k, v) and k in songs}   # newer suggestions for already-fixed songs show too


class Apply(BaseModel):
    ids: list[str]


@app.post("/api/proposals/apply")
def apply_proposals(body: Apply):
    props = json.loads(PROPOSALS.read_text()) if PROPOSALS.exists() else {}
    done = json.loads(OVERRIDES.read_text()) if OVERRIDES.exists() else {}
    n = 0
    for sid in body.ids:
        if sid in props:
            done[sid] = {k: props[sid][k] for k in ("title", "artist", "album")}
            n += 1
    OVERRIDES.write_text(json.dumps(done, ensure_ascii=False, indent=1))
    out = subprocess.run([sys.executable, str(APP / "index_library.py")], capture_output=True, text=True, timeout=900)
    load()
    return {"applied": n, "message": out.stdout.strip()[-500:]}


SONG_TAGS, PALETTES = CACHE / "song_tags.json", CACHE / "palettes.json"


@app.get("/api/tags")
def tags():
    """Tags from the audio model: vocabulary with counts, and each song's tags."""
    if not SONG_TAGS.exists():
        return {"vocab": [], "songs": {}}
    d = json.loads(SONG_TAGS.read_text())
    return {"vocab": d["vocab"], "songs": d["songs"], "moods": d.get("moods", {})}


@app.get("/api/palettes")
def get_palettes():
    return json.loads(PALETTES.read_text()) if PALETTES.exists() else {"palettes": []}


class Palettes(BaseModel):
    palettes: list[dict]


@app.put("/api/palettes")
def put_palettes(body: Palettes):
    if len(body.palettes) > 2000:
        raise HTTPException(400, "Too many palettes")
    tmp = PALETTES.with_suffix(".tmp")
    tmp.write_text(json.dumps({"palettes": body.palettes}, ensure_ascii=False, indent=1))
    tmp.replace(PALETTES)            # atomic: a crash never leaves a half-written file
    return {"saved": len(body.palettes)}


# ---- Test lab: rendered variants from the visualizer experiments, rated in /testlab.html ----
# cache/lab/<area>/items.json = [{"name", "title", "score", "reason", "look", "song", "t0", "video", "sheet"}], media next to it.
LAB, RATINGS = CACHE / "lab", CACHE / "lab_ratings.json"


@app.get("/api/lab/items")
def lab_items():
    items = []
    if LAB.exists():
        for f in sorted(LAB.glob("*/items.json")):
            for it in json.loads(f.read_text()):
                items.append({**it, "area": f.parent.name, "id": f"{f.parent.name}/{it['name']}"})
    ratings = json.loads(RATINGS.read_text()) if RATINGS.exists() else {}
    return {"items": items, "ratings": ratings}


@app.get("/api/lab/media/{area}/{name}")
def lab_media(area: str, name: str):
    p = (LAB / area / name).resolve()
    if not p.is_relative_to(LAB.resolve()) or not p.is_file():
        raise HTTPException(404)
    return FileResponse(p)


class Rating(BaseModel):
    id: str
    stars: int          # 0 = cleared, 1..5
    note: str = ""


@app.post("/api/lab/rate")
def lab_rate(body: Rating):
    if not 0 <= body.stars <= 5 or len(body.id) > 200 or len(body.note) > 2000:
        raise HTTPException(400, "Bad rating")
    ratings = json.loads(RATINGS.read_text()) if RATINGS.exists() else {}
    if body.stars == 0 and not body.note:
        ratings.pop(body.id, None)
    else:
        import time
        ratings[body.id] = {"stars": body.stars, "note": body.note, "at": int(time.time())}
    tmp = RATINGS.with_suffix(".tmp")
    tmp.write_text(json.dumps(ratings, ensure_ascii=False, indent=1))
    tmp.replace(RATINGS)
    return {"ok": True}


# ---- Lyrics: cache/lyrics/<id>.json from lyrics_lookup.py (LRCLIB) or pc/transcribe.py (Whisper) ----
LYRICS, LYRICS_STATUS = CACHE / "lyrics", CACHE / "lyrics_status.json"


# Hand corrections (Lyrics editor in the player) live apart from anything a pipeline writes and always win.
# Word timing from pc/align_words.py: cache/lyrics_words/<id>.json = {"lines": [{"t", "words": [[w, start, end, score]]}]}.
LYRICS_USER, LYRICS_WORDS, ALIGN_QUEUE = CACHE / "lyrics_user", CACHE / "lyrics_words", CACHE / "align_queue.txt"
LRC_LINE = re.compile(r"^\[(\d+):(\d{1,2}(?:\.\d+)?)\](.*)$")


@app.get("/api/lyrics/{sid}")
def lyrics(sid: str):
    """{source, synced (LRC), plain, ..., words?} or 404. Hand edits first; `words` = per-word timing when aligned."""
    if sid not in songs:
        raise HTTPException(404, "No such song")
    own, f = LYRICS_USER / f"{sid}.json", LYRICS / f"{sid}.json"
    d = json.loads(own.read_text()) if own.is_file() else json.loads(f.read_text()) if f.is_file() else None
    if d and d.get("instrumental"):
        raise HTTPException(404, "Instrumental")
    if d:
        w = LYRICS_WORDS / f"{sid}.json"
        if w.is_file() and d.get("synced"):
            d = {**d, "words": json.loads(w.read_text()).get("lines", [])}
        return d
    st = json.loads(LYRICS_STATUS.read_text()).get("songs", {}).get(sid) if LYRICS_STATUS.exists() else None
    raise HTTPException(404, (st or {}).get("label") == "instrumental" and "Instrumental" or "No lyrics yet")


class LyricsEdit(BaseModel):
    synced: str = ""              # LRC: one "[mm:ss.xx] words" per line
    instrumental: bool = False    # "this song has no lyrics"


@app.put("/api/lyrics/{sid}")
def edit_lyrics(sid: str, body: LyricsEdit):
    """Save hand-corrected lyrics. The old word timing is set aside and the song is queued for re-alignment."""
    if sid not in songs:
        raise HTTPException(404, "No such song")
    if len(body.synced) > 200_000:
        raise HTTPException(400, "Too long")
    lines = []
    for raw in body.synced.splitlines():
        if not raw.strip():
            continue
        m = LRC_LINE.match(raw.strip())
        if not m:
            raise HTTPException(400, f"Not a timed line: {raw[:60]}")
        lines.append((int(m[1]) * 60 + float(m[2]), m[3].strip()))
    lines.sort(key=lambda x: x[0])
    synced = "\n".join(f"[{int(t // 60):02d}:{t % 60:05.2f}] {w}" for t, w in lines)
    prev = LYRICS / f"{sid}.json"
    rec = {"source": "user", "instrumental": body.instrumental, "synced": "" if body.instrumental else synced,
           "plain": "" if body.instrumental else "\n".join(w for _, w in lines if w),
           "edited_at": int(__import__("time").time()),
           "was": json.loads(prev.read_text()).get("source") if prev.is_file() else None}
    LYRICS_USER.mkdir(exist_ok=True)
    tmp = LYRICS_USER / f"{sid}.tmp"
    tmp.write_text(json.dumps(rec, ensure_ascii=False, indent=1))
    tmp.replace(LYRICS_USER / f"{sid}.json")
    w = LYRICS_WORDS / f"{sid}.json"
    if w.is_file():
        w.replace(LYRICS_WORDS / f"{sid}.json.stale")      # timing for the old words; kept, not deleted
    if not body.instrumental:
        with ALIGN_QUEUE.open("a") as q:
            q.write(sid + "\n")
    return {"ok": True, "lines": len(lines)}


# ---- Playground votes: 👍/👎 on looks while a song plays; training data for the per-song look generator ----
VOTES = CACHE / "look_votes.jsonl"


class Vote(BaseModel):
    vote: int                     # 1 or -1
    look: dict
    song: str | None = None
    tags: list = []
    at: int | None = None         # seconds into the song
    temperature: float | None = None
    source: str = "edit"          # edit / mutate / surprise


@app.post("/api/lab/vote")
def lab_vote(body: Vote):
    line = json.dumps({**body.model_dump(), "t": int(__import__("time").time())}, ensure_ascii=False)
    if body.vote not in (1, -1) or len(line) > 20000:
        raise HTTPException(400, "Bad vote")
    with VOTES.open("a") as f:
        f.write(line + "\n")
    lines = VOTES.read_text().splitlines()
    return {"total": len(lines), "up": sum('"vote": 1,' in x for x in lines)}


# ---- Fix-it notes ("this needs fixing"), likes / removal queue, listening log, library health ----
# All user data: written atomically, never deleted here. notes.json is a to-do list for whoever works on the player.
NOTES, FEEDBACK, LISTEN, STATUS = CACHE / "notes.json", CACHE / "feedback.json", CACHE / "listen_log.jsonl", CACHE / "pipeline_status.json"


def _read(p, default):
    return json.loads(p.read_text()) if p.exists() else default


def _write(p, data):
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1))
    tmp.replace(p)


class Note(BaseModel):
    text: str
    area: str = "other"           # visualizer / lyrics / library / player / other
    context: dict = {}            # song, time, look... captured by the player


@app.get("/api/notes")
def get_notes():
    return {"notes": _read(NOTES, [])}


@app.post("/api/notes")
def add_note(body: Note):
    if not body.text.strip() or len(body.text) > 5000 or len(json.dumps(body.context)) > 20000:
        raise HTTPException(400, "Bad note")
    import time, secrets
    notes = _read(NOTES, [])
    n = {"id": secrets.token_hex(4), "text": body.text.strip(), "area": body.area[:30], "context": body.context,
         "status": "open", "at": int(time.time())}
    notes.append(n)
    _write(NOTES, notes)
    return n


class NotePatch(BaseModel):
    status: str                   # open / done / archived (never deleted)


@app.patch("/api/notes/{nid}")
def patch_note(nid: str, body: NotePatch):
    if body.status not in ("open", "done", "archived"):
        raise HTTPException(400, "Bad status")
    notes = _read(NOTES, [])
    for n in notes:
        if n["id"] == nid:
            n["status"] = body.status
            _write(NOTES, notes)
            return n
    raise HTTPException(404, "No such note")


class Feedback(BaseModel):
    id: str
    kind: str                     # like / dislike / clear


@app.get("/api/feedback")
def get_feedback():
    return _read(FEEDBACK, {})


@app.post("/api/feedback")
def set_feedback(body: Feedback):
    """like, or dislike = the removal queue (nothing is deleted: removals are confirmed later)."""
    if body.id not in songs or body.kind not in ("like", "dislike", "clear"):
        raise HTTPException(400, "Bad feedback")
    import time
    fb = _read(FEEDBACK, {})
    if body.kind == "clear":
        fb.pop(body.id, None)
    else:
        fb[body.id] = {"kind": body.kind, "at": int(time.time())}
    _write(FEEDBACK, fb)
    return {"ok": True}


class Listen(BaseModel):
    id: str
    event: str                    # play / skip / finish
    at: float = 0                 # seconds into the song
    dur: float = 0


@app.post("/api/listen")
def listen(body: Listen):
    if body.id not in songs or body.event not in ("play", "skip", "finish"):
        raise HTTPException(400, "Bad event")
    import time
    with LISTEN.open("a") as f:
        f.write(json.dumps({**body.model_dump(), "t": int(time.time())}) + "\n")
    return {"ok": True}


@app.get("/api/status")
def status():
    """Library health: what's indexed / tagged / fingerprinted / has lyrics (pipeline_status.py), notes and queues."""
    import time
    st = _read(STATUS, {})
    if time.time() - st.get("generated", 0) > 1800:        # refresh when older than 30 min (a second or two)
        subprocess.run([sys.executable, str(APP / "pipeline_status.py")], capture_output=True, timeout=120)
        st = _read(STATUS, {})
    steps = {k: {"done": v["done"], "left": len(v["missing"])} for k, v in st.get("steps", {}).items()}
    fb = _read(FEEDBACK, {})
    q = ALIGN_QUEUE.read_text().split() if ALIGN_QUEUE.exists() else []
    return {"songs": len(songs), "generated": st.get("generated"), "steps": steps,
            "likes": sum(1 for v in fb.values() if v["kind"] == "like"), "removals": sum(1 for v in fb.values() if v["kind"] == "dislike"),
            "align_queue": len(set(q)), "notes_open": sum(1 for n in _read(NOTES, []) if n["status"] == "open")}


app.mount("/", StaticFiles(directory=APP / "web", html=True), name="web")
