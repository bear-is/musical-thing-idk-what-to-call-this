"""Word timing for synced lyrics: when each word is actually sung. Runs on a GPU machine in .venv-lyrics.

LRCLIB (and our Whisper files) only time whole lines. This forced-aligns every line's known words to the song's vocal
stem: Demucs (htdemucs) pulls out the vocals, torchaudio's MMS_FA (wav2vec2 CTC, 1,100+ languages, romanised input)
finds where each word starts and ends inside that line's window. Words it can't place get times interpolated.

    python align_words.py OUT.jsonl --ids a,b | --ids-file f.txt   [--check-whisper]
OUT.jsonl, one record per song: {"id", "model": "mms_fa", "lines": [{"t", "words": [[word, start, end, score], ...]}]}
--check-whisper also transcribes the stem with Whisper large-v3 word timestamps and reports how far the two methods'
word starts are apart (an independent check; no ground truth needed). Resumable: songs already in OUT are skipped.
"""
import argparse
import json
import re
import sys
import time
import unicodedata
from pathlib import Path

import numpy as np
import requests
import torch
import torchaudio

sys.path.insert(0, str(Path(__file__).parent))
from transcribe import API, SR, WSR, Separator, decode, resample   # same decoding + Demucs as the transcriber

if sys.platform == "win32":  # keep the PC awake while this runs
    import ctypes
    ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)

TAG = re.compile(r"\[(\d+):(\d+(?:\.\d+)?)\]")


def lrc_lines(text):
    """Same rules as web/fx/lyrics.js parseLrc: (start, next_start, words)."""
    out = []
    for raw in (text or "").splitlines():
        tags = TAG.findall(raw)
        if not tags:
            continue
        words = re.sub(r"\s+", " ", re.sub(r"[♪♫]", "", TAG.sub("", raw))).strip()
        out += [(int(m) * 60 + float(s), words) for m, s in tags]
    out.sort(key=lambda x: x[0])
    lines = []
    for i, (t, w) in enumerate(out):
        if w and re.search(r"\w", w):
            nxt = out[i + 1][0] if i + 1 < len(out) else t + 8
            lines.append((t, nxt, w.split(" ")))
    return lines


try:
    from uroman import Uroman
    _UR = Uroman()
except Exception:            # optional: only needed for non-Latin scripts
    _UR = None


def norm(word):
    """MMS_FA's alphabet: a-z and '. Romanise non-Latin text, drop accents and punctuation."""
    w = word
    if _UR and any(ord(ch) > 0x24F for ch in w):
        w = _UR.romanize_string(w)
    w = unicodedata.normalize("NFKD", w).encode("ascii", "ignore").decode().lower().replace("’", "'")
    return re.sub(r"[^a-z']", "", w)


class Aligner:
    def __init__(self, dev, star=True):
        b = torchaudio.pipelines.MMS_FA
        # star = a wildcard token that soaks up sung sounds that aren't in the lyrics (ad-libs, backing vocals, "oh"s)
        self.star = star
        self.model, self.tok, self.align, self.dev = b.get_model(with_star=star).to(dev).eval(), b.get_tokenizer(), b.get_aligner(), dev
        self.sr = b.sample_rate

    def emissions(self, x16):
        """Frame log-probs for the whole song, in 30 s pieces with 2 s of context on each side."""
        out, hop, ctx = [], 30 * self.sr, 2 * self.sr
        with torch.inference_mode():
            for s in range(0, len(x16), hop):
                a, b = max(0, s - ctx), min(len(x16), s + hop + ctx)
                em, _ = self.model(torch.from_numpy(x16[a:b])[None].to(self.dev))
                em = em[0].float().cpu()
                fps = em.shape[0] / ((b - a) / self.sr)
                out.append(em[int((s - a) / self.sr * fps): int((min(len(x16), s + hop) - a) / self.sr * fps)])
        em = torch.cat(out)
        return em, em.shape[0] / (len(x16) / self.sr)

    def line(self, em, fps, t0, t1, words):
        """Align one line's words inside [t0, t1] seconds; returns [(start, end, score) | None per word]."""
        keep = [(i, norm(w)) for i, w in enumerate(words)]
        keep = [(i, w) for i, w in keep if w]
        res = [None] * len(words)
        a, b = int(max(0, t0) * fps), int(min(em.shape[0] / fps, t1) * fps)
        if not keep or b - a < 4:
            return res
        ws = [w for _, w in keep]
        tokens = self.tok((["*"] + ws + ["*"]) if self.star else ws)
        if sum(len(t) for t in tokens) * 1.0 > (b - a):           # window too short for the words
            return res
        try:
            spans = self.align(em[a:b], tokens)
        except Exception:
            return res
        if self.star:
            spans = spans[1:-1]
        for (i, _), sp in zip(keep, spans):
            if sp:
                res[i] = (round(t0 + sp[0].start / fps, 3), round(t0 + sp[-1].end / fps, 3), round(float(np.mean([s.score for s in sp])), 3))
        return res


