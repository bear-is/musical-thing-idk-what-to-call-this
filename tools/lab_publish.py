"""Publish rendered experiments to the Test Lab (/testlab.html).

    python3 tools/lab_publish.py <area> <items.json>

items.json: [{"name", "title", "score" (optional predicted 1-10 score), "reason", "look", "song", "t0", "video": local mp4 path}, ...]
Copies everything to <MUSIC_CACHE>/lab/<area>/, writes items.json there and makes a poster frame per video with ffmpeg.
Set LAB_HOST to an ssh host to publish to a server's cache instead (LAB_DIR = that server's MUSIC_CACHE path).
Re-publishing an area replaces its items and media (ratings are kept: they're keyed by area/name).
"""
import json, os, shlex, shutil, subprocess, sys, tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
area, src = sys.argv[1], Path(sys.argv[2])
items = json.loads(src.read_text())
tmp = Path(tempfile.mkdtemp()) / area
tmp.mkdir(parents=True)
out = []
for it in items:
    v = Path(it["video"]).expanduser()
    if not v.is_absolute():
        v = src.parent / v
    name = it["name"]
    shutil.copy(v, tmp / f"{name}.mp4")
    out.append({**{k: v for k, v in it.items() if k != "video"}, "video": f"{name}.mp4", "poster": f"{name}.jpg"})
(tmp / "items.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
HOST = os.environ.get("LAB_HOST")
if HOST:
    dest = f"{os.environ.get('LAB_DIR', 'cache')}/lab/{area}"
else:
    from config import CACHE
    dest = str(CACHE / "lab" / area)
def run(cmd):
    subprocess.run(["ssh", HOST, cmd] if HOST else ["bash", "-c", cmd], check=True)
run(f"mkdir -p {shlex.quote(dest)}")
subprocess.run(["rsync", "-a", "--delete", f"{tmp}/", f"{HOST}:{dest}/" if HOST else f"{dest}/"], check=True)
# poster frames are made where the files end up (needs ffmpeg there)
posters = "; ".join(f"ffmpeg -loglevel error -y -ss {it.get('poster_t', 2)} -i {shlex.quote(it['name'])}.mp4 -frames:v 1 -q:v 4 {shlex.quote(it['name'])}.jpg" for it in items)
run(f"cd {shlex.quote(dest)} && {posters}")
print(f"published {len(out)} items to /testlab.html ({area})")
