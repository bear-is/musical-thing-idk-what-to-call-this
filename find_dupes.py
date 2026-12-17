"""Find duplicate tracks and podcasts in the library (read-only). Writes MUSIC_CACHE/cleanup_proposals.json for review.

Duplicates: same cleaned title + artist and length within 4 s, or near-identical sound (CLAP cosine >= 0.985) and length
within 3 s. Remix / VIP / extended / live / cover / instrumental markers are kept in the title, so versions don't merge.
Keeper: clearly higher bitrate, then has an album / track number / art, then not flagged for review, then shortest path.
Podcasts: an hour-ish of speech (MAEST top style is Non-Music) or longer than 20 min with mostly Non-Music styles.
"""
import json, math, re, unicodedata, collections
from pathlib import Path

from config import CACHE
L = json.loads((CACHE / "library.json").read_text())["songs"]
styles = json.loads((CACHE / "song_tags.json").read_text()).get("styles", {})
emb_path = CACHE / "clap_emb.json"
emb = json.loads(emb_path.read_text()) if emb_path.exists() else {}
byid = {s["id"]: s for s in L}

NOISE = r"(official\s*(music\s*)?(video|audio|lyric video|visualizer)|lyrics?( video)?|audio|hd|hq|4k|visuali[sz]er|" \
        r"monstercat release|ncs release|ncs|out now|free download|full version|official|music video|mv|explicit|clean)"
def clean(t):
    t = unicodedata.normalize("NFKC", t or "").lower()
    t = t.replace("｜", "|").replace("：", ":")
    t = re.sub(r"\[[^\]]*\]", lambda m: m.group(0) if re.search(r"remix|vip|edit|extended|live|cover|instrumental|acoustic|mix|version|flip|bootleg", m.group(0)) else " ", t)
    t = re.sub(r"\(([^)]*)\)", lambda m: m.group(0) if re.search(r"remix|vip|edit|extended|live|cover|instrumental|acoustic|mix|version|flip|bootleg|pt|part", m.group(1)) else " ", t)
    t = re.sub(r"\b(feat|ft)\.?\s.*", " ", t)
    t = re.sub(NOISE, " ", t)
    t = re.sub(r"^\d{1,2}[\s.\-]+", "", t.strip())        # leading track numbers
    return re.sub(r"[^\w]+", " ", t).strip()
def first_artist(a):
    a = unicodedata.normalize("NFKC", a or "").lower()
    return re.sub(r"[^\w]+", " ", re.split(r",|&| x | and |feat|ft\.|/", a)[0]).strip()

def rank(s):
    br = (s.get("_size") or 0) / max(1, s.get("duration") or 1)
    # bitrate in ~48 kbps steps: a clearly better file wins; at similar quality, proper tags (album, track no., art) win
    return (-round(br / 6000), not s.get("album"), not s.get("track"), not s.get("art"), bool(s.get("review")), -br, len(s["path"]))

# ---- podcasts ----
def nonmusic(i):
    st = styles.get(i, [])
    return sum(p for lab, p in st if lab.startswith("Non-Music")), (st[0][0] if st else "")
podcasts = []
for s in L:
    nm, top = nonmusic(s["id"])
    d = s.get("duration") or 0
    if (d > 1200 and (nm > 0.3 or top.startswith("Non-Music"))) or (top.startswith("Non-Music") and nm > 0.5 and d > 300):
        podcasts.append({"id": s["id"], "title": s["title"], "artist": s.get("artist"), "minutes": round(d / 60), "path": s["path"], "why": f"{top} ({nm:.2f})"})
pod_ids = {p["id"] for p in podcasts}

# ---- duplicates ----
parent = {}
def find(x):
    while parent.get(x, x) != x: x = parent[x]
    return x
def union(a, b): parent[find(a)] = find(b)
why = collections.defaultdict(set)
songs = [s for s in L if s["id"] not in pod_ids]
key = collections.defaultdict(list)
for s in songs:
    key[(clean(s["title"]), first_artist(s.get("artist")))].append(s)
for (t, a), g in key.items():
    if not t: continue
    for i in range(len(g)):
        for j in range(i + 1, len(g)):
            if abs((g[i]["duration"] or 0) - (g[j]["duration"] or 0)) <= 4:
                union(g[i]["id"], g[j]["id"]); why[g[i]["id"]].add("same title+artist+length"); why[g[j]["id"]].add("same title+artist+length")
# same sound, different names
ids = [s["id"] for s in songs if s["id"] in emb]
vec = {}
for i in ids:
    v = emb[i]; n = math.sqrt(sum(x * x for x in v)) or 1; vec[i] = [x / n for x in v]
bydur = sorted(ids, key=lambda i: byid[i]["duration"] or 0)
for a in range(len(bydur)):
    ia = bydur[a]; da = byid[ia]["duration"] or 0
    for b in range(a + 1, len(bydur)):
        ib = bydur[b]
        if (byid[ib]["duration"] or 0) - da > 3: break
        if find(ia) == find(ib): continue
        c = sum(x * y for x, y in zip(vec[ia], vec[ib]))
        if c >= 0.985:
            union(ia, ib); why[ia].add(f"same sound ({c:.3f})"); why[ib].add(f"same sound ({c:.3f})")
groups = collections.defaultdict(list)
for s in songs:
    if s["id"] in parent or any(parent.get(x) == s["id"] for x in parent):
        groups[find(s["id"])].append(s)
dupes = []
for g in groups.values():
    if len(g) < 2: continue
    g.sort(key=rank)
    keep, extra = g[0], g[1:]
    dupes.append({"keep": {k: keep.get(k) for k in ("id", "title", "artist", "album", "path", "duration")},
                  "hide": [{k: s.get(k) for k in ("id", "title", "artist", "album", "path", "duration")} | {"why": sorted(why[s["id"]])} for s in extra]})
dupes.sort(key=lambda d: d["keep"]["title"].lower())
out = {"podcasts": podcasts, "duplicates": dupes}
(CACHE / "cleanup_proposals.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
print(f"podcasts: {len(podcasts)}   duplicate groups: {len(dupes)}   extra copies: {sum(len(d['hide']) for d in dupes)}")
