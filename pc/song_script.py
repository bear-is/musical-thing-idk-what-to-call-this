"""Song scripts: per-song structure for the visual director (runs on a GPU machine).

For each song: tempo, beats, downbeats, bar-level energy curves, labelled sections, predicted drops (snapped to
downbeats), build-ups leading into them, and quiet breakdowns. The player loads the script for the current song and
web/director.js turns it into a timeline of ring events.

    python song_script.py OUT_DIR --files songs/*.m4a        # local files (test set)
    python song_script.py OUT_DIR --library [--sample N] [--ids a,b]   # stream from the server's /api/stream/{id}
Writes OUT_DIR/<id>.json (id = file stem or library id), one file per song, atomically. Resume: stop it any time and run
the same command again; songs whose script already has this VERSION are skipped. Failures go to OUT_DIR/_failed.jsonl and
are retried on the next run. Songs are downloaded and decoded --workers ahead (default 3) while the GPU works.

Beats/downbeats: Beat This! (CPJKU, GPU) when installed, otherwise librosa's beat tracker + a bass-phase downbeat guess.
Sections: Foote novelty on a bar-synchronous self-similarity matrix (MFCC + chroma + band energies), plus the
energy-jump novelty, peak-picked. Drops: section starts where sub-150 Hz energy jumps vs the previous bars, scored up by a
rising riser (centroid / high band / onset density) before it and a near-silent gap right before the downbeat.
Env: .venv-struct (torch cu128, beat_this, librosa, av, numpy, scipy, requests). See requirements-struct.txt.
"""
import argparse
import collections
import io
import json
import os
import random
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import av
import numpy as np
import librosa
from scipy.ndimage import gaussian_filter1d

API = os.environ.get("MUSIC_API", "http://localhost:8090")   # the player server
SR = 22050
HOP = 512
VERSION = 2   # 2: section groups (repeats), mood.punch
NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def decode(src, sr=SR):
    with av.open(src if isinstance(src, str) else io.BytesIO(src)) as box:
        res = av.AudioResampler(format="flt", layout="mono", rate=sr)
        chunks = []
        for frame in box.decode(audio=0):
            for f in res.resample(frame):
                chunks.append(f.to_ndarray().reshape(-1))
        for f in res.resample(None):
            chunks.append(f.to_ndarray().reshape(-1))
    return np.concatenate(chunks).astype(np.float32) if chunks else np.zeros(sr, dtype=np.float32)


# ---------------------------------------------------------------- beats
_bt = None


def beats_model(y, sr):
    """Beat This! (final0 checkpoint). Returns (beats, downbeats) in seconds, or None if unavailable."""
    global _bt
    try:
        if _bt is None:
            import torch
            from beat_this.inference import Audio2Beats
            _bt = Audio2Beats(checkpoint_path="final0", device="cuda" if torch.cuda.is_available() else "cpu", dbn=False)
        b, d = _bt(y, sr)
        return np.asarray(b, float), np.asarray(d, float)
    except Exception as e:  # noqa: BLE001  (model missing or failed: fall back to DSP)
        print("  beat_this unavailable:", repr(e)[:200], file=sys.stderr)
        return None


def beats_dsp(y, sr, low_env, frame_t):
    _, bf = librosa.beat.beat_track(y=y, sr=sr, hop_length=HOP, units="frames")
    b = librosa.frames_to_time(bf, sr=sr, hop_length=HOP)
    # downbeat phase: the beat phase (of 4) whose beats carry the most sub-bass onset
    on = np.maximum(0, np.diff(low_env, prepend=low_env[0]))
    idx = np.clip(np.searchsorted(frame_t, b), 0, len(on) - 1)
    score = [on[idx[p::4]].mean() if len(idx[p::4]) else 0 for p in range(4)]
    return b, b[int(np.argmax(score))::4]


def regularise(beats, downbeats, dur):
    """Bars = downbeats; fill gaps (missing downbeats) by the median bar length, extend to the song's ends."""
    if len(downbeats) < 4:
        bl = 4 * float(np.median(np.diff(beats))) if len(beats) > 4 else 2.0
        downbeats = np.arange(beats[0] if len(beats) else 0, dur, bl)
    bl = float(np.median(np.diff(downbeats)))
    clean = [downbeats[0]]  # Beat This sometimes adds extra downbeats in quiet intros: drop ones too close
    for t in downbeats[1:]:
        if t - clean[-1] >= 0.75 * bl:
            clean.append(t)
    out = [clean[0]]
    for t in clean[1:]:
        while t - out[-1] > 1.5 * bl:
            out.append(out[-1] + bl)
        out.append(t)
    while out[0] - bl > 0:
        out.insert(0, out[0] - bl)
    while out[-1] + bl < dur:
        out.append(out[-1] + bl)
    return np.asarray(out), bl


