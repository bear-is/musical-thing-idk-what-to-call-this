"""Second listening pass: CLAP (LAION larger_clap_general) on a GPU machine. Needs transformers 4.x (.venv-clap).

For every song: cosine similarity to text prompts for subgenres the Discogs model doesn't know and
for moods, plus the song's audio embedding (a "sound fingerprint" for finding songs that sound alike).
Raw similarities are written; normalise them across the library later (z-scores), not per song.
Output: one JSON line per song: {"id", "sims": {label: float}, "emb": [512 floats]}
Usage: python clap_audio.py OUT.jsonl [--ids a,b] [--sample N]
"""
import os
import argparse
import io
import json
import random
import sys
import time

import av
import numpy as np
import requests
import torch
from transformers import ClapModel, ClapProcessor

API = os.environ.get("MUSIC_API", "http://localhost:8090")   # the player server
MODEL = "laion/larger_clap_general"   # larger_clap_music has a broken text tower on HF (all prompts embed the same)
SR, WIN, MAX_WINDOWS = 48000, 10, 6

GENRES = ["future bass", "melodic dubstep", "riddim dubstep", "phonk", "drumstep", "glitch hop", "complextro",
          "big room house", "nightcore", "lo-fi hip hop", "video game music", "epic orchestral", "solo piano", "8-bit chiptune"]
MOODS = ["euphoric", "aggressive", "dark", "dreamy", "calm", "sad", "happy", "epic", "playful", "mysterious", "energetic", "romantic"]
PROMPTS = {f"genre:{g}": f"This is a {g} song." for g in GENRES} | {f"mood:{m}": f"This song sounds {m}." for m in MOODS}


def decode(data):
    with av.open(io.BytesIO(data)) as box:
        res = av.AudioResampler(format="flt", layout="mono", rate=SR)
        chunks = [f.to_ndarray().reshape(-1) for frame in box.decode(audio=0) for f in res.resample(frame)]
        chunks += [f.to_ndarray().reshape(-1) for f in res.resample(None)]
    return np.concatenate(chunks) if chunks else np.zeros(SR, dtype=np.float32)


def windows(wave):
    n = SR * WIN
    if len(wave) <= n:
        return [wave]
    starts = np.linspace(0, len(wave) - n, min(MAX_WINDOWS, max(1, len(wave) // n))).astype(int)
    return [wave[s:s + n] for s in starts]


def as_tensor(out):
    return out if torch.is_tensor(out) else (getattr(out, "pooler_output", None) if getattr(out, "pooler_output", None) is not None else out[0])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--ids", default="")
    ap.add_argument("--sample", type=int, default=0)
    a = ap.parse_args()
    songs = requests.get(f"{API}/api/library", timeout=30).json()["songs"]
    if a.ids:
        songs = [s for s in songs if s["id"] in set(a.ids.split(","))]
    elif a.sample:
        random.Random(7).shuffle(songs)
        songs = songs[:a.sample]
    done = set()
    try:
        with open(a.out, encoding="utf-8") as f:
            done = {json.loads(l)["id"] for l in f if l.strip()}
    except FileNotFoundError:
        pass
    todo = [s for s in songs if s["id"] not in done]
    print(f"{len(todo)} songs ({len(done)} done)", flush=True)

    dev = "cuda" if torch.cuda.is_available() else "cpu"
    proc = ClapProcessor.from_pretrained(MODEL)
    model = ClapModel.from_pretrained(MODEL).to(dev).eval()
    labels = list(PROMPTS)
    with torch.no_grad():
        t = proc(text=[PROMPTS[k] for k in labels], return_tensors="pt", padding=True)
        temb = torch.nn.functional.normalize(as_tensor(model.get_text_features(**{k: v.to(dev) for k, v in t.items()})), dim=-1)
    t0 = time.time()
    with open(a.out, "a", encoding="utf-8") as out:
        for i, s in enumerate(todo, 1):
            try:
                wave = decode(requests.get(f"{API}/api/stream/{s['id']}", timeout=120).content)
                inp = proc(audio=windows(wave), sampling_rate=SR, return_tensors="pt")
                with torch.no_grad():
                    e = torch.nn.functional.normalize(as_tensor(model.get_audio_features(**{k: v.to(dev) for k, v in inp.items()})), dim=-1)
                    e = torch.nn.functional.normalize(e.mean(0, keepdim=True), dim=-1)
                    sims = (e @ temb.T)[0].cpu().numpy()
                out.write(json.dumps({"id": s["id"], "sims": {k: round(float(v), 4) for k, v in zip(labels, sims)},
                                      "emb": [round(float(x), 4) for x in e[0].cpu().numpy()]}) + "\n")
                out.flush()
            except Exception as ex:
                print(f"  failed {s['id']} {s['title']}: {ex}", flush=True)
            if i % 25 == 0 or i == len(todo):
                r = i / (time.time() - t0)
                print(f"  {i}/{len(todo)}  {r:.2f} songs/s  ~{(len(todo) - i) / r / 60:.0f} min left", flush=True)


if __name__ == "__main__":
    sys.exit(main())
