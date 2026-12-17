"""Lyrics by ear: Demucs (htdemucs) pulls out the vocals, then Whisper transcribes them. Runs on a GPU machine
in .venv-lyrics (torch cu128, transformers 4.x, demucs).

Per song:
  1. stream from the player server, decode (PyAV) to 44.1 kHz stereo
  2. Demucs -> vocal stem; measure how much of the song has vocals (also used to confirm vocal detection)
  3. cut the song into <= 28 s chunks around the parts where the vocal stem is active (skips instrumental
     stretches, which is where Whisper makes things up)
  4. Whisper on each chunk with segment timestamps; confidence = mean token probability
Output: one JSON line per song: {"id", "config", "vocal": {...}, "language", "segments": [...], "confidence", "lrc", "text"}
Resumable: songs already in OUT are skipped.
Usage: python transcribe.py OUT.jsonl --ids a,b | --ids-file f.txt  [--model large-v3] [--no-demucs] [--lang auto|detect|en]
       [--stem-only]  (only Demucs vocal stats, no Whisper)
"""
import os
import argparse
import io
import json
import math
import sys
import time

import av
import numpy as np
import requests
import torch

if sys.platform == "win32":  # keep the PC awake while this runs (released when the process exits)
    import ctypes
    ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)

API = os.environ.get("MUSIC_API", "http://localhost:8090")   # the player server
SR = 44100
WSR = 16000
FRAME = 0.25  # seconds per energy frame


def decode(data, rate, layout):
    with av.open(io.BytesIO(data)) as box:
        res = av.AudioResampler(format="fltp", layout=layout, rate=rate)
        chunks = [f.to_ndarray() for frame in box.decode(audio=0) for f in res.resample(frame)]
        chunks += [f.to_ndarray() for f in res.resample(None)]
    return np.concatenate(chunks, axis=1).astype(np.float32)


def resample(x, src, dst):
    """Mono float32 resample via PyAV (no extra deps)."""
    fr = av.AudioFrame.from_ndarray(x[None, :].astype(np.float32), format="fltp", layout="mono")
    fr.sample_rate = src
    res = av.AudioResampler(format="fltp", layout="mono", rate=dst)
    out = [f.to_ndarray()[0] for f in res.resample(fr)] + [f.to_ndarray()[0] for f in res.resample(None)]
    return np.concatenate(out).astype(np.float32)


class Separator:
    def __init__(self, dev):
        from demucs.pretrained import get_model
        self.model = get_model("htdemucs").to(dev).eval()
        self.dev = dev
        self.vi = self.model.sources.index("vocals")

    def vocals(self, wav):
        from demucs.apply import apply_model
        t = torch.from_numpy(wav)
        ref = t.mean(0)
        m, s = ref.mean(), ref.std() + 1e-8
        with torch.no_grad():
            out = apply_model(self.model, ((t - m) / s)[None], device=self.dev, split=True, overlap=0.25, progress=False)[0]
        return (out[self.vi] * s + m).cpu().numpy()


def rms_frames(x, sr):
    n = int(sr * FRAME)
    k = len(x) // n
    return np.sqrt((x[:k * n].reshape(k, n) ** 2).mean(1) + 1e-12)


def vocal_stats(mix_mono, voc_mono, sr):
    m, v = rms_frames(mix_mono, sr), rms_frames(voc_mono, sr)
    loud = m > m.max() * 0.03  # ignore silence
    db = 20 * np.log10(v / (m + 1e-9) + 1e-9)
    active = (db > -12) & loud & (v > 0.01)
    return active, {"active_frac": round(float(active.sum() / max(1, loud.sum())), 3),
                    "energy_ratio": round(float((v ** 2).sum() / ((m ** 2).sum() + 1e-9)), 4),
                    "median_db": round(float(np.median(db[loud])) if loud.any() else -99, 2)}


def chunks_from_activity(active, total_s, max_len=28.0, pad=0.6, gap=1.5):
    """Merge active frames into regions, then pack regions into chunks <= max_len seconds."""
    regs, start = [], None
    for i, a in enumerate(list(active) + [False]):
        t = i * FRAME
        if a and start is None:
            start = t
        if not a and start is not None:
            regs.append([max(0, start - pad), min(total_s, t + pad)])
            start = None
    merged = []
    for r in regs:
        if merged and r[0] - merged[-1][1] < gap:
            merged[-1][1] = r[1]
        else:
            merged.append(r)
    out = []
    for s, e in merged:
        if e - s < 0.8:
            continue
        while e - s > max_len:
            out.append((s, s + max_len))
            s += max_len - 1.0
        if out and e - out[-1][0] <= max_len and s - out[-1][1] < 4:
            out[-1] = (out[-1][0], e)
        else:
            out.append((s, e))
    return out


