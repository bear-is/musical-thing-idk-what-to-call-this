#!/usr/bin/env python3
"""Stage a web dir + jobs file that render directed clips on the farm, through the same createDirector() the player uses.

    python3 tools/director/preview.py <web dir> <stage dir> <name> clip [clip ...]   then
    tools/render/farm.sh <stage dir>/web <stage dir>/<name>.json <out dir>

clip = song@t0+secs[:key=value,...]      e.g.  mysong@50+30:seed=2,family=dubstep
  song = a song script name in $DIRECTOR_SCRIPTS (default ./scripts, made by pc/song_script.py --files); the farm
  plays songs/<song>.m4a, or the exact file if you write it with an extension (mysong.mp3@50+30).
  plain=1    the same clip with one static look and no director (for A/B);  look=<preset>  picks it (default "Drop machine")
  mute=1     the director's looks without drive/tension/impact
Also: "test" = run director.test.js on every script in $DIRECTOR_SCRIPTS in the farm's browser (results show up in index.json under "errors").
No harness changes: the staged ring.js wraps the real one (ring_core.js) and adds ring.directClip(), called as a job event."""
import json
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WRAP = """import * as core from "./ring_core.js";
import { direct, createDirector } from "./director.js";
export * from "./ring_core.js";
const color = await import("./fx/color.js").catch(() => null);
export function createRing(canvas, audio) {
  let d = null, ring = null;
  const tick = () => { requestAnimationFrame(tick); if (d) d.update(audio.analyser().time, audio.playing()); };
  requestAnimationFrame(tick);                       // runs before the ring's own frame, like a player loop would
  ring = core.createRing(canvas, audio);
  return { ...ring,
    directClip(script, o = {}) {
      const plan = direct(script, { options: core.LOOK_OPTIONS, palettes: color?.CURATED_LIST, ...o });
      const r = o.mute ? { setLook: ring.setLook, snap: ring.snap, getLook: ring.getLook } : ring;
      d = createDirector(r, plan);
      console.error("PLAN " + JSON.stringify({ f: plan.family, p: plan.palette, s: plan.sections.map(s => s.label + s.group + "@" + s.start.toFixed(0)).join(" "),
        c: plan.cues.filter(c => c.type === "look").map(c => c.t.toFixed(0) + ":" + c.look.space + "/" + c.look.camera + "/" + c.look.shaders.join("+")) }));
    },
    async directorTest(scripts) { const m = await import("./director.test.js"); console.error("TEST " + JSON.stringify(m.run(scripts, core.LOOK_OPTIONS))); } };
}
"""
web, stage, name, clips = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4:]
SCRIPTS = Path(os.environ.get("DIRECTOR_SCRIPTS", "scripts"))


def script(s):
    return json.loads((SCRIPTS / f"{s}.json").read_text()) | {"id": s}


shutil.rmtree(stage / "web", ignore_errors=True)
shutil.copytree(web, stage / "web")
(stage / "web/ring.js").rename(stage / "web/ring_core.js")
(stage / "web/ring.js").write_text(WRAP)
renders = []
for n, c in enumerate(clips, 1):
    if c == "test":
        shutil.copy(ROOT / "tools/director/director.test.js", stage / "web/director.test.js")
        allsongs = [script(p.stem) for p in sorted(SCRIPTS.glob("*.json")) if not p.stem.startswith("_")]
        renders.append({"name": f"{name}-test", "song": os.environ.get("TEST_SONG", "song.m4a"), "t0": 1, "secs": 1, "warmup": 1,
                        "events": [[0, {"call": "directorTest", "args": [allsongs]}]]})
        continue
    head, _, kv = c.partition(":")
    o = dict(x.split("=", 1) for x in kv.split(",") if x)
    song, _, when = head.partition("@")
    song, _, ext = song.partition(".")
    t0, _, secs = when.partition("+")
    r = {"name": f"{name}-{n}-{song}" + "".join(f"-{k}{v}" for k, v in o.items()).replace(" ", ""),
         "song": song + "." + (ext or "m4a"), "t0": float(t0), "secs": float(secs), "warmup": 8}
    if o.pop("plain", None):
        r["look"] = o.pop("look", "Drop machine")
    else:
        r["events"] = [[-100, {"call": "directClip", "args": [script(song), o]}]]
    renders.append(r)
(stage / f"{name}.json").write_text(json.dumps({"parallel": 4, "defaults": {"w": 960, "h": 540, "fps": 30}, "renders": renders}))
print(f"{len(renders)} renders -> {stage}/{name}.json")
