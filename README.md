# music-player

A self-hosted music player for your own music files, with a WebGL particle visualizer.

A small FastAPI server indexes a folder of music and streams it to a web app. The web app's visualizer is a
glowing particle ring, inspired by the NCS (NoCopyrightSounds) music-video visualizer. It was rewritten
from scratch in WebGL2 and extended with 4D shapes, shape morphs, a camera rig, post effects and lyrics shown
inside the 3D scene. Optional scripts on a GPU machine tag songs by genre and mood, and add word-timed lyrics.

This is a hobby project for one person's library, shared as-is. Expect rough edges.

## Features

**Player** (`/`)
- Opens on a full-screen visualizer with a few controls that fade out; `Q` shrinks it into a card and brings in the
  library (songs, artists, albums, playlists, liked songs, queue) and a player bar. The UI accent colour follows the
  visualizer's live palette.
- Search, cover art, streaming with seeking (HTTP Range), shuffle / repeat, volume, keyboard shortcuts (`?`),
  media-session keys.
- Like / "don't want this" (a removal queue; nothing is deleted), a play / skip / finish log, and a fix list: notes
  about anything that looks wrong, saved with the song, time and look.
- Advanced page: default look, library health (what's indexed, tagged, has lyrics), removal queue, metadata fixes.
- Lyrics: synced lyrics from LRCLIB or from the transcription pipeline, an in-player editor for fixing words and
  timing, word-level timing when aligned.
- Playlists and metadata fixes proposed by an LLM (optional, see below), applied only after you approve them.

**Visualizer** (`web/ring.js` + `web/fx/`)
- Particle ring driven by an AnalyserNode: bass, kicks, energy and a drop detector move the form.
- Shapes: sphere, 4D hypersphere and tesseract, an endless flight through tesseract cells, the regular 4D polytopes
  (5-, 8-, 16-, 24-, 120- and 600-cell) as particle wireframes with perspective or stereographic projection, plus
  torus, torus knot, galaxy, helix, supershape and a spectrum ring.
- Morphs between shapes, timed to bars.
- Cameras: outside, inside, dive, orbit, orbit-dive, track, track-orbit, pendulum, top-down, with layers like punch,
  roll and drift. All motion follows the music, and silence means stillness.
- Post effects (feedback warp, chromatic aberration, kick punch, god rays, lens streaks, flash, fisheye, film grade,
  thermal...). They scale with a live intensity value, with a photosensitivity cap on flashes.
- Colour: genre colours, curated OKLCH palettes, custom colours, colour behaviours (by flow/height/depth, bar hue,
  mono, dynamics), and palettes proposed from a song's feel.
- Lyrics in the 3D scene (glow / words / orbit styles), following the camera, with per-word timing when available.
- A "director" (`web/director.js`) that turns a song-structure script (beats, sections, drops from
  `pc/song_script.py`) into a timeline of looks and impacts. Right now it is used by the render-farm preview
  (`tools/director/`), not by the player.

**Playground** (`/lab.html`)
- Build looks with every option, assign palettes to genre tags, mutate a look by a "temperature", 👍/👎 votes logged
  as data. Needs genre tags from the GPU pipeline to show anything.

**Test lab** (`/testlab.html`)
- A gallery of rendered clips (from the render farm) with 1-5 star ratings and notes.

**Render farm** (`tools/render/`)
- Deterministic offline renders of looks on real songs: a virtual clock plus an AnalyserNode clone fed from the
  decoded file, driven by Playwright in headless Edge on a GPU machine. Outputs mp4s, contact sheets and simple
  metrics (brightness, motion, JS errors). Also a UI checker and a camera-motion probe.

## Architecture

```
 GPU machine (optional, CUDA)                server (e.g. a Raspberry Pi)                 browser
 ───────────────────────────                 ──────────────────────────────               ─────────────────
 pc/tag_audio.py    MAEST styles  ─┐         server.py (FastAPI, :8090)                   web/index.html  player
 pc/clap_audio.py   CLAP moods     │ jsonl    ├─ /api/library, /stream, /art              web/lab.html    playground
 pc/transcribe.py   Demucs+Whisper ├───────▶  ├─ /api/lyrics (GET/PUT)          ◀──────▶  web/testlab.html
 pc/align_words.py  MMS word times │ (copy)   ├─ /api/tags, /palettes, /playlists         web/ring.js + fx/
 pc/song_script.py  beats/sections ┘          ├─ /api/proposals, /lab/*                    (WebGL2 visualizer)
        ▲                                     └─ static files from web/
        │ streams audio over HTTP (MUSIC_API)  library scripts write JSON into MUSIC_CACHE:
        └──────────────────────────────────── index_library.py, make_tags.py, lyrics_*.py, ...
                                              MUSIC_ROOT = your music folder (read-only)
```

All state is plain JSON files in `MUSIC_CACHE`. Nothing writes to your music files.

## Running it

Requirements: Python 3.10+ and a folder of music (m4a, mp3, flac, ogg, opus, wav, aac).

```sh
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt

export MUSIC_ROOT=~/Music            # your music folder (default ~/Music)
export MUSIC_CACHE=./cache           # generated data (default ./cache next to the code)

python3 index_library.py             # scan the library -> cache/library.json
uvicorn server:app --host 127.0.0.1 --port 8090
```

Open http://localhost:8090. The visualizer needs a browser with WebGL2.

**There is no login.** Keep the server on localhost or a private network you trust. `deploy/music-player.service`
is an example systemd unit.

Configuration (environment variables):

| Variable | Default | Used by |
|---|---|---|
| `MUSIC_ROOT` | `~/Music` | server, `index_library.py` |
| `MUSIC_CACHE` | `./cache` | server and all library scripts |
| `MUSIC_API` | `http://localhost:8090` | GPU scripts in `pc/`, `tools/render/uicheck.py` |
| `CLAUDE_BIN` | `claude` | the optional LLM helpers |
| `FARM_HOST`, `FARM_DIR` | `render-host`, `C:/viz-render` | render-farm shell scripts |

### Library scripts (run on the server)

| Script | What it does |
|---|---|
| `index_library.py` | Scans `MUSIC_ROOT` with mutagen, cleans obvious tag junk, flags songs that need a closer look, applies approved fixes. Also runs from the player's rescan button. |
| `find_dupes.py` | Proposes duplicates and podcasts to hide (read-only, writes a proposal file). |
| `lyrics_lookup.py` | Looks songs up on LRCLIB (free, no key) and matches by duration. |
| `lyrics_status.py` | Combines LRCLIB, CLAP and Whisper signals into vocal / instrumental labels and writes transcribed lyrics. |
| `lyrics_words_publish.py` | Publishes word timing from `pc/align_words.py` for the player. |
| `make_tags.py` | Turns MAEST's 400 Discogs styles (and CLAP scores) into about 40 genre tags. |
| `pipeline_status.py` | Shows what is still missing per song and per step. |
| `clean_with_haiku.py`, `make_playlists.py` | Optional: ask Claude Haiku (through the Claude Code CLI, `claude -p`) to propose metadata fixes in one house style, and to build playlists with a visualizer look per track. Needs Claude Code installed and logged in. Fixes are only proposals until you approve them in the player. |

### Optional GPU pipelines (`pc/`)

These run on any machine with an NVIDIA GPU. They stream songs from the server (`MUSIC_API`) and write JSON
lines that you copy into `MUSIC_CACHE`. Each step has its own virtualenv because the `transformers` versions
conflict. See `pc/requirements.txt`.

| Step | Script | Models / libraries |
|---|---|---|
| Genre styles | `tag_audio.py` | MAEST (`mtg-upf/discogs-maest-30s-pw-129e`, 400 Discogs styles), transformers 5 |
| Moods, sound embeddings | `clap_audio.py`, `vocal_clap.py` | CLAP (`laion/larger_clap_general`), transformers 4.x |
| Lyrics by ear | `transcribe.py` | Demucs (htdemucs) to pull out vocals, then Whisper large-v3 |
| Word timing | `align_words.py` | Demucs vocal stem + torchaudio MMS_FA forced alignment (uroman for non-Latin scripts) |
| Song structure | `song_script.py`, `plot_script.py` | Beat This! (optional) or librosa, SciPy: beats, sections, drops |
| Helpers | `lyrics_wer.py`, `dump_labels.py`, `run_*.bat` | word error rate check, MAEST label list, Windows job runners |

A CUDA GPU with about 8 GB+ of VRAM is comfortable for Whisper large-v3 and Demucs. Some model weights have
non-commercial licenses (see "Third-party terms" below).

### Render farm (`tools/`)

```sh
export FARM_HOST=my-gpu-box FARM_DIR=C:/viz-render
tools/render/farm.sh web jobs.json out/
```

See `tools/render/README.md`. The scripts expect a Windows machine with PowerShell over ssh. `tools/baseline/`
builds and compares regression renders of every preset. `tools/director/preview.py` stages directed clips.
`tools/lab_publish.py` pushes renders into the test lab.

## Not included

- No music, lyrics, cover art, playlists, tags or any other library data. Everything in `MUSIC_CACHE` is generated
  from your own files.
- No renders, reference videos or screenshots.
- No tools for downloading music.
- No templates or assets from any existing visualizer. The visualizer is a from-scratch WebGL2 implementation; its
  base form constants were measured from the NCS After Effects templates (see `CREDITS.md`). Not affiliated with NCS.

## Third-party terms

The code in this repo is released under the Unlicense (see `LICENSE`), except for the 3D simplex noise in
`web/ring.js`, which comes from webgl-noise (MIT, notice kept in the file). Everything else the project uses is
installed or downloaded separately and keeps its own terms:

- **mutagen** (tag reading, a server dependency you install) is GPL-2.0-or-later. The other Python and JS
  dependencies (FastAPI, Uvicorn, PyTorch, transformers, Demucs, librosa, Playwright, ...) use permissive licenses.
- **Model weights** downloaded by the optional GPU scripts keep their own licenses, and some are non-commercial:
  MAEST (`mtg-upf/discogs-maest-30s-pw-129e`) is CC BY-NC-SA 4.0 and the torchaudio MMS_FA aligner is CC BY-NC 4.0.
  Whisper, LAION CLAP and Demucs weights are under permissive licenses. Check each model card before using them.
- **Lyrics from LRCLIB** (lrclib.net) are subject to LRCLIB's terms and the rights of the lyric owners. None are
  included here.
- Fonts (Inter, Chakra Petch) load from Google Fonts under the SIL Open Font License.

See `CREDITS.md` for the ideas, papers and tools the project draws on.

## How this was made

The code was written by Claude (Anthropic's AI model) through Claude Code. The project's author directed the work,
tested every build on real hardware (the server, a GPU PC and the browsers) and made the design and taste calls.
The optional library helpers (`clean_with_haiku.py`, `make_playlists.py`) also use Claude Haiku at run time.

## License

[The Unlicense](https://unlicense.org): public domain. See `LICENSE`.
