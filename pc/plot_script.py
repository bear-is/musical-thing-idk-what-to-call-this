"""Draw a song script over the song's spectrogram, to check it by eye (the "listening proxy").

    python plot_script.py SCRIPTS_DIR SONG_FILE... --out PNG_DIR
Top: mel spectrogram (0-11 kHz, log). Middle: sub-150 Hz level per bar. Bottom strip: section labels.
Red lines = major drops, orange = minor drops, shaded = builds.
"""
import argparse
import json
from pathlib import Path

import librosa
import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

from song_script import decode, SR, HOP  # noqa: E402

COL = {"intro": "#555", "outro": "#555", "verse": "#3a7", "high": "#c90", "build": "#a4f", "drop": "#e22", "breakdown": "#36c"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("scripts")
    ap.add_argument("songs", nargs="+")
    ap.add_argument("--out", default="plots")
    a = ap.parse_args()
    Path(a.out).mkdir(exist_ok=True)
    for f in a.songs:
        sid = Path(f).stem
        s = json.loads((Path(a.scripts) / f"{sid}.json").read_text(encoding="utf-8"))
        y = decode(f)
        M = librosa.power_to_db(librosa.feature.melspectrogram(y=y, sr=SR, hop_length=HOP, n_mels=96, fmax=11000), ref=np.max)
        dur = len(y) / SR
        fig, ax = plt.subplots(3, 1, figsize=(22, 7), sharex=True, gridspec_kw={"height_ratios": [4, 2, 0.5]})
        ax[0].imshow(M, origin="lower", aspect="auto", extent=[0, dur, 0, 96], cmap="magma", vmin=-70)
        ax[1].plot(s["bars"]["t"], s["bars"]["lowDb"], "c-", lw=1.2, label="sub-150 Hz dB")
        ax[1].plot(s["bars"]["t"], np.array(s["bars"]["energy"]) * 40 + 10, "w-", lw=0.8, label="energy")
        ax[1].set_facecolor("#111")
        for b in s["builds"]:
            for k in (0, 1):
                ax[k].axvspan(b["start"], b["end"], color="#a4f", alpha=0.18)
        for d in s["drops"]:
            for k in (0, 1):
                ax[k].axvline(d["t"], color="red" if d["kind"] == "major" else "orange", lw=2 if d["kind"] == "major" else 1)
        for sec in s["sections"]:
            ax[2].axvspan(sec["start"], sec["end"], color=COL.get(sec["label"], "#999"))
            ax[2].text(sec["start"] + 0.5, 0.3, sec["label"], fontsize=8, color="white")
        ax[2].set_yticks([])
        ax[2].set_xticks(np.arange(0, dur, 10))
        ax[0].set_title(f"{sid}  {s['tempo']} bpm  key {s['key']['tonic']} {s['key']['mode']}  mood {s['mood']}")
        fig.tight_layout()
        fig.savefig(Path(a.out) / f"{sid}.png", dpi=60)
        plt.close(fig)
        print("wrote", sid)


if __name__ == "__main__":
    main()
