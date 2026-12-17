"""Combine the lyrics signals into cache/lyrics_status.json and write Whisper lyrics files. Runs on the server.

Inputs (cache/lyrics/):
  lrclib.jsonl      from lyrics_lookup.py (found synced/plain, LRCLIB says instrumental, or missing)
  vocal_clap.jsonl  from pc/vocal_clap.py (zero-shot CLAP: vocal prompts minus instrumental prompts)
  whisper*.jsonl    from pc/transcribe.py (Demucs vocal-stem stats + Whisper text), copied from the PC
Label per song: vocal / instrumental / unsure, plus a 0..1 vocal score.
  1. LRCLIB has words for it -> vocal.
  2. Demucs + Whisper heard it -> vocal if the vocal stem is active and Whisper found real words, instrumental if
     the stem is near silent, otherwise unsure.
  3. Only CLAP -> vocal / instrumental at thresholds calibrated on LRCLIB's labels (about 1% error each side).
Whisper lyrics are written to lyrics/<id>.json only for songs labelled vocal and never over an LRCLIB file.
Usage: python lyrics_status.py
"""
import json
import math
from datetime import datetime, timezone
from pathlib import Path

from config import CACHE
LY = CACHE / "lyrics"
CLAP_VOCAL, CLAP_INSTR = 0.08, -0.07       # calibrated: 1% of LRCLIB-instrumental above / 1% of LRCLIB-lyrics below
STEM_VOCAL, STEM_INSTR = 0.10, 0.04        # share of the song where the Demucs vocal stem is active
# (calibrated on 60+60 LRCLIB-labelled songs: 93% of lyric songs >= 0.10, 37% of "instrumental" ones >= 0.04;
#  LRCLIB's instrumental flag is noisy, vocal chops and choirs count as active, hence the Whisper word check)
MIN_WORDS, MIN_CONF = 25, 0.45             # Whisper must find real words with some confidence
MIN_DISTINCT = 15                          # ... and more than a few distinct ones (vocal chops repeat "hey" / "oh")


def jsonl(p):
    if not p.exists():
        return []
    return [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines() if l.strip()]


def has_word(t):
    return any(c.isalpha() for c in t or "")


def real_words(t):
    """Word tokens with letters in them; vocal chops give few distinct ones ("hey hey hey ... oh fire")."""
    return [x.strip(".,!?'\"()").lower() for x in (t or "").split() if has_word(x)]


def lines(segs, min_words=4, max_gap=2.0, max_len=8.0):
    """Whisper often splits sung lines into 1-2 word pieces; join neighbours into readable lines."""
    out = []
    for g in segs:
        if not has_word(g["text"]):          # "." and "¶¶" pieces Whisper emits over instrumental parts
            continue
        last = out[-1] if out else None
        if last and len(last["text"].split()) < min_words and g["start"] - last["end"] <= max_gap \
                and g["end"] - last["start"] <= max_len:
            last["text"] += " " + g["text"]
            last["end"] = g["end"]
        else:
            out.append({"start": g["start"], "end": g["end"], "text": g["text"]})
    return out


def lrc(segs):
    return "\n".join(f"[{int(x['start'] // 60):02d}:{x['start'] % 60:05.2f}]{x['text']}" for x in segs)


def stem_label(w):
    v = w.get("vocal") or {}
    act = v.get("active_frac", 0)
    ws = real_words(w.get("text"))
    words, distinct = len(ws), len(set(ws))
    conf = w.get("confidence") or 0
    if "text" not in w:  # stem-only record
        return "vocal" if act >= 0.15 else "instrumental" if act < STEM_INSTR else "unsure"
    if act >= STEM_VOCAL and words >= MIN_WORDS and distinct >= MIN_DISTINCT and conf >= MIN_CONF:
        return "vocal"
    if act < STEM_INSTR or ("text" in w and words < 8):
        return "instrumental"
    return "unsure"


def main():
    lib = json.loads((CACHE / "library.json").read_text())["songs"]
    hidden = set(json.loads((CACHE / "hidden.json").read_text())) if (CACHE / "hidden.json").exists() else set()
    lr = {r["id"]: r for r in jsonl(LY / "lrclib.jsonl")}
    clap = {r["id"]: r["clap_vocal"] for r in jsonl(LY / "vocal_clap.jsonl")}
    wh = {}
    for p in sorted(LY.glob("whisper*.jsonl")):
        for r in jsonl(p):
            if r["id"] not in wh or "text" in r:  # a full transcription beats a stem-only record
                wh[r["id"]] = r
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    out, counts = {}, {}
    for s in lib:
        sid = s["id"]
        if sid in hidden:
            continue
        r, c, w = lr.get(sid, {}), clap.get(sid), wh.get(sid)
        res = r.get("result", "unchecked")
        cs = None if c is None else 1 / (1 + math.exp(-(c - 0.005) / 0.03))  # CLAP score squashed to 0..1
        if res in ("synced", "plain"):
            label, why = "vocal", "lrclib"
        elif w:
            label, why = stem_label(w), "stem+whisper"
        elif c is not None and c >= CLAP_VOCAL:
            label, why = "vocal", "clap"
        elif c is not None and c <= CLAP_INSTR:
            label, why = "instrumental", "clap"
        else:
            label, why = "unsure", "clap" if c is not None else "none"
        st = {"label": label, "by": why, "clap": c, "score": None if cs is None else round(cs, 3)}
        if w and w.get("vocal"):
            st["stem_active"] = w["vocal"]["active_frac"]
            st["score"] = round(0.5 * (cs if cs is not None else 0.5) + 0.5 * min(1, w["vocal"]["active_frac"] / 0.3), 3)
        if res == "instrumental":
            st["lrclib_instrumental"] = True
        if res in ("synced", "plain") and w and w.get("vocal") and w["vocal"]["active_frac"] < STEM_INSTR:
            st["check"] = "LRCLIB has words but the vocal stem is nearly silent (wrong match or vocal samples)"
        f = LY / f"{sid}.json"
        if res in ("synced", "plain"):
            st["lyrics"] = "lrclib"
        elif w and label == "vocal" and w.get("lrc"):
            old = json.loads(f.read_text()) if f.exists() else {}
            if old.get("source") != "lrclib":
                ls = lines(w["segments"])
                f.write_text(json.dumps({"source": "whisper", "synced": lrc(ls), "plain": "\n".join(x["text"] for x in ls),
                                         "confidence": w["confidence"], "language": w.get("language"), "model": w.get("config"),
                                         "machine_transcribed": True, "checked_at": now}, ensure_ascii=False, indent=1))
            st["lyrics"] = "whisper"
            st["confidence"] = w["confidence"]
        else:
            st["lyrics"] = "missing" if label != "instrumental" else "none"
        out[sid] = st
        k = f"{label}/{st['lyrics']}"
        counts[k] = counts.get(k, 0) + 1
    tmp = CACHE / "lyrics_status.tmp"
    tmp.write_text(json.dumps({"updated": now, "counts": counts, "songs": out}, indent=0))
    tmp.replace(CACHE / "lyrics_status.json")
    print(json.dumps(dict(sorted(counts.items())), indent=1))


if __name__ == "__main__":
    main()
