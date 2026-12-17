"""Compare two farm output folders of the same jobs: python3 tools/baseline/compare.py <before> <after>
Renders are deterministic, so "same" should mean identical sheets. Prints mean/max pixel difference, brightness, motion, JS errors."""
import json, sys
from pathlib import Path
import numpy as np
from PIL import Image

a, b = map(Path, sys.argv[1:3])
A, B = ({r["name"]: r for r in json.loads((d / "index.json").read_text())} for d in (a, b))
bad = 0
for n in sorted(A | B):
    if n not in A or n not in B or not (A[n].get("ok") and B[n].get("ok")):
        print(f"{n:20} MISSING/FAILED", A.get(n, {}).get("error"), B.get(n, {}).get("error")); bad += 1; continue
    x, y = (np.asarray(Image.open(d / f"{n}_sheet.jpg").convert("RGB"), dtype=np.int16) for d in (a, b))
    d = np.abs(x - y)
    err = B[n]["errors"]
    state = "same" if d.max() == 0 else "~same" if d.mean() < 0.3 else "DIFFERENT"
    bad += bool(err) or state == "DIFFERENT"
    print(f"{n:20} {state:10} mean {d.mean():6.3f} max {d.max():3d}  bright {A[n]['brightness']}→{B[n]['brightness']}  motion {A[n]['motion']}→{B[n]['motion']}  {err or ''}")
print("regressions:", bad)
sys.exit(bool(bad))