# ---------------------------------------------------------------- features
def frame_features(y, sr):
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=HOP)) ** 2
    f = librosa.fft_frequencies(sr=sr, n_fft=2048)
    band = lambda a, b: S[(f >= a) & (f < b)].sum(0)  # noqa: E731
    feats = {
        "rms": librosa.power_to_db(S.sum(0) + 1e-10),
        "low": librosa.power_to_db(band(20, 150) + 1e-10),
        "mid": librosa.power_to_db(band(150, 4000) + 1e-10),
        "high": librosa.power_to_db(band(4000, 11000) + 1e-10),
        "cent": librosa.feature.spectral_centroid(S=np.sqrt(S), sr=sr)[0],
        "onset": librosa.onset.onset_strength(S=librosa.power_to_db(S), sr=sr),
    }
    mel = librosa.feature.melspectrogram(S=S, sr=sr, n_mels=64)
    feats["mfcc"] = librosa.feature.mfcc(S=librosa.power_to_db(mel), n_mfcc=14)[1:]
    feats["chroma"] = librosa.feature.chroma_stft(S=S, sr=sr)
    t = librosa.frames_to_time(np.arange(S.shape[1]), sr=sr, hop_length=HOP)
    return feats, t


def sync(x, t, edges, agg=np.mean):
    """Aggregate frame values (1-D or 2-D, time last) into intervals [edges[i], edges[i+1])."""
    idx = np.searchsorted(t, edges)
    out = []
    for a, b in zip(idx[:-1], idx[1:]):
        b = max(b, a + 1)
        out.append(agg(x[..., a:b], axis=-1))
    return np.stack(out, axis=-1)


def pct_norm(x, lo=5, hi=95):
    a, b = np.percentile(x, lo), np.percentile(x, hi)
    return np.clip((x - a) / max(b - a, 1e-6), 0, 1)


def group_sections(sections, F, thr=0.6):
    """Sections that sound alike get the same group number (chorus 2 = chorus 1), so the director can reuse a look.
    Each section = its mean and spread over bars of the z-scored features; greedy match within the same label."""
    reps = []
    for s in sections:
        X = F[:, s["bar0"]:s["bar1"]]
        v = np.concatenate([X.mean(1), 0.5 * X.std(1)])
        v = v / (np.linalg.norm(v) + 1e-9)
        kind = "calm" if s["label"] in ("intro", "breakdown", "outro") else s["label"]
        sims = [(float(v @ r), g) for g, (k, r) in enumerate(reps) if k == kind]
        best = max(sims, default=(-1, -1))
        if best[0] >= thr:
            s["group"], s["groupSim"] = best[1], round(best[0], 2)
        else:
            s["group"] = len(reps)
            reps.append((kind, v))


def key_estimate(chroma_mean):
    maj = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    mnr = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
    best = (-2, 0, "major")
    for k in range(12):
        for prof, mode in ((maj, "major"), (mnr, "minor")):
            r = np.corrcoef(chroma_mean, np.roll(prof, k))[0, 1]
            if r > best[0]:
                best = (r, k, mode)
    return {"tonic": NOTES[best[1]], "mode": best[2], "conf": round(float(best[0]), 3)}


# ---------------------------------------------------------------- structure
def foote(F, L):
    """Novelty from a self-similarity matrix of bar features F (dims x bars) with a Gaussian checkerboard of half-size L."""
    X = F / (np.linalg.norm(F, axis=0, keepdims=True) + 1e-9)
    S = X.T @ X
    n = S.shape[0]
    g = np.exp(-0.5 * (np.arange(-L, L) + 0.5) ** 2 / (0.5 * L) ** 2)
    K = np.outer(g, g) * np.outer(np.sign(np.arange(-L, L) + 0.5), np.sign(np.arange(-L, L) + 0.5))
    Sp = np.pad(S, L, mode="edge")
    nov = np.array([np.sum(Sp[i:i + 2 * L, i:i + 2 * L] * K) for i in range(n)])  # boundary *before* bar i
    nov = np.maximum(nov, 0)
    return nov / (nov.max() + 1e-9)


