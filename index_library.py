"""Scan MUSIC_ROOT and write library.json into MUSIC_CACHE (see config.py).

Plain code, no model: reads tags + duration with mutagen, cleans the obvious things,
and flags entries that need judgment (`review` list) for the Haiku pass (clean_with_haiku.py).
Corrections that were approved live in MUSIC_CACHE/overrides.json and are applied on top.
Unchanged files (same size + mtime) are reused from the previous index, so rescans are fast.
Songs listed in MUSIC_CACHE/hidden.json ({id: reason}) are left out of the library (duplicates, podcasts). The files
are never touched; hidden songs are kept under "hidden" in library.json so un-hiding is just removing the id.
"""
import hashlib
import json
import re
import sys
import time
from pathlib import Path

import mutagen

from config import ROOT, CACHE
OUT = CACHE / "library.json"
OVERRIDES = CACHE / "overrides.json"
HIDDEN = CACHE / "hidden.json"
AUDIO = {".m4a", ".mp3", ".flac", ".ogg", ".opus", ".wav", ".aac"}
FOLDER_NOISE = {"unknown album", "unknown artist", "media.localized", "music", "compilations"}
JUNK = re.compile(r"\s*[\(\[](official\s*(music\s*)?(video|audio|lyric video)|lyric video|lyrics|audio|hq|hd|visualizer)[\)\]]", re.I)


def first(tags, key):
    v = tags.get(key) if tags else None
    if isinstance(v, list):
        v = v[0] if v else None
    return str(v).strip() if v else None


def dedupe_artist(a):
    if not a:
        return a
    parts, seen = [p.strip() for p in a.split(",")], []
    for p in parts:
        if p and p.lower() not in [s.lower() for s in seen]:
            seen.append(p)
    return ", ".join(seen)


def title_from_filename(stem):
    stem = re.sub(r"\s*\[[A-Za-z0-9_-]{11}\]$", "", stem)          # youtube id suffix
    stem = re.sub(r"^\[?\d{1,3}\]?\s*[-.]?\s*", "", stem)            # "[27] - ", "04 "
    return stem.strip() or None


def describe(path):
    rel = path.relative_to(ROOT)
    source = rel.parts[0]
    folders = [p for p in rel.parts[1:-1] if p.lower() not in FOLDER_NOISE]
    f = mutagen.File(path, easy=True)
    tags = f.tags if f is not None else None
    raw = mutagen.File(path)
    has_art = bool(raw is not None and raw.tags and any(k.startswith("APIC") or k == "covr" for k in raw.tags.keys()))
    title, artist, album = first(tags, "title"), first(tags, "artist"), first(tags, "album")
    track = first(tags, "tracknumber")
    review = []

    if source == "world-of-goo-2":
        album = album or "World of Goo 2 Soundtrack"
        artist = artist or "World of Goo 2"
    if not title:
        title = title_from_filename(path.stem)
        review.append("title from filename")
    if not artist and folders:
        artist = folders[0]
        review.append("artist from folder")
    if not album and len(folders) > 1:
        album = folders[1]
    artist = dedupe_artist(artist)
    if title and JUNK.search(title):
        title = JUNK.sub("", title).strip()
    # "Artist - Title" baked into the title
    if title and " - " in title:
        left, right = title.split(" - ", 1)
        if artist and artist.lower() in left.lower():
            title, artist = right.strip(), left.strip()
        else:
            review.append("title contains ' - '")
    if not artist:
        review.append("no artist")

    return {
        "id": hashlib.sha1(str(rel).encode()).hexdigest()[:12],
        "path": str(rel),
        "source": source,
        "title": title or path.stem,
        "artist": artist or "Unknown artist",
        "album": album or "",
        "track": int(re.match(r"\d+", track).group()) if track and re.match(r"\d+", track) else None,
        "duration": round(f.info.length, 1) if f is not None and f.info else 0,
        "art": has_art,
        "review": review,
    }


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    old = {}
    if OUT.exists():
        prev_index = json.loads(OUT.read_text())
        for s in prev_index.get("songs", []) + prev_index.get("hidden", []):
            old[s["path"]] = s
    overrides = json.loads(OVERRIDES.read_text()) if OVERRIDES.exists() else {}

    songs, reused, failed = [], 0, []
    t0 = time.time()
    for p in sorted(ROOT.rglob("*")):
        if p.suffix.lower() not in AUDIO or not p.is_file():
            continue
        st = p.stat()
        rel = str(p.relative_to(ROOT))
        prev = old.get(rel)
        if prev and prev.get("_size") == st.st_size and prev.get("_mtime") == int(st.st_mtime):
            song = {k: v for k, v in prev.items() if k not in overrides.get(prev["id"], {})}
            reused += 1
        else:
            try:
                song = describe(p)
            except Exception as e:  # unreadable file: skip, but say so
                failed.append(f"{rel}: {e}")
                continue
            song["_size"], song["_mtime"] = st.st_size, int(st.st_mtime)
        song.update(overrides.get(song["id"], {}))   # approved corrections win
        songs.append(song)

    hidden_ids = json.loads(HIDDEN.read_text()) if HIDDEN.exists() else {}
    hidden = [s for s in songs if s["id"] in hidden_ids]
    songs = [s for s in songs if s["id"] not in hidden_ids]
    alnum = lambda x: re.sub(r"^[^\w]+", "", x.lower())   # "*wakadori" sorts under W, "- Airo -" under A
    songs.sort(key=lambda s: (alnum(s["artist"]), alnum(s["album"]), s["track"] or 0, alnum(s["title"])))
    OUT.write_text(json.dumps({"generated": int(time.time()), "count": len(songs), "songs": songs, "hidden": hidden}, ensure_ascii=False))
    flagged = sum(1 for s in songs if s["review"] and s["id"] not in overrides)
    print(f"{len(songs)} songs, {len(hidden)} hidden ({reused} unchanged) in {time.time() - t0:.0f}s; {flagged} flagged for review; {len(failed)} unreadable")
    for line in failed[:20]:
        print("  unreadable:", line)


if __name__ == "__main__":
    sys.exit(main())
