"""Have Haiku build playlists from the library, with a ring-visualizer look for every track.

Uses `claude -p --model haiku` (Claude Code CLI; set CLAUDE_BIN if it isn't on PATH). Writes MUSIC_CACHE/playlists.json.
Looks are validated against LOOK_OPTIONS (keep in sync with web/ring.js); bad values are dropped,
so the player falls back to its defaults for them.
"""
import json
import subprocess
import time
from pathlib import Path

from config import CACHE, CLAUDE
LIB, OUT = CACHE / "library.json", CACHE / "playlists.json"
PROPOSALS = CACHE / "proposals.json"

LOOK_OPTIONS = {
    "era": ["2013", "2014", "2015", "2022"],
    "color": ["Melodic dubstep", "Drum & bass", "House", "Future bass", "Trap", "Electro", "Chill", "Glitch hop",
              "Red · drumstep", "Whitened red · 2013", "Pink · DnB", "Yellow · house", "Green · trap",
              "Blue · melodic dubstep", "Cyan", "Purple · future house", "Orchid · moombahcore", "White"],
    "space": ["sphere", "hypersphere", "tesseract", "infinite", "5-cell", "16-cell", "24-cell", "120-cell", "600-cell",
              "8-cell", "torus", "torus knot", "galaxy", "helix", "supershape", "spectrum ring"],
    "shape": ["Circle", "Square", "Hexagon", "Star", "Flower"],
    "morph": ["off", "gentle", "wild"],
    "particles": [250, 400, 600],
    # kept in ring.js after the 2026-12-17 moving-camera audit (ring.js RETIRED lists what was dropped and why)
    "shaders": ["ethereal", "soap", "warp", "chroma", "punch", "rays", "streak", "flash", "fisheye", "grade", "thermal"],
    "camera": ["outside", "inside", "dive", "orbit", "orbitdive", "track", "trackorbit", "pendulum", "topdown"],
    "lyrics": ["glow", "words", "orbit", "off"],
    "projection": ["classic", "perspective", "stereo"],
    "polyColor": ["flow", "layer", "depth"],
    "polyPeel": ["off", "shell", "layer", "core"],
    "polyNodes": [False, True],
    "polyPulse": [False, True],
    "polySpin": ["drift", "music"],
}
SHADER_NOTES = """ethereal = soft dreamy bloom; soap = iridescent soap-bubble film on the particles.
These get wilder with the song's intensity by themselves (calm in breakdowns, wild on drops): warp = flowing feedback
trails streaming out of the orb; chroma = colour fringes; punch = bass punch zoom; rays = god rays from the orb;
streak = cinematic lens streaks; flash = exposure blast on drops; fisheye = lens bulge; grade = film look; thermal = heat-camera colours (ignores the palette).
Prefer readable shapes and smooth, music-locked motion; at most 3-4 effects, never busy stacks.
Good sets: ethereal+rays+grade (melodic, dreamy), fisheye+chroma+streak+grade (cinematic), warp+chroma on the hypersphere
with dive (neon, wild drops), soap alone or with ethereal (clean).
space: sphere = the classic particle orb; hypersphere = 4D, folds into ribbons; tesseract = 4D cube;
infinite = flying forever through the cells of one tesseract: each cell you enter becomes the centre (dive flies faster on energetic parts).
5-cell / 16-cell / 24-cell / 120-cell / 600-cell = glowing wireframes of the other regular 4D shapes, particles streaming
along their edges (simple and bold -> intricate and dense; the 120/600-cells suit big, atmospheric or orchestral tracks);
8-cell = the tesseract drawn the same way. For these, the best look is projection stereo (curved arcs, cells nested
inside each other) only for the 120-cell seen from inside (dive); otherwise projection perspective (straight edges:
curved ones read poorly), polySpin music, polyColor layer, polyNodes + polyPulse true (vertices flare and light
pulses fire on every beat); polyPeel core for the 120/600-cells (only the nested middle, no tangle).
torus / torus knot / galaxy / helix / supershape / spectrum ring = other shapes the orb can become.
morph: how much the orb's shape bends with the music. Colors: the first 8 are multicolour palettes.
camera: outside = classic view; inside = you float inside the orb, particles all around (great for big
atmospheric tracks); dive = the camera plunges in and out with the music (great for builds and drops);
orbit = slow circle round the orb; orbitdive = orbit that swoops in and out; topdown = looks down while
spinning; track = rides along the band like a racetrack; trackorbit = rides it while circling the band;
pendulum = swings side to side. lyrics: glow / words / orbit (letters on an arc over the orb) / off; off for instrumentals.
Use inside/dive for maybe a third of tracks, not all."""

PROMPT = """You are curating playlists for a music player whose visualizer is a glowing particle orb.
Mix well-known and rarely heard songs from the library, keeping each playlist coherent.

Make 3 playlists with clearly different moods (for example: one high-energy, one late-night / chill,
one built around a style you notice). 14 tracks each, ordered so the energy flows.
For every track choose a visualizer "look" that fits that song.

Look options (use only these values):
{options}
{notes}

Reply with only JSON:
{{"playlists": [{{"name": "...", "description": "one sentence", "tracks": [
  {{"id": "<song id>", "why": "a few words", "look": {{"era": "...", "color": "...", "space": "...",
    "shape": "...", "morph": "...", "particles": 250, "shaders": ["..."], "camera": "..."}}}}]}}]}}

Library (id | title | artist):
{library}
"""


def main():
    songs = json.loads(LIB.read_text())["songs"]
    fixes = json.loads(PROPOSALS.read_text()) if PROPOSALS.exists() else {}
    rows = []
    for s in songs:
        f = fixes.get(s["id"], {})
        rows.append(f'{s["id"]} | {f.get("title", s["title"])} | {f.get("artist", s["artist"])}')
    prompt = PROMPT.format(options=json.dumps(LOOK_OPTIONS), notes=SHADER_NOTES, library="\n".join(rows))
    t0 = time.time()
    out = subprocess.run(
        [CLAUDE, "-p", "--model", "haiku", "--disallowedTools", "Bash,Edit,Write,Read,WebFetch,WebSearch,Glob,Grep"],
        input=prompt, capture_output=True, text=True, timeout=900, cwd="/tmp",
    )
    text = out.stdout
    data = json.loads(text[text.find("{"):text.rfind("}") + 1])

    ids = {s["id"] for s in songs}
    clean, dropped = [], 0
    for pl in data.get("playlists", []):
        tracks = []
        for t in pl.get("tracks", []):
            if t.get("id") not in ids:
                dropped += 1          # Haiku made up or mangled an id
                continue
            look = {}
            for k, v in (t.get("look") or {}).items():
                if k == "shaders" and isinstance(v, list):
                    look[k] = [x for x in v if x in LOOK_OPTIONS["shaders"]]
                elif k in LOOK_OPTIONS and v in LOOK_OPTIONS[k]:
                    look[k] = v
            tracks.append({"id": t["id"], "why": str(t.get("why", ""))[:120], "look": look})
        if tracks:
            clean.append({"name": str(pl.get("name", "Playlist"))[:60], "description": str(pl.get("description", ""))[:200],
                          "by": "Haiku", "made": int(time.time()), "tracks": tracks})
    OUT.write_text(json.dumps({"playlists": clean}, ensure_ascii=False, indent=1))
    print(f"{len(clean)} playlists, {sum(len(p['tracks']) for p in clean)} tracks, {dropped} unknown ids dropped, {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
