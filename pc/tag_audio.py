"""Tag songs with Discogs styles by listening to them (MAEST, trained on 400 Discogs styles).

Runs on a GPU machine (CUDA). Pulls songs from the player server's API (MUSIC_API), decodes with
PyAV to 16 kHz mono, scores 30-second windows across each song, and writes one JSON line per song:
  {"id", "styles": [[style, prob], ...top 8 over the whole song], "timeline": [[t0, [[style, prob] x3]], ...]}
Usage: python tag_audio.py OUT.jsonl [--sample N] [--ids id1,id2,...]
Resumes: songs already in OUT are skipped.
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
from transformers import AutoFeatureExtractor, AutoModelForAudioClassification

API = os.environ.get("MUSIC_API", "http://localhost:8090")   # the player server
MODEL = "mtg-upf/discogs-maest-30s-pw-129e"
SR, WIN, MAX_WINDOWS = 16000, 30, 12


def decode(data):
    with av.open(io.BytesIO(data)) as box:
        res = av.AudioResampler(format="flt", layout="mono", rate=SR)
        chunks = []
        for frame in box.decode(audio=0):
            for f in res.resample(frame):
                chunks.append(f.to_ndarray().reshape(-1))
        for f in res.resample(None):
            chunks.append(f.to_ndarray().reshape(-1))
    return np.concatenate(chunks) if chunks else np.zeros(SR, dtype=np.float32)


def windows(wave):
    n = SR * WIN
    if len(wave) <= n:
        return [(0, wave)]
    starts = list(range(0, len(wave) - n + 1, n))
    if len(starts) > MAX_WINDOWS:                       # long songs: spread the windows evenly
        idx = np.linspace(0, len(starts) - 1, MAX_WINDOWS).round().astype(int)
        starts = [starts[i] for i in idx]
    return [(s / SR, wave[s:s + n]) for s in starts]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--sample", type=int, default=0)
    ap.add_argument("--ids", default="")
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()

    songs = requests.get(f"{API}/api/library", timeout=30).json()["songs"]
    if a.ids:
        want = set(a.ids.split(","))
        songs = [s for s in songs if s["id"] in want]
    elif a.sample:
        random.Random(a.seed).shuffle(songs)
        songs = songs[:a.sample]
    done = set()
    try:
        with open(a.out, encoding="utf-8") as f:
            done = {json.loads(l)["id"] for l in f if l.strip()}
    except FileNotFoundError:
        pass
    todo = [s for s in songs if s["id"] not in done]
    print(f"{len(todo)} songs to tag ({len(done)} already done)", flush=True)

    dev = "cuda" if torch.cuda.is_available() else "cpu"
    fe = AutoFeatureExtractor.from_pretrained(MODEL, trust_remote_code=True)
    model = AutoModelForAudioClassification.from_pretrained(MODEL, trust_remote_code=True).to(dev).eval()
    labels = model.config.id2label
    t0 = time.time()
    with open(a.out, "a", encoding="utf-8") as out:
        for i, s in enumerate(todo, 1):
            try:
                wave = decode(requests.get(f"{API}/api/stream/{s['id']}", timeout=120).content)
                wins = windows(wave)
                feats = fe([w for _, w in wins], sampling_rate=SR, return_tensors="pt")
                with torch.no_grad():
                    probs = torch.sigmoid(model(**{k: v.to(dev) for k, v in feats.items()}).logits).cpu().numpy()
                mean = probs.mean(0)
                top = np.argsort(-mean)[:8]
                rec = {
                    "id": s["id"],
                    "styles": [[labels[int(j)], round(float(mean[j]), 4)] for j in top],
                    "timeline": [[round(t0w, 1), [[labels[int(j)], round(float(p[j]), 3)] for j in np.argsort(-p)[:3]]]
                                 for (t0w, _), p in zip(wins, probs)],
                }
                out.write(json.dumps(rec, ensure_ascii=False) + "\n")
                out.flush()
            except Exception as e:
                print(f"  failed {s['id']} {s['title']}: {e}", flush=True)
            if i % 10 == 0 or i == len(todo):
                rate = i / (time.time() - t0)
                print(f"  {i}/{len(todo)}  {rate:.2f} songs/s  ~{(len(todo) - i) / rate / 60:.0f} min left", flush=True)


if __name__ == "__main__":
    sys.exit(main())