class Whisper:
    def __init__(self, name, dev):
        from transformers import WhisperForConditionalGeneration, WhisperProcessor
        mid = f"openai/whisper-{name}"
        self.proc = WhisperProcessor.from_pretrained(mid)
        self.model = WhisperForConditionalGeneration.from_pretrained(mid, torch_dtype=torch.float16).to(dev).eval()
        self.dev = dev
        self.tok = self.proc.tokenizer
        self.ts_begin = self.tok.convert_tokens_to_ids("<|0.00|>")

    def detect_language(self, audio):
        feats = self.proc(audio, sampling_rate=WSR, return_tensors="pt").input_features.to(self.dev, torch.float16)
        with torch.no_grad():
            lang_ids = self.model.detect_language(feats)
        return self.tok.decode(lang_ids[0]).strip("<|>")

    def robust(self, audio, language=None):
        """Greedy first; if the result loops (same words over and over), retry with beam search, then sampling."""
        best = None
        for opts in ({}, {"num_beams": 5}, {"do_sample": True, "temperature": 0.5}):
            segs = self.run(audio, language, **opts)
            score = loopiness(" ".join(x["text"] for x in segs))
            if best is None or score < best[0]:
                best = (score, segs)
            if score <= 2.0:
                break
        return best[1]

    def run(self, audio, language=None, **opts):
        feats = self.proc(audio, sampling_rate=WSR, return_tensors="pt").input_features.to(self.dev, torch.float16)
        kw = dict(task="transcribe", return_timestamps=True, max_new_tokens=220, num_beams=1, do_sample=False,
                  attention_mask=torch.ones(feats.shape[:1] + feats.shape[2:], dtype=torch.long, device=self.dev))
        kw.update(opts)
        if language:
            kw["language"] = language
        with torch.no_grad():
            seq = self.model.generate(feats, **kw)
            if not torch.is_tensor(seq):
                seq = seq["sequences"]
            sot = self.tok.convert_tokens_to_ids("<|startoftranscript|>")
            if seq[0, 0] != sot:  # some versions strip the prompt; put it back for scoring
                prompt = [sot] + ([self.tok.convert_tokens_to_ids(f"<|{language}|>")] if language else []) + \
                         [self.tok.convert_tokens_to_ids("<|transcribe|>")]
                seq = torch.cat([torch.tensor([prompt], device=seq.device), seq], 1)
            # confidence: log-probability of each chosen token, from one teacher-forced pass
            logits = self.model(input_features=feats, decoder_input_ids=seq[:, :-1]).logits.float()
            lp = torch.log_softmax(logits, -1).gather(-1, seq[:, 1:, None])[0, :, 0].cpu().numpy()
        gen, sc = seq[0, 1:].cpu().numpy(), lp
        # split into (start, end, tokens, logprobs) using timestamp tokens
        segs, cur, cur_lp, t0 = [], [], [], None
        for tok, lp in zip(gen, sc):
            if tok >= self.ts_begin:
                ts = (tok - self.ts_begin) * 0.02
                if t0 is not None and cur:
                    segs.append((t0, ts, cur, cur_lp))
                    cur, cur_lp, t0 = [], [], None
                else:
                    t0 = ts
                continue
            if tok >= self.tok.eos_token_id:  # special tokens
                continue
            cur.append(int(tok)); cur_lp.append(float(lp))
        if cur:
            segs.append((t0 or 0.0, len(audio) / WSR, cur, cur_lp))
        out = []
        for s, e, toks, lps in segs:
            text = self.tok.decode(toks, skip_special_tokens=True).strip()
            if text:
                out.append({"start": float(s), "end": float(e), "text": text, "lp": float(np.mean(lps)), "n": len(lps)})
        return out


def compression_ratio(text):
    import zlib
    b = text.encode()
    return len(b) / max(1, len(zlib.compress(b)))


def loopiness(text):
    """> 2 means the text is mostly one phrase repeated (Whisper stuck in a loop). Short texts count as fine."""
    return compression_ratio(text) if len(text) > 60 else 1.0