def peaks(nov, min_gap, thr):
    order = np.argsort(-nov)
    picked = []
    for i in order:
        if nov[i] < thr:
            break
        if all(abs(i - j) >= min_gap for j in picked):
            picked.append(int(i))
    return sorted(picked)


def analyse(y, sr, use_model=True):
    dur = len(y) / sr
    feats, ft = frame_features(y, sr)
    bt = beats_model(y, sr) if use_model else None
    method = "beat_this"
    if bt is None or len(bt[0]) < 16:
        bt = beats_dsp(y, sr, feats["low"], ft)
        method = "librosa"
    beats, downbeats = bt
    bars, bar_len = regularise(beats, downbeats, dur)
    edges = np.append(bars, min(dur, bars[-1] + bar_len))
    nb = len(bars)
    beat_len = float(np.median(np.diff(beats))) if len(beats) > 4 else bar_len / 4
    bpm = 60 / beat_len

    B = {k: sync(feats[k], ft, edges) for k in ("rms", "low", "mid", "high", "cent", "onset")}
    mf, ch = sync(feats["mfcc"], ft, edges), sync(feats["chroma"], ft, edges)

    # novelty: timbre/harmony SSM + loudness jumps (EDM sections are mostly about energy)
    zs = lambda a: (a - a.mean(-1, keepdims=True)) / (a.std(-1, keepdims=True) + 1e-6)  # noqa: E731
    F = np.vstack([zs(mf), zs(ch) * 0.6, zs(np.vstack([B["rms"], B["low"], B["high"]])) * 1.5])
    nov = foote(F, 4)
    ej = np.abs(np.diff(gaussian_filter1d(B["rms"], 0.7), prepend=B["rms"][0]))
    lj = np.abs(np.diff(gaussian_filter1d(B["low"], 0.7), prepend=B["low"][0]))
    nov_e = (ej + lj) / (np.max(ej + lj) + 1e-9)
    novelty = 0.6 * nov + 0.4 * nov_e
    cuts = peaks(novelty, 4, 0.18)
    # snap to 4-bar phrase grid when a phrase line is within one bar (EDM is phrase-square)
    cuts = sorted({c for c in cuts if 2 <= c <= nb - 2})
    bounds = [0] + cuts + [nb]

    # curves (0-1 within this song)
    energy = pct_norm(B["rms"])
    low = pct_norm(B["low"])
    bright = pct_norm(B["cent"])
    onset = pct_norm(B["onset"])
    high = pct_norm(B["high"])

    # ---- drops: candidate bars = section starts (+ strong low jumps not already a boundary)
    cand = set(cuts)
    for i in range(4, nb - 2):
        if B["low"][i:i + 2].mean() - B["low"][max(0, i - 8):i].mean() > 6:
            cand.add(i)
    drops = []
    low_p60 = float(np.percentile(B["low"], 60))
    for i in sorted(cand):
        if i < 4 or i > nb - 4:
            continue
        after = float(np.median(B["low"][i:i + 4]))
        jump8 = after - float(np.mean(B["low"][max(0, i - 8):i]))   # vs the phrase before
        jump2 = after - float(np.mean(B["low"][i - 2:i]))           # vs the last two bars (the build / gap)
        jump = 0.5 * (jump8 + jump2)
        pre = float(energy[i - 2:i].mean())
        e_after = float(energy[i:i + 4].mean())
        # riser: slope of brightness/high/onsets over the 8 bars before
        w = slice(max(0, i - 8), i)
        xs = np.arange(len(bright[w]))
        slope = lambda v: float(np.polyfit(xs, v, 1)[0]) * len(xs) if len(xs) >= 3 else 0.0  # noqa: E731
        riser = max(0.0, slope(bright[w])) + max(0.0, slope(high[w])) + max(0.0, slope(onset[w]))
        # gap: quietest beat in the last bar before the drop vs the bar's mean (dB)
        a, b = np.searchsorted(ft, edges[i - 1]), np.searchsorted(ft, edges[i])
        seg = feats["rms"][a:b]
        k = max(1, len(seg) // 8)
        gap = float(seg.mean() - np.convolve(seg, np.ones(k) / k, mode="valid").min()) if len(seg) > k else 0.0
        score = max(0.0, jump) / 6 * (0.5 + e_after) * (1 + 0.3 * min(riser, 2)) * (1.3 - pre) * (1 + 0.05 * min(gap, 10))
        if jump > 4.5 and jump2 > 3 and e_after > 0.6:
            # major: a real drop (quiet-ish bars before, big sub-bass entry, loud after); minor: a bass re-entry / fill
            major = (pre < 0.65 or jump8 >= 5) and jump2 >= 10 and e_after >= 0.75 and after >= low_p60 - 3
            drops.append({"bar": i, "kind": "major" if major else "minor", "lowJumpDb": round(jump, 1), "riser": round(riser, 2), "gapDb": round(gap, 1), "preEnergy": round(pre, 2),
                          "energyAfter": round(e_after, 2), "strength": round(score, 2)})
    # keep the strongest per 8-bar neighbourhood
    drops.sort(key=lambda d: -d["strength"])
    kept = []
    for d in drops:
        if all(abs(d["bar"] - k["bar"]) >= 8 for k in kept):
            kept.append(d)
    drops = sorted(kept, key=lambda d: d["bar"])
    # energy re-entries with no sub-bass jump (drum & bass keeps its sub going): minor hits
    for i in range(4, nb - 4):
        if any(abs(i - d["bar"]) < 8 for d in drops):
            continue
        if energy[i:i + 2].mean() - energy[i - 2:i].min() > 0.35 and energy[i:i + 4].mean() > 0.75 and i in cand | set(cuts):
            drops.append({"bar": i, "kind": "minor", "lowJumpDb": 0.0, "riser": 0.0, "gapDb": 0.0,
                          "preEnergy": round(float(energy[i - 2:i].mean()), 2), "energyAfter": round(float(energy[i:i + 4].mean()), 2), "strength": 0.5})
    drops.sort(key=lambda d: d["bar"])
    # refine: the downbeat (±1 bar) with the largest sub-bass step across it, measured in 1-beat windows
    for d in drops:
        best, bi = -1e9, d["bar"]
        for j in (d["bar"] - 1, d["bar"], d["bar"] + 1):
            if 1 <= j < nb:
                t = bars[j]
                m = lambda a, b: feats["low"][np.searchsorted(ft, a):max(np.searchsorted(ft, b), np.searchsorted(ft, a) + 1)].mean()  # noqa: E731
                step = m(t, t + beat_len) - m(t - beat_len, t)
                if step > best:
                    best, bi = step, j
        d["bar"] = bi
        d["t"] = round(float(bars[bi]), 3)
        d["stepDb"] = round(float(best), 1)
    drops = [d for d in drops if d["stepDb"] >= 3 or d["lowJumpDb"] == 0.0]  # no real sub-bass step at the downbeat: not a drop
    for d in sorted([d for d in drops if d["kind"] == "major"], key=lambda d: -d["strength"]):  # one major per 12 bars
        if any(e is not d and e["kind"] == "major" and abs(e["bar"] - d["bar"]) < 12 and e["strength"] >= d["strength"] for e in drops):
            d["kind"] = "minor"
    drop_bars = {d["bar"] for d in drops if d["kind"] == "major"}
    if drop_bars:  # make each drop a section boundary
        bounds = sorted(set(bounds) | drop_bars)
        bounds = [b for k, b in enumerate(bounds) if k == 0 or b - bounds[k - 1] >= 2 or b in drop_bars]

    # ---- sections + labels
    sections = []
    loud_hi = float(np.percentile(energy, 60))
    for a, b in zip(bounds[:-1], bounds[1:]):
        if b <= a:
            continue
        s = {"bar0": a, "bar1": b, "start": round(float(edges[a]), 3), "end": round(float(edges[b]), 3),
             "energy": round(float(energy[a:b].mean()), 3), "low": round(float(low[a:b].mean()), 3),
             "bright": round(float(bright[a:b].mean()), 3), "onsets": round(float(onset[a:b].mean()), 3)}
        sections.append(s)
    for k, s in enumerate(sections):
        if s["bar0"] in drop_bars:
            s["label"] = "drop"
        elif s["energy"] >= 0.75 and s["low"] >= 0.6 and k > 0 and sections[k - 1].get("label") == "drop":
            s["label"] = "drop"  # continuation of the drop before it (second half, variation)
        elif s["energy"] >= max(0.7, loud_hi * 0.9) and s["low"] >= 0.5:
            s["label"] = "high"  # energetic, but no drop entrance (songs that open loud, choruses)
        elif s["energy"] < 0.35 and k == 0:
            s["label"] = "intro"
        elif s["energy"] < 0.4 and k == len(sections) - 1:
            s["label"] = "outro"
        elif s["energy"] < 0.4 and s["low"] < 0.45:
            s["label"] = "breakdown"
        else:
            s["label"] = "verse"
    # merge drop continuations into their drop (one drop section = one look)
    merged = []
    for s in sections:
        if merged and s["label"] == "drop" and merged[-1]["label"] == "drop" and s["bar0"] not in drop_bars:
            m = merged[-1]
            n0, n1 = m["bar1"] - m["bar0"], s["bar1"] - s["bar0"]
            for k in ("energy", "low", "bright", "onsets"):
                m[k] = round((m[k] * n0 + s[k] * n1) / (n0 + n1), 3)
            m["bar1"], m["end"] = s["bar1"], s["end"]
        else:
            merged.append(s)
    sections = merged

    # ---- builds: up to 16 bars before each drop, starting where energy/brightness begin to climb
    builds = []
    for d in drops:
        if d["kind"] != "major":
            continue
        i = d["bar"]
        a = max(0, i - 16)
        prev_drop = max([x["bar"] for x in drops if x["bar"] < i], default=-1)
        prev_end = max([s["bar1"] for s in sections if s["label"] == "drop" and s["bar1"] <= i], default=0)
        a = max(a, prev_end, prev_drop + 1)
        rise = gaussian_filter1d(bright + high + onset, 1.0)[a:i]
        if len(rise) >= 4:
            lowest = int(np.argmin(rise[: max(1, len(rise) - 2)]))
            a = a + min(lowest, len(rise) - 4)
            a = a - (a % 2)  # bias to even bars (phrases)
        if i - a >= 2:
            builds.append({"start": round(float(edges[a]), 3), "end": d["t"], "bar0": int(a), "bar1": int(i), "drop": d["t"],
                           "strength": round(min(1.0, 0.4 + 0.3 * d["riser"]), 2)})
    for s in sections:  # label the section(s) that the build mostly covers
        for b in builds:
            ov = min(s["bar1"], b["bar1"]) - max(s["bar0"], b["bar0"])
            if s["label"] in ("verse", "breakdown") and ov >= 0.6 * (s["bar1"] - s["bar0"]):
                s["label"] = "build"
    group_sections(sections, F)
    breakdowns = [{"start": s["start"], "end": s["end"]} for s in sections if s["label"] == "breakdown"]

    # ---- song mood (Palmer et al.: arousal -> saturation/lightness, valence -> hue)
    key = key_estimate(ch.mean(-1))
    onset_rate = len(librosa.onset.onset_detect(y=y, sr=sr, hop_length=HOP)) / max(dur, 1)
    arousal = float(np.clip(0.35 * np.clip((bpm - 70) / 110, 0, 1) + 0.35 * np.clip(onset_rate / 6, 0, 1)
                            + 0.3 * np.clip((np.percentile(B["rms"], 90) + 30) / 25, 0, 1), 0, 1))
    cent_hz = float(np.median(feats["cent"]))
    valence = float(np.clip(0.5 * (key["mode"] == "major") + 0.25 + 0.5 * np.clip((cent_hz - 1500) / 3000, -0.5, 0.5), 0, 1))

    # punch: how far the low band swings inside a bar (dB), median over the louder half. Kicks = big, pads/drones = small
    ib = np.searchsorted(ft, edges)
    swing = np.array([np.percentile(feats["low"][a:max(b, a + 4)], 95) - np.percentile(feats["low"][a:max(b, a + 4)], 25) for a, b in zip(ib[:-1], ib[1:])])
    punch = float(np.median(swing[energy >= np.median(energy)]))
    flux = float(np.median(B["onset"][energy >= np.median(energy)]))

    r3 = lambda a: [round(float(v), 3) for v in a]  # noqa: E731
    return {
        "version": VERSION, "duration": round(dur, 3), "tempo": round(bpm, 2), "barLen": round(bar_len, 4),
        "method": {"beats": method, "sections": "foote+energy", "drops": "lowjump-heuristic"},
        "key": key, "mood": {"arousal": round(arousal, 3), "valence": round(valence, 3), "onsetRate": round(onset_rate, 2), "punch": round(punch, 1), "flux": round(flux, 2)},
        "beats": r3(beats), "downbeats": r3(bars),
        "bars": {"t": r3(bars), "energy": r3(energy), "low": r3(low), "bright": r3(bright), "onset": r3(onset),
                 "lowDb": [round(float(v), 1) for v in B["low"]], "novelty": r3(novelty)},
        "sections": sections, "drops": drops, "builds": builds, "breakdowns": breakdowns,
    }


def done(path):
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("version") == VERSION
    except (OSError, ValueError):
        return False


def fetch(sid, f):
    """Download (or open) and decode one song; runs in a worker thread."""
    if f is None:
        import requests
        r = requests.get(f"{API}/api/stream/{sid}", timeout=120)
        r.raise_for_status()
        return decode(r.content)
    return decode(f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--files", nargs="*", default=[])
    ap.add_argument("--library", action="store_true")
    ap.add_argument("--sample", type=int, default=0)
    ap.add_argument("--ids", default="")
    ap.add_argument("--no-model", action="store_true", help="DSP beats only (librosa)")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--workers", type=int, default=3, help="songs downloaded/decoded ahead")
    ap.add_argument("--max-minutes", type=float, default=20, help="skip anything longer (mixes, albums in one file)")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)

    jobs = [(Path(f).stem, f) for f in a.files]
    if a.library:
        import requests
        songs = requests.get(f"{API}/api/library", timeout=30).json()["songs"]
        if a.ids:
            want = set(a.ids.split(","))
            songs = [s for s in songs if s["id"] in want]
        elif a.sample:
            random.Random(7).shuffle(songs)
            songs = songs[:a.sample]
        jobs += [(s["id"], None) for s in songs]
    todo = [(i, f) for i, f in jobs if a.force or not done(out / f"{i}.json")]
    print(f"{len(todo)} songs to analyse ({len(jobs) - len(todo)} already done)", flush=True)
    t_start, ok, failed, audio_s = time.time(), 0, [], 0.0
    with ThreadPoolExecutor(max(1, a.workers)) as pool:
        # a short queue, so at most `workers` decoded songs sit in memory
        it, queue = iter(todo), collections.deque()

        def refill():
            while len(queue) < max(1, a.workers):
                nxt = next(it, None)
                if nxt is None:
                    return
                queue.append((nxt[0], pool.submit(fetch, *nxt)))

        refill()
        n = 0
        while queue:
            sid, fut = queue.popleft()
            n += 1
            t0 = time.time()
            try:
                y = fut.result()
                refill()
                if len(y) / SR > a.max_minutes * 60:
                    raise ValueError(f"too long ({len(y) / SR / 60:.0f} min)")
                if len(y) / SR < 20:
                    raise ValueError("shorter than 20 s")
                s = analyse(y, SR, use_model=not a.no_model)
                s["id"] = sid
                tmp = out / f"{sid}.json.tmp"
                tmp.write_text(json.dumps(s, separators=(",", ":")), encoding="utf-8")
                os.replace(tmp, out / f"{sid}.json")   # atomic: a half-written script never looks done
                ok += 1
                audio_s += s["duration"]
                print(f"[{n}/{len(todo)}] {sid}: {s['tempo']} bpm, {len(s['sections'])} sections, drops at "
                      f"{[d['t'] for d in s['drops'] if d['kind'] == 'major']} ({time.time() - t0:.1f}s, {s['method']['beats']})", flush=True)
            except Exception as e:  # noqa: BLE001
                refill()
                failed.append({"id": sid, "error": repr(e)[:300]})
                print(f"[{n}/{len(todo)}] {sid}: FAILED {e!r}", flush=True)
            if n % 10 == 0 or n == len(todo):
                rate = n / (time.time() - t_start)
                print(f"  {n}/{len(todo)}  {rate:.2f} songs/s  ~{(len(todo) - n) / rate / 60:.0f} min left", flush=True)
    (out / "_failed.jsonl").write_text("".join(json.dumps(x) + "\n" for x in failed), encoding="utf-8")
    el = time.time() - t_start
    print(f"done: {ok} ok, {len(failed)} failed in {el:.0f}s ({ok / max(el, 1e-6):.2f} songs/s, {audio_s / max(el, 1e-6):.0f}x realtime)", flush=True)


if __name__ == "__main__":
    main()
