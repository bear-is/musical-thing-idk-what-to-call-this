"""Turn the audio model's Discogs styles into ~40 tags (the tags palettes are assigned to).

Input:  MUSIC_CACHE/tags/full.jsonl  (from tag_audio.py on a GPU machine)
Output: MUSIC_CACHE/song_tags.json
  {"vocab": [{"tag", "group", "songs", "primary"}], "songs": {id: [[tag, score], ...]}, "styles": {id: [[style, p]...]}}
A song gets up to 3 tags: summed style probabilities per tag, keeping tags >= 40% of its best one.
"""
import collections
import json
from pathlib import Path

from config import CACHE
SRC, OUT = CACHE / "tags/full.jsonl", CACHE / "song_tags.json"
CLAP, EMB = CACHE / "tags/clap_full.jsonl", CACHE / "clap_emb.json"
# CLAP labels are only trusted where a spot check showed they work (2026-12-16): these two become tags
# for songs far above the library average; moods are stored as weak hints (they were noisy).
CLAP_TAGS = {"genre:future bass": "future bass", "genre:melodic dubstep": "melodic dubstep"}
CLAP_TAG_Z, MOOD_Z = 1.45, 1.0   # 1.45: matches still right on a spot check (~100+ songs each)

# tag -> (group, [Discogs styles as "Parent---Style" or just "Style" for any parent])
TAGS = {
    "dubstep":            ("Electronic", ["Dubstep"]),
    "drum & bass":        ("Electronic", ["Drum n Bass", "Jungle", "Halftime"]),
    "electro house":      ("Electronic", ["Electro House"]),
    "electro":            ("Electronic", ["Electronic---Electro", "Electroclash", "Hip Hop---Electro", "Miami Bass"]),
    "house":              ("Electronic", ["House", "Deep House", "Tech House", "Garage House", "Hip-House", "Ghetto House", "Italo House", "Acid House", "Tribal House"]),
    "progressive house":  ("Electronic", ["Progressive House"]),
    "dance-pop":          ("Electronic", ["Dance-pop", "Eurodance", "Euro House", "Hands Up", "Europop", "Tropical House", "Italodance"]),
    "trance":             ("Electronic", ["Trance", "Progressive Trance", "Tech Trance", "Hard Trance"]),
    "psytrance":          ("Electronic", ["Goa Trance", "Psy-Trance"]),
    "hardstyle":          ("Electronic", ["Hardstyle", "Jumpstyle", "Hard House", "Schranz", "Donk"]),
    "hardcore":           ("Electronic", ["Electronic---Hardcore", "Happy Hardcore", "Gabber", "Speedcore", "Breakcore", "Makina"]),
    "glitch / idm":       ("Electronic", ["Glitch", "IDM", "Broken Beat"]),
    "breaks & garage":    ("Electronic", ["Breakbeat", "Breaks", "Progressive Breaks", "Big Beat", "Bassline", "UK Garage", "Speed Garage", "Juke", "Ghetto", "Grime", "Bass Music"]),
    "techno":             ("Electronic", ["Techno", "Minimal", "Minimal Techno", "Deep Techno", "Dub Techno", "Hard Techno", "Acid", "Tribal", "New Beat", "EBM"]),
    "chiptune":           ("Electronic", ["Chiptune", "Bleep"]),
    "synthwave":          ("Electronic", ["Synthwave", "Synth-pop", "Electronic---New Wave", "Italo-Disco", "Darkwave", "Vaporwave", "Euro-Disco", "Eurobeat", "Hi NRG", "Freestyle"]),
    "disco / nu-disco":   ("Electronic", ["Disco", "Nu-Disco", "Disco Polo", "Boogie"]),
    "ambient":            ("Electronic", ["Ambient", "Drone", "New Age", "Berlin-School"]),
    "dark / industrial":  ("Electronic", ["Dark Ambient", "Industrial", "Noise", "Power Electronics", "Rhythmic Noise", "Dungeon Synth", "Illbient"]),
    "chill / downtempo":  ("Electronic", ["Downtempo", "Chillwave", "Trip Hop", "Future Jazz", "Lo-Fi", "Acid Jazz", "Jazzdance", "Dub"]),
    "experimental":       ("Electronic", ["Experimental", "Abstract", "Musique Concrète", "Sound Collage", "Leftfield", "Avantgarde"]),
    "trap":               ("Hip Hop", ["Trap", "Cloud Rap"]),
    "hip hop":            ("Hip Hop", ["Hip Hop", "Boom Bap", "Pop Rap", "Conscious", "Jazzy Hip-Hop", "Instrumental", "G-Funk", "Gangsta", "Crunk", "Bounce", "Horrorcore", "Hardcore Hip-Hop", "Thug Rap", "Turntablism", "Cut-up/DJ"]),
    "score / cinematic":  ("Stage & Screen", ["Score", "Theme", "Musical"]),
    "soundtrack":         ("Stage & Screen", ["Soundtrack"]),
    "neo-classical / piano": ("Classical", ["Neo-Classical", "Modern Classical", "Classical---Contemporary", "Modern", "Post-Modern", "Impressionist", "Easy Listening"]),
    "orchestral":         ("Classical", ["Classical---Classical", "Romantic", "Baroque", "Neo-Romantic", "Opera", "Choral", "Renaissance", "Medieval", "Marches", "Military", "Brass Band"]),
    "pop":                ("Pop", ["Indie Pop", "Bubblegum", "Europop", "Light Music", "Schlager", "Chanson", "Novelty", "Parody", "Music Hall"]),
    "j-pop / anime":      ("Pop", ["J-pop", "K-pop", "City Pop", "Kayōkyoku", "Bollywood"]),
    "ballad / vocal":     ("Pop", ["Ballad", "Vocal", "Soft Rock"]),
    "rock":               ("Rock", ["Hard Rock", "Classic Rock", "Alternative Rock", "Pop Rock", "Indie Rock", "AOR", "Arena Rock", "Blues Rock", "Brit Pop", "Garage Rock", "Glam", "Grunge", "Power Pop", "Rock & Roll", "Southern Rock", "Stoner Rock", "Psychedelic Rock", "Rock---New Wave"]),
    "prog / post rock":   ("Rock", ["Prog Rock", "Post Rock", "Symphonic Rock", "Space Rock", "Art Rock", "Math Rock", "Shoegaze", "Dream Pop", "Krautrock", "Ethereal", "Post-Metal"]),
    "metal":              ("Rock", ["Heavy Metal", "Power Metal", "Speed Metal", "Thrash", "Death Metal", "Melodic Death Metal", "Black Metal", "Doom Metal", "Gothic Metal", "Folk Metal", "Metalcore", "Deathcore", "Nu Metal", "Progressive Metal", "Symphonic Metal", "Funk Metal", "Sludge Metal", "Technical Death Metal", "Viking Metal", "Atmospheric Black Metal", "Industrial"]),
    "punk / emo":         ("Rock", ["Punk", "Pop Punk", "Emo", "Post-Hardcore", "Rock---Hardcore", "Melodic Hardcore", "Post-Punk", "Oi", "Crust", "Ska"]),
    "jazz":               ("Jazz", ["Contemporary Jazz", "Fusion", "Smooth Jazz", "Swing", "Big Band", "Bop", "Hard Bop", "Cool Jazz", "Jazz-Funk", "Jazz-Rock", "Latin Jazz", "Bossa Nova", "Modal", "Post Bop", "Soul-Jazz", "Gypsy Jazz", "Ragtime", "Free Jazz", "Space-Age", "Lounge"]),
    "funk / soul / r&b":  ("Funk / Soul", ["Funk", "Soul", "Neo Soul", "Contemporary R&B", "RnB/Swing", "New Jack Swing", "Rhythm & Blues", "P.Funk", "Swingbeat", "Afrobeat"]),
    "gospel / worship":   ("Folk, World, & Country", ["Gospel", "Religious"]),
    "country / folk":     ("Folk, World, & Country", ["Country", "Folk", "Bluegrass", "Celtic", "Folk Rock", "Country Rock", "Acoustic", "Honky Tonk", "Hillbilly", "Nordic", "Neofolk"]),
    "latin / world":      ("Latin", []),            # any Latin style, most world music
    "reggae":             ("Reggae", []),           # any Reggae style
    "future bass":        ("Electronic (CLAP)", []),   # from CLAP, see CLAP_TAGS
    "melodic dubstep":    ("Electronic (CLAP)", []),
}
PARENT_FALLBACK = {"Latin": "latin / world", "Reggae": "reggae", "Jazz": "jazz", "Funk / Soul": "funk / soul / r&b", "Blues": "funk / soul / r&b",
                   "Folk, World, & Country": "latin / world", "Rock": "rock", "Pop": "pop", "Hip Hop": "hip hop", "Classical": "orchestral",
                   "Stage & Screen": "soundtrack", "Electronic": "experimental", "Non-Music": None, "Children's": None, "Brass & Military": "orchestral"}