def fill(times, t0, t1):
    """Interpolate words the aligner couldn't place (numbers spelled as digits, symbols, failed lines)."""
    n, out = len(times), list(times)
    known = [(i, t) for i, t in enumerate(out) if t]
    if not known:
        span = max(0.6, min(t1 - t0, 0.32 * n + 0.3)) * 0.85
        return [(round(t0 + span * i / n, 3), round(t0 + span * (i + 1) / n, 3), 0.0) for i in range(n)]
    for i in range(n):
        if out[i]:
            continue
        prev = next(((j, out[j]) for j in range(i - 1, -1, -1) if out[j]), None)
        nxt = next(((j, out[j]) for j in range(i + 1, n) if out[j]), None)
        s = prev[1][1] if prev else max(t0, nxt[1][0] - 0.3 * (nxt[0] - i))
        e = nxt[1][0] if nxt else s + 0.3 * (i - prev[0])
        k0, k1 = (prev[0] if prev else i - 1), (nxt[0] if nxt else i + 1)
        a = s + (e - s) * (i - k0 - 1 + 0.0) / max(1, k1 - k0 - 1) if prev and nxt else s
        out[i] = (round(a, 3), round(a + 0.25, 3), 0.0)
    return out


class WhisperWords:
    def __init__(self, dev):
        from transformers import pipeline
        self.p = pipeline("automatic-speech-recognition", model="openai/whisper-large-v3", device=dev, torch_dtype=torch.float16)

    def words(self, x16):
        r = self.p({"raw": x16, "sampling_rate": WSR}, return_timestamps="word", chunk_length_s=30, batch_size=1,
                   generate_kwargs={"task": "transcribe"})
        torch.cuda.empty_cache()
        return [(norm(c["text"]), c["timestamp"][0]) for c in r["chunks"] if c["timestamp"][0] is not None and norm(c["text"])]


def compare(mine, whisper):
    """Median |start difference| between our words and the same word in Whisper's output (nearest within 1.5 s)."""
    diffs = []
    for w, s in mine:
        cands = [abs(ws - s) for ww, ws in whisper if ww == w and abs(ws - s) < 1.5]
        if cands:
            diffs.append(min(cands))
    return (round(float(np.median(diffs)), 3), round(float(np.mean(np.array(diffs) < 0.25)), 3), len(diffs), len(mine)) if diffs else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--ids")
    ap.add_argument("--ids-file")
    ap.add_argument("--check-whisper", action="store_true")
    ap.add_argument("--no-star", action="store_true")
    a = ap.parse_args()
    ids = a.ids.split(",") if a.ids else Path(a.ids_file).read_text().split()
    done = set()
    if Path(a.out).exists():
        done = {json.loads(x)["id"] for x in Path(a.out).read_text().splitlines() if x.strip()}
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    sep, al = Separator(dev), Aligner(dev, star=not a.no_star)
    ww = WhisperWords(dev) if a.check_whisper else None
    todo = [i for i in ids if i not in done]
    print(f"{len(todo)} songs to align ({len(done)} done)", flush=True)
    t_start = time.time()
    for n, sid in enumerate(todo, 1):
        try:
            ly = requests.get(f"{API}/api/lyrics/{sid}", timeout=30)
            lines = lrc_lines(ly.json().get("synced") if ly.ok else None)
            if not lines:
                rec = {"id": sid, "model": "mms_fa", "lines": [], "note": "no synced lyrics"}
            else:
                wav = decode(requests.get(f"{API}/api/stream/{sid}", timeout=180).content, SR, "stereo")
                if wav.shape[0] == 1:
                    wav = np.repeat(wav, 2, 0)
                voc16 = resample(sep.vocals(wav).mean(0), SR, WSR)
                em, fps = al.emissions(voc16)
                out, placed, total, scores = [], 0, 0, []
                for t, nxt, words in lines:
                    t0, t1 = t - 0.4, min(nxt + 0.25, t + 14)
                    got = al.line(em, fps, t0, t1, words)
                    placed += sum(1 for g in got if g); total += len(words); scores += [g[2] for g in got if g]
                    out.append({"t": round(t, 2), "words": [[w, *x] for w, x in zip(words, fill(got, t, nxt))]})
                rec = {"id": sid, "model": "mms_fa", "aligned_at": int(time.time()), "lines": out, "placed": round(placed / max(1, total), 3),
                       "score": round(float(np.mean(scores)), 3) if scores else 0.0}
                if ww:
                    rec["whisper_check"] = compare([(norm(w[0]), w[1]) for l in out for w in l["words"] if w[3] > 0], ww.words(voc16))
            with open(a.out, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            rate = n / (time.time() - t_start) * 60
            print(f"  {n}/{len(todo)} {sid} placed={rec.get('placed')} score={rec.get('score')} check={rec.get('whisper_check')}  {rate:.1f}/min", flush=True)
        except Exception as e:
            print(f"  {sid} failed: {e!r}", flush=True)


if __name__ == "__main__":
    main()
