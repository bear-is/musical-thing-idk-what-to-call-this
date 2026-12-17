# Credits

What this project draws on, and what was taken or learned from each. Links are given only where we are sure of
them. Nothing below is bundled in this repo except the simplex noise code noted under "Visualizer".

## The look that inspired it

- **NCS (NoCopyrightSounds) music videos** (https://ncs.io): the glowing, audio-reactive particle orb, the genre
  colour conventions and the split "track info + visualizer" feel. No NCS logos, artwork or videos are used.
- **The NCS After Effects templates, built on Trapcode Form (Red Giant, now Maxon)**: the base form constants in
  `web/ring.js` (grid size, sphere radius, fractal displacement, flow and evolution, glow thresholds per era) were
  measured from those templates and re-implemented from scratch in WebGL2. No template files or exported assets
  are included.

## Visualizer

- **webgl-noise** by Ian McEwan, Ashima Arts and Stefan Gustavson (https://github.com/stegu/webgl-noise, MIT): the
  3D simplex noise in `web/ring.js` is their code (license notice kept in the file).
- **Inigo Quilez**: domain-warped fBm, the technique behind the `nebula` smoke
  (https://iquilezles.org/articles/warp/). The value-noise hash in `web/fx/fx.js` is a widely shared snippet in the
  style of his shaders.
- **MilkDrop** by Ryan Geiss: the feedback "warp" effect (previous frame zoomed, rotated and warped, with decay).
- **Jenn3d** (Fritz Obermeyer): the idea of drawing 4D polytopes by stereographic projection from the 3-sphere,
  with curved edges and nested cells.
- **Isoclinic rotations / the Hopf fibration**: the polytopes' music-driven 4D spin, where every point flows
  along a Hopf circle.
- **Johan Gielis's superformula** (Gielis, 2003): the music-driven `supershape` space.
- **Thin-film interference** (standard optics): the soap-bubble shader's iridescent colours.
- **Oklab / OKLCH** by Björn Ottosson (https://bottosson.github.io/posts/oklab/): the colour space used to design
  and blend the curated palettes.
- **Palmer, Schloss, Xu & Prado-León (2013, PNAS), "Music-color associations are mediated by emotion"**: faster or
  major music maps to lighter, more saturated, yellower colours; this drives the palette-from-feel proposals and
  the director's valence / arousal map.
- **Whiteford, Schloss, Helwig & Palmer (2018), "Color, music, and emotion: Bach to the blues"**: arousal and
  valence as the two factors behind music-colour matches.
- **Critically damped springs** (standard control theory): how the in-scene lyrics follow the camera without
  overshoot.
- **Ironbow** (the thermal-camera colour map): the `thermal` effect.

## Audio analysis and lyrics (optional GPU scripts)

- **Foote (2000), "Automatic audio segmentation using a measure of audio novelty"**: the checkerboard-kernel novelty
  on a self-similarity matrix used to find song sections in `pc/song_script.py`.
- **Beat This!** (CPJKU, https://github.com/CPJKU/beat_this): beat and downbeat tracking.
- **librosa** (https://librosa.org): fallback beat tracker, spectral features, spectrograms.
- **Demucs / HTDemucs** (Meta AI, https://github.com/facebookresearch/demucs): separates the vocals before
  transcription and alignment.
- **Whisper large-v3** (OpenAI, https://github.com/openai/whisper; run through Hugging Face transformers):
  transcribes lyrics that LRCLIB doesn't have.
- **MMS forced aligner** (Meta's Massively Multilingual Speech, via torchaudio's `MMS_FA`): word-level timing for
  lyrics.
- **uroman** (Ulf Hermjakob, USC ISI): romanises non-Latin lyrics for the aligner.
- **MAEST** (Music Technology Group, Universitat Pompeu Fabra;
  https://huggingface.co/mtg-upf/discogs-maest-30s-pw-129e): genre styles from the 400-label Discogs taxonomy.
- **LAION CLAP** (https://huggingface.co/laion/larger_clap_general): mood and subgenre scores, sound embeddings
  for finding near-duplicates, and the zero-shot vocal / instrumental check.
- **LRCLIB** (https://lrclib.net): free synced-lyrics database, looked up by title, artist and duration.

## Server, tools and fonts

- **FastAPI** (https://fastapi.tiangolo.com) and **Uvicorn**: the server.
- **mutagen**: reading tags, durations and cover art.
- **Playwright** (https://playwright.dev) with headless Microsoft Edge: the render farm and UI checker.
- **imageio-ffmpeg / FFmpeg** and **Pillow**: encoding renders and contact sheets.
- **Google Fonts** (https://fonts.google.com): Chakra Petch (Cadson Demak) and Inter (Rasmus Andersson).

## Made with

- **Claude** (Anthropic), through **Claude Code**: wrote the code, with the project's author directing and testing.
- **Claude Haiku**: the optional metadata-cleanup and playlist helpers.
