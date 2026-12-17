"""Write frozen.json: every preset in web/ring.js (on the commit you run it on) as an explicit look, one farm job each.
Regenerate only when a preset's *rendering* was changed on purpose; comparing against it finds accidental regressions.
    python3 tools/baseline/make_jobs.py [song1.m4a song2.mp3 ...] > tools/baseline/frozen.json
Songs are file names in the farm's songs/ folder, used in turn (default: song.m4a).
"""
import json, re, sys
from pathlib import Path

src = (Path(__file__).resolve().parents[2] / "web/ring.js").read_text()
block = src[src.index("export const LOOKS = {"):]
block = block[:block.index("\n};")]
songs = sys.argv[1:] or ["song.m4a"]
renders = []
for name, body in re.findall(r'^\s*"([^"]+)":\s*(\{.*\}),?\s*$', block, re.M):
    look = json.loads(re.sub(r'([{,]\s*)(\w+):', r'\1"\2":', body))
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    renders.append({"name": slug, "look": look, "song": songs[len(renders) % len(songs)], "t0": 64})
print(json.dumps({"parallel": 4, "defaults": {"secs": 5, "warmup": 6, "w": 960, "h": 540}, "renders": renders}, indent=1))