LOOKUP = {}
for tag, (_, styles) in TAGS.items():
    for st in styles:
        LOOKUP.setdefault(st, tag)


def tag_of(label):
    parent, style = label.split("---", 1)
    return LOOKUP.get(label) or LOOKUP.get(style) or PARENT_FALLBACK.get(parent)


def main():
    songs, styles = {}, {}
    for line in SRC.read_text(encoding="utf-8").splitlines():
        r = json.loads(line)
        score = collections.Counter()
        for label, p in r["styles"]:
            t = tag_of(label)
            if t:
                score[t] += p
        if not score:
            continue
        best = score.most_common(1)[0][1]
        songs[r["id"]] = [[t, round(s, 3)] for t, s in score.most_common(3) if s >= 0.4 * best]
        styles[r["id"]] = r["styles"]
    moods = {}
    if CLAP.exists():
        rows = [json.loads(l) for l in CLAP.read_text(encoding="utf-8").splitlines() if l.strip()]
        labels = list(rows[0]["sims"])
        stats = {}
        for lab in labels:
            v = [r["sims"][lab] for r in rows]
            m = sum(v) / len(v); sd = (sum((x - m) ** 2 for x in v) / len(v)) ** 0.5 or 1
            stats[lab] = (m, sd)
        emb = {}
        for r in rows:
            z = {lab: (r["sims"][lab] - stats[lab][0]) / stats[lab][1] for lab in labels}
            for lab, tag in CLAP_TAGS.items():
                if z[lab] >= CLAP_TAG_Z and r["id"] in songs and tag not in [t for t, _ in songs[r["id"]]]:
                    songs[r["id"]].append([tag, round(min(1.0, z[lab] / 4), 3)])
            ms = sorted(((lab[5:], round(z[lab], 2)) for lab in labels if lab.startswith("mood:") and z[lab] >= MOOD_Z), key=lambda x: -x[1])[:3]
            if ms:
                moods[r["id"]] = ms
            emb[r["id"]] = r["emb"]
        EMB.write_text(json.dumps(emb))
    count, primary = collections.Counter(), collections.Counter()
    for tags in songs.values():
        primary[tags[0][0]] += 1 if tags[0][0] not in CLAP_TAGS.values() else 0
        for t, _ in tags:
            count[t] += 1
    vocab = [{"tag": t, "group": TAGS[t][0], "songs": count[t], "primary": primary[t]} for t in TAGS]
    OUT.write_text(json.dumps({"vocab": vocab, "songs": songs, "styles": styles, "moods": moods}, ensure_ascii=False))
    print(f"{len(songs)} songs tagged")
    for v in sorted(vocab, key=lambda v: -v["primary"]):
        print(f'  {v["tag"]:24} primary {v["primary"]:4}   any {v["songs"]:4}')


if __name__ == "__main__":
    main()
