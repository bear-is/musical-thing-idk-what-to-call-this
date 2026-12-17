"""Paths shared by the server and the library scripts. Set them with environment variables:

    MUSIC_ROOT   folder with your music files            (default: ~/Music)
    MUSIC_CACHE  where generated data is written          (default: ./cache next to this file)
    CLAUDE_BIN   Claude Code CLI, only for the optional metadata / playlist helpers (default: "claude" on PATH)
"""
import os
from pathlib import Path

APP = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("MUSIC_ROOT", "~/Music")).expanduser()
CACHE = Path(os.environ.get("MUSIC_CACHE", APP / "cache")).expanduser()
CLAUDE = os.environ.get("CLAUDE_BIN", "claude")
CACHE.mkdir(parents=True, exist_ok=True)
