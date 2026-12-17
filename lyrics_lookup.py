"""Look songs up on LRCLIB (free lyrics database, no key). Runs on the server.

For each song: /api/get (title, artist, album, duration), then /api/search fallbacks. A hit must match the
song's duration within MAX_DIFF seconds (so a remix or live version doesn't get the original's timing).
Raw results go to cache/lyrics/lrclib.jsonl (resumable, one line per song); hits with words are written to
cache/lyrics/<id>.json. LRCLIB's "instrumental" flag is recorded too (useful for vocal detection).
Usage: python lyrics_lookup.py [--ids a,b] [--limit N] [--redo-missing]
"""
import argparse
import json
import re
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from config import CACHE
OUT = CACHE / "lyrics"
LOG = OUT / "lrclib.jsonl"
UA = "music-player/1.0"
MAX_DIFF = 3.0
GAP = 0.55  # seconds between requests (< 2 req/s)
_last = [0.0]

JUNK = re.compile(r"\s*[\(\[](?:official[^\)\]]*|offical[^\)\]]*|lyrics?[^\)\]]*|audio|hd|hq|visuali[sz]er|music video|"
                  r"id: ?\d+|explicit|clean|radio edit|single version|album version|remaster(?:ed)?[^\)\]]*)[\)\]]", re.I)
FEAT = re.compile(r"\s*[\(\[]?\s*\b(?:feat\.?|ft\.?|featuring)\s+[^\)\]]*[\)\]]?", re.I)


def clean_title(t):
    t = re.sub(r"<[^>]*>", "", t)
    t = JUNK.sub("", t)
    t = FEAT.sub("", t)
    t = re.sub(r"\[[0-9A-Za-z_-]{11}\]", "", t)  # youtube id
    t = t.strip(" -_~*")
    if " - " in t and len(t.split(" - ")[0]) < 40:  # "Artist - Title"
        t = t.split(" - ", 1)[1]
    return re.sub(r"\s+", " ", t).strip()


def first_artist(a):
    return re.split(r",| & | x | X | feat\.? | ft\.? | and |/", a or "")[0].strip()


def norm(s):
    return re.sub(r"[^a-z0-9]+", "", (s or "").lower())


def call(path, **params):
    wait = GAP - (time.time() - _last[0])
    if wait > 0:
        time.sleep(wait)
    url = "https://lrclib.net" + path + "?" + urllib.parse.urlencode({k: v for k, v in params.items() if v not in (None, "")})
    for attempt in range(3):
        _last[0] = time.time()
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=20) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code == 429:
                time.sleep(10 * (attempt + 1))
                continue
            raise
        except (urllib.error.URLError, TimeoutError):
            time.sleep(3 * (attempt + 1))
    return None


def ok(rec, song, title):
    if not rec or rec.get("duration") is None:
        return False
    if abs(rec["duration"] - song["duration"]) > MAX_DIFF:
        return False
    if norm(title) not in norm(rec.get("trackName")) and norm(rec.get("trackName")) not in norm(title):
        return False
    arts = [norm(a) for a in re.split(r",| & | x |/", song.get("artist") or "") if norm(a)]
    ra = norm(rec.get("artistName"))
    return not arts or any(a in ra or ra in a for a in arts)


def rank(rec, song):
    return (bool(rec.get("syncedLyrics")), bool(rec.get("plainLyrics")) or rec.get("instrumental"), -abs(rec["duration"] - song["duration"]))


def lookup(song):
    title, artist = clean_title(song["title"]), song.get("artist") or ""
    fa = first_artist(artist)
    tries = []
    for a in dict.fromkeys([artist, fa]):
        r = call("/api/get", track_name=title, artist_name=a, album_name=song.get("album"), duration=round(song["duration"]))
        tries.append("get")
        if ok(r, song, title) and (r.get("plainLyrics") or r.get("instrumental")):
            return r, tries
    cands = []
    for q in ({"track_name": title, "artist_name": fa}, {"q": f"{fa} {title}"}):
        res = call("/api/search", **q) or []
        tries.append("search")
        cands += [r for r in res if ok(r, song, title)]
        if any(r.get("syncedLyrics") for r in cands):
            break
    cands.sort(key=lambda r: rank(r, song), reverse=True)
    return (cands[0] if cands else None), tries


def save(song, rec):
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    (OUT / f"{song['id']}.json").write_text(json.dumps({
        "source": "lrclib", "lrclib_id": rec["id"], "synced": rec.get("syncedLyrics") or "",
        "plain": rec.get("plainLyrics") or "", "confidence": 1.0, "checked_at": now,
        "match": {"track": rec.get("trackName"), "artist": rec.get("artistName"), "duration": rec.get("duration")}},
        ensure_ascii=False, indent=1))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids", default="")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--redo-missing", action="store_true")
    a = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    songs = json.loads((CACHE / "library.json").read_text())["songs"]
    hidden = set(json.loads((CACHE / "hidden.json").read_text())) if (CACHE / "hidden.json").exists() else set()
    songs = [s for s in songs if s["id"] not in hidden and s.get("duration")]
    if a.ids:
        songs = [s for s in songs if s["id"] in set(a.ids.split(","))]
    done = {}
    if LOG.exists():
        for l in LOG.read_text().splitlines():
            if l.strip():
                r = json.loads(l)
                done[r["id"]] = r
    todo = [s for s in songs if s["id"] not in done or (a.redo_missing and done[s["id"]]["result"] == "missing")]
    if a.limit:
        todo = todo[:a.limit]
    print(f"{len(todo)} to look up ({len(done)} logged)", flush=True)
    counts = {}
    with LOG.open("a") as log:
        for i, s in enumerate(todo, 1):
            try:
                rec, tries = lookup(s)
            except Exception as e:
                print("  error", s["id"], e, flush=True)
                continue
            if not rec:
                result = "missing"
            elif rec.get("instrumental") and not rec.get("plainLyrics"):
                result = "instrumental"
            else:
                result = "synced" if rec.get("syncedLyrics") else "plain"
                save(s, rec)
            counts[result] = counts.get(result, 0) + 1
            log.write(json.dumps({"id": s["id"], "result": result, "lrclib_id": rec and rec["id"],
                                  "title": clean_title(s["title"]), "tries": len(tries)}) + "\n")
            log.flush()
            if i % 50 == 0 or i == len(todo):
                print(f"  {i}/{len(todo)} {counts}", flush=True)


if __name__ == "__main__":
    main()
