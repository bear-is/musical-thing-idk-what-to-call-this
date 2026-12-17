# Render farm

Renders looks on a GPU machine (Edge headless + Playwright, GPU WebGL), from real songs, deterministically.
The scripts assume a Windows machine reachable over ssh with PowerShell as the default shell.

    export FARM_HOST=render-host FARM_DIR=C:/viz-render     # ssh alias and working folder on the GPU machine
    tools/render/farm.sh <web dir> <jobs.json> <out dir>

Setup on the GPU machine: copy `render.py` and `harness.html` into `FARM_DIR`, create `FARM_DIR\.venv` with
`pip install playwright imageio-ffmpeg pillow` (it uses the installed Microsoft Edge, `channel="msedge"`), and put your test songs in
`FARM_DIR\songs` (not in git).

- `harness.html` runs `ring.js` on a virtual clock and feeds it an AnalyserNode clone computed from the decoded song,
  with the player's settings (fftSize 4096, smoothing 0.5, -80..-18 dB). Same input → same frames.
- `jobs.json`: `{"parallel": 6, "defaults": {...}, "renders": [{"name", "look", "song", "t0", "secs", "events"}]}`.
  `look` is a preset name, a full look, or `{"preset": "Classic orb", ...overrides}`. `events` = `[[songSeconds, look | {"call": "method", "args": [...]}], ...]`.
  `song` is a file name in `songs/`, e.g. `song.m4a`.
- Output per render: `<name>.mp4` (with audio), `<name>_sheet.jpg` (12 frames), and `index.json` (brightness, motion, JS errors).
- `uicheck.sh` drives a player page in the same browser (see `uicheck.py`); `../camera/probe.sh` logs camera motion per frame.
