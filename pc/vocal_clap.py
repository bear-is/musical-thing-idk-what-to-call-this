"""Zero-shot "does this song have vocals?" from the stored CLAP audio embeddings (no re-listening).
Runs in .venv-clap (transformers 4.x). Reads clap_full.jsonl (from clap_audio.py), writes one JSON line per song:
{"id", "clap_vocal": raw score}, score = mean sim to vocal prompts - mean sim to instrumental prompts.
Usage: python vocal_clap.py clap_full.jsonl OUT.jsonl
"""
import json
import sys

import numpy as np
import torch
from transformers import ClapModel, ClapProcessor

MODEL = "laion/larger_clap_general"
VOCAL = ["A song with a singer singing lyrics.", "A song with vocals.", "Someone rapping over a beat.",
         "A pop song with a female singer.", "A song with a male vocalist singing.", "A choir singing words."]
INSTR = ["An instrumental song with no vocals.", "Instrumental electronic music without singing.",
         "Instrumental music.", "A video game soundtrack with no singing.", "Solo piano music.", "An instrumental dubstep track."]


def main(src, dst):
    proc = ClapProcessor.from_pretrained(MODEL)
    model = ClapModel.from_pretrained(MODEL).eval()
    with torch.no_grad():
        t = proc(text=VOCAL + INSTR, return_tensors="pt", padding=True)
        out = model.get_text_features(**t)
        out = out if torch.is_tensor(out) else out.pooler_output
        temb = torch.nn.functional.normalize(out, dim=-1).numpy()
    ids, embs = [], []
    with open(src, encoding="utf-8") as f:
        for line in f:
            if line.strip():
                r = json.loads(line)
                ids.append(r["id"]); embs.append(r["emb"])
    e = np.asarray(embs, dtype=np.float32)
    e /= np.linalg.norm(e, axis=1, keepdims=True)
    sims = e @ temb.T
    nv = len(VOCAL)
    score = sims[:, :nv].mean(1) - sims[:, nv:].mean(1)
    with open(dst, "w", encoding="utf-8") as f:
        for i, sid in enumerate(ids):
            f.write(json.dumps({"id": sid, "clap_vocal": round(float(score[i]), 4),
                                "sims": [round(float(x), 4) for x in sims[i]]}) + "\n")
    print(len(ids), "songs; score mean %.3f sd %.3f" % (score.mean(), score.std()))


if __name__ == "__main__":
    main(*sys.argv[1:3])
