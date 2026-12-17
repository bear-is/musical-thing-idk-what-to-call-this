"""Publish word timing from the GPU machine (pc/align_words.py -> words.jsonl) for the player. Runs on the server.

    copy words*.jsonl from the GPU machine into MUSIC_CACHE/lyrics/, then: python3 lyrics_words_publish.py
words.jsonl = the library run; words_redo.jsonl = songs from cache/align_queue.txt (lyrics edited by hand), run with
    python align_words.py words_redo.jsonl --ids-file align_queue.txt
Files are read oldest first, so a re-alignment replaces the earlier one.
Writes cache/lyrics_words/<id>.json = {"model", "lines": [{"t", "words": [[word, start, end, score]]}]}, which
GET /api/lyrics/{id} adds as "words". Songs edited by hand since are skipped (they're in cache/align_queue.txt
and get re-aligned from the edited text). Re-running is safe: newer records replace older ones.
"""
import json
from pathlib import Path

from config import CACHE
OUT, USER = CACHE / "lyrics_words", CACHE / "lyrics_user"
SRCS = sorted((CACHE / "lyrics").glob("words*.jsonl"), key=lambda p: p.stat().st_mtime)
OUT.mkdir(exist_ok=True)
n = skipped = 0
for line in (x for src in SRCS for x in src.read_text(encoding="utf-8").splitlines()):
    if not line.strip():
        continue
    r = json.loads(line)
    if not r.get("lines"):
        continue
    own = USER / f"{r['id']}.json"
    if own.is_file() and json.loads(own.read_text()).get("edited_at", 0) > r.get("aligned_at", 0):
        skipped += 1
        continue
    (OUT / f"{r['id']}.json").write_text(json.dumps({"model": r.get("model"), "placed": r.get("placed"), "lines": r["lines"]}, ensure_ascii=False))
    n += 1
print(f"{n} songs with word timing published, {skipped} skipped (edited by hand since)")