def collapse_loops(segs, keep=4):
    """Drop a segment once the same text has already appeared `keep` times in a row; cut runs of one word > 8."""
    out, run = [], 0
    for s in segs:
        run = run + 1 if out and s["text"].lower().strip(" .!,") == out[-1]["text"].lower().strip(" .!,") else 0
        if run < keep:
            words, cut = s["text"].split(), []
            for w in words:
                if len(cut) >= 8 and all(x.lower().strip(".,!") == w.lower().strip(".,!") for x in cut[-8:]):
                    continue
                cut.append(w)
            out.append({**s, "text": " ".join(cut)})
    return out


def to_lrc(segs):
    lines = []
    for s in segs:
        m, sec = divmod(s["start"], 60)
        lines.append(f"[{int(m):02d}:{sec:05.2f}]{s['text']}")
    return "\n".join(lines)


def process(song, a, sep, wh, dev):
    data = requests.get(f"{API}/api/stream/{song['id']}", timeout=180).content
    wav = decode(data, SR, "stereo")
    if wav.shape[0] == 1:
        wav = np.repeat(wav, 2, 0)
    mix = wav.mean(0)
    voc = sep.vocals(wav).mean(0) if sep else None
    active, stats = vocal_stats(mix, voc if voc is not None else mix, SR)
    rec = {"id": song["id"], "config": a.config, "vocal": stats if sep else None}
    if a.stem_only:
        return rec
    src = voc if (voc is not None and not a.no_demucs) else mix
    total = len(mix) / SR
    chunks = chunks_from_activity(active, total) if sep else [(s, min(total, s + 28)) for s in np.arange(0, total, 28)]
    src16 = resample(src, SR, WSR)
    lang = None
    if a.lang == "detect" and chunks:
        longest = max(chunks, key=lambda c: c[1] - c[0])
        lang = wh.detect_language(src16[int(longest[0] * WSR):int(longest[1] * WSR)])
    elif a.lang not in ("auto", "detect"):
        lang = a.lang
    segs = []
    for s, e in chunks:
        piece = src16[int(s * WSR):int(e * WSR)]
        if len(piece) < WSR // 2:
            continue
        for seg in wh.robust(piece, lang):
            seg["start"] = round(s + seg["start"], 2)
            seg["end"] = round(min(e, s + seg["end"]), 2)
            if compression_ratio(seg["text"]) > 2.4:  # looping hallucination
                continue
            segs.append(seg)
    segs = collapse_loops(segs)
    text = " ".join(x["text"] for x in segs)
    n = sum(x["n"] for x in segs)
    conf = math.exp(sum(x["lp"] * x["n"] for x in segs) / n) if n else 0.0
    rec.update({"language": lang, "chunks": len(chunks), "segments": segs, "confidence": round(conf, 3),
                "lrc": to_lrc(segs), "text": text})
    return rec


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--ids", default="")
    ap.add_argument("--ids-file", default="")
    ap.add_argument("--model", default="large-v3")
    ap.add_argument("--no-demucs", action="store_true")
    ap.add_argument("--lang", default="detect")
    ap.add_argument("--stem-only", action="store_true")
    ap.add_argument("--config", default="")
    a = ap.parse_args()
    a.config = a.config or f"{a.model}{'-mix' if a.no_demucs else '-demucs'}-{a.lang}"
    ids = [x for x in a.ids.split(",") if x]
    if a.ids_file:
        ids += [l.strip() for l in open(a.ids_file, encoding="utf-8") if l.strip()]
    lib = {s["id"]: s for s in requests.get(f"{API}/api/library", timeout=30).json()["songs"]}
    songs = [lib[i] for i in ids if i in lib]
    done = set()
    try:
        with open(a.out, encoding="utf-8") as f:
            done = {r["id"] for r in map(json.loads, filter(str.strip, f)) if r.get("config") == a.config}
    except FileNotFoundError:
        pass
    todo = [s for s in songs if s["id"] not in done]
    print(f"{len(todo)} songs ({len(done)} done) config={a.config}", flush=True)
    dev = "cuda"
    sep = Separator(dev)
    wh = None if a.stem_only else Whisper(a.model, dev)
    t0 = time.time()
    with open(a.out, "a", encoding="utf-8") as out:
        for i, s in enumerate(todo, 1):
            try:
                rec = process(s, a, sep, wh, dev)
                out.write(json.dumps(rec, ensure_ascii=False) + "\n")
                out.flush()
            except Exception as ex:
                print(f"  failed {s['id']} {s['title']}: {ex!r}", flush=True)
            if i % 10 == 0 or i == len(todo):
                r = i / (time.time() - t0)
                print(f"  {i}/{len(todo)}  {r * 60:.1f} songs/min  ~{(len(todo) - i) / r / 60:.0f} min left", flush=True)


if __name__ == "__main__":
    sys.exit(main())
