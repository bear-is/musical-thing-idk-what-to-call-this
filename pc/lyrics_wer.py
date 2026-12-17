"""Word error rate of machine transcriptions against reference lyrics (LRCLIB plain text).
Normalised: lowercase, no punctuation, no [Chorus]-style tags, apostrophes dropped.
Usage: python lyrics_wer.py refs.json run1.jsonl [run2.jsonl ...]   (refs.json = {id: {"title", "plain"}})
"""
import json
import re
import sys


def words(t):
    t = re.sub(r"\[[^\]]*\]", " ", t.lower())
    t = t.replace("'", "").replace("’", "")
    t = re.sub(r"[^\w\s]", " ", t)
    if len(re.findall(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]", t)) > len(t) / 4:
        return list(t.replace(" ", ""))  # Korean/Japanese/Chinese: spacing is unreliable, score characters (CER)
    return t.split()


def wer(ref, hyp):
    r, h = words(ref), words(hyp)
    prev = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        cur = [i] + [0] * len(h)
        for j in range(1, len(h) + 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] != h[j - 1]))
        prev = cur
    return prev[-1] / max(1, len(r)), len(r), len(h)


def main(refs_path, *runs):
    sys.stdout.reconfigure(encoding="utf-8")
    refs = json.load(open(refs_path, encoding="utf-8"))
    table = {}
    for path in runs:
        for line in open(path, encoding="utf-8"):
            if line.strip():
                r = json.loads(line)
                if r["id"] in refs and "text" in r:
                    table.setdefault(r["config"], {})[r["id"]] = (wer(refs[r["id"]]["plain"], r["text"]), r.get("confidence"))
    cfgs = sorted(table)
    print("song".ljust(42) + "".join(c[:22].rjust(24) for c in cfgs))
    for sid, ref in refs.items():
        row = ref["title"][:40].ljust(42)
        for c in cfgs:
            v = table[c].get(sid)
            row += (f"{v[0][0]:.2f} (c{v[1]:.2f})" if v else "-").rjust(24)
        print(row)
    print("MEAN".ljust(42) + "".join(f"{sum(v[0][0] for v in table[c].values()) / len(table[c]):.3f} n={len(table[c])}".rjust(24) for c in cfgs))


if __name__ == "__main__":
    main(*sys.argv[1:])
