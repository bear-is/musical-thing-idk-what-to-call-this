"""Ask Haiku to fix song metadata into one house style. Writes proposals only.

    python3 clean_with_haiku.py [limit]          # songs the indexer flagged
    python3 clean_with_haiku.py --all [limit]    # every visible song (consistency pass)

Runs Claude Code headless (`claude -p --model haiku`, set CLAUDE_BIN if it isn't on PATH); it uses whatever
account that CLI is logged in with. Output: MUSIC_CACHE/proposals.json
  { id: {"title": ..., "artist": ..., "album": ..., "confident": bool, "was": {...}} }
Nothing in the library changes until proposals are approved into overrides.json.
"""
import json
import subprocess
import sys
from pathlib import Path

from config import CACHE, CLAUDE
LIB, PROPOSALS, OVERRIDES = CACHE / "library.json", CACHE / "proposals.json", CACHE / "overrides.json"
BATCH = 40

PROMPT = """You clean up a music library so every listing follows ONE house style. Each line below is one song as JSON:
its file path, current title / artist / album, and (maybe) why it was flagged.

HOUSE STYLE
Title = the song's name, then version info in parentheses, in this order: (feat. X) then the version.
- Keep real version info, normalised to parentheses: (X Remix), (VIP), (Extended Mix), (Radio Edit), (Instrumental),
  (Acoustic), (Live), (Slowed + Reverb), (8-bit Version), (Epic Version), (Orchestral Cover), (X Mashup), (Remix).
  "[Remix]" -> "(Remix)", "【Someone Remix】" -> "(Someone Remix)", "VIP Mix" -> "(VIP)".
- Remove junk: (Original Mix), (Official Video/Audio/Lyric Video), (Lyrics), (Audio), (HD), [FREE DOWNLOAD], [X Release],
  "| Label Name", "(ID: 12345)", "(CHECK DESCRIPTION)", "(In-Game)" only if it's the same song, remaster/edition years, emoji and
  decorations (♪ ☆ 🎵 『』「」), leading track numbers, uploader names, hype text ("THE BEST SONG FOR YOUR PLAYLIST").
- Featured artists go in the title as "(feat. X)" (use "feat.", never "ft." or "featuring"), not in the artist field.
- Source game / film / show belongs in the album, not the title: 'Main Theme (from "Some Game")' -> title "Main Theme",
  album "Some Game" (only fill the album if it is empty or clearly wrong). "Some Game OST - Boss Fight" -> "Boss Fight".
- ALL-CAPS titles -> Title Case, unless the caps are clearly the artist's intended styling of a name/word (e.g. "DNA", "NASA").
  Keep intentional all-lowercase titles by artists who style them that way (e.g. "lowercase song").
Artist = the real performing artist(s).
- Several main artists: join with ", " (not "&", "x", "vs", "/"), in the credited order. No "feat." in the artist field.
- Upload channels and re-uploaders are not artists (promo channels, label channels, lyric channels,
  random-looking account names like "User_1234"). Use the real artist.
- For a cover/remix made by the uploader (e.g. an "Epic Orchestral Cover" by a cover channel), the artist is the cover/remix maker
  and the title says "(… Cover)".
- Strip decorations from artist names ("♪ Artist" -> "Artist", "[Electro] Artist" -> "Artist", "Artist Official" -> "Artist",
  "Jane Doe - Composer" -> "Jane Doe").
Album: keep it unless it's empty/junk and the real album, EP, game or film is clear from the title or path.
Never invent facts. If unsure about something, leave that field as it is and set "confident": false.

Reply with only a JSON array, one object per song, in the same order:
[{"id": "...", "title": "...", "artist": "...", "album": "...", "confident": true}]

Songs:
"""


def ask(batch):
    lines = "\n".join(json.dumps({k: s[k] for k in ("id", "path", "title", "artist", "album", "review")}, ensure_ascii=False) for s in batch)
    out = subprocess.run(
        [CLAUDE, "-p", "--model", "haiku", "--disallowedTools", "Bash,Edit,Write,Read,WebFetch,WebSearch,Glob,Grep"],
        input=PROMPT + lines, capture_output=True, text=True, timeout=300, cwd="/tmp",
    )
    text = out.stdout
    start, end = text.find("["), text.rfind("]")
    if start < 0 or end < 0:
        raise ValueError("no JSON in reply: " + text[:200])
    return json.loads(text[start:end + 1])


def main():
    songs = json.loads(LIB.read_text())["songs"]
    overrides = json.loads(OVERRIDES.read_text()) if OVERRIDES.exists() else {}
    proposals = json.loads(PROPOSALS.read_text()) if PROPOSALS.exists() else {}
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if "--all" in sys.argv:   # house-style pass over every visible song (already-approved ones too, for consistency)
        todo = [s for s in songs if s["id"] not in proposals]
    else:
        todo = [s for s in songs if s["review"] and s["id"] not in overrides and s["id"] not in proposals]
    limit = int(args[0]) if args else len(todo)
    todo = todo[:limit]
    print(f"{len(todo)} songs to check, {BATCH} per call", flush=True)
    by_id = {s["id"]: s for s in songs}
    for i in range(0, len(todo), BATCH):
        batch = todo[i:i + BATCH]
        try:
            for r in ask(batch):
                s = by_id.get(r.get("id"))
                if not s:
                    continue
                was = {k: s[k] for k in ("title", "artist", "album")}
                new = {k: (r.get(k) or was[k]) for k in ("title", "artist", "album")}
                if new != was:      # only real changes go to review
                    proposals[s["id"]] = {**new, "confident": bool(r.get("confident")), "changed": True, "was": was}
        except Exception as e:
            print(f"  batch {i // BATCH + 1} failed: {e}", flush=True)
            continue
        PROPOSALS.write_text(json.dumps(proposals, ensure_ascii=False, indent=1))
        print(f"  batch {i // BATCH + 1}: {len(proposals)} proposals so far", flush=True)
    changed = sum(1 for p in proposals.values() if p["changed"])
    unsure = sum(1 for p in proposals.values() if not p["confident"])
    print(f"done: {len(proposals)} checked, {changed} would change, {unsure} not confident", flush=True)


if __name__ == "__main__":
    main()
