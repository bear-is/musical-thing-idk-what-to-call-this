"""What's left to index / fingerprint, per song and per step. Read-only.

    python3 pipeline_status.py            # prints the table, writes MUSIC_CACHE/pipeline_status.json
Steps (in pipeline order):
  metadata   house-style title/artist/album checked by Haiku (clean_with_haiku.py --all): proposal pending or done
  art        cover art found (embedded or extracted)
  tags       genre tags from MAEST on the PC (pc/tag_audio.py -> make_tags.py)
  clap       CLAP sound embedding on the PC (pc/clap_audio.py -> make_tags.py)
  vocals     vocal / instrumental label (lyrics pipeline)
  lyrics     lyrics found (LRCLIB) or transcribed (Whisper), only for songs with vocals
  script     song script for the visual director (beats, sections, drops)
pipeline_status.json = {"generated", "songs": N, "steps": {step: {"done", "missing": [ids]}}}; feed "missing" lists to the
batch jobs so they only do new songs.
"""
import json, time
from pathlib import Path

from config import CACHE
load = lambda name, default: json.loads((CACHE / name).read_text()) if (CACHE / name).exists() else default
songs = load("library.json", {"songs": []})["songs"]
ids = [s["id"] for s in songs]
tags = load("song_tags.json", {}).get("songs", {})
emb_ids = set()
if (CACHE / "clap_emb.json").exists():
    emb_ids = set(load("clap_emb.json", {}))
lyr = load("lyrics_status.json", {}).get("songs", {})   # {"updated", "counts", "songs": {id: {label, lyrics, ...}}}
scripts = {p.stem for p in (CACHE / "scripts").glob("*.json")} if (CACHE / "scripts").exists() else set()
props, overrides = load("proposals.json", {}), load("overrides.json", {})
style_log = (CACHE / "clean-all.log").read_text() if (CACHE / "clean-all.log").exists() else ""
style_done = "done:" in style_log

def vocal_label(i):
    v = lyr.get(i) or {}
    return v.get("label") if v.get("label") in ("vocal", "instrumental") else None   # "unsure" isn't decided yet

checks = {
    "metadata": lambda s: style_done or s["id"] in props,
    "art": lambda s: bool(s.get("art")),
    "tags": lambda s: s["id"] in tags,
    "clap": lambda s: s["id"] in emb_ids,
    "vocals": lambda s: vocal_label(s["id"]) is not None,
    "lyrics": lambda s: vocal_label(s["id"]) == "instrumental" or (lyr.get(s["id"]) or {}).get("lyrics") in ("lrclib", "whisper", "user"),
    "script": lambda s: s["id"] in scripts,
}
out = {"generated": int(time.time()), "songs": len(ids), "steps": {}}
for step, ok in checks.items():
    missing = [s["id"] for s in songs if not ok(s)]
    out["steps"][step] = {"done": len(ids) - len(missing), "missing": missing}
(CACHE / "pipeline_status.json").write_text(json.dumps(out))
print(f"{len(ids)} songs in the library")
for step, v in out["steps"].items():
    pct = 100 * v["done"] / max(1, len(ids))
    print(f"  {step:9} {v['done']:5} done   {len(v['missing']):5} left   ({pct:.0f}%)")
