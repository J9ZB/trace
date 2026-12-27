"""Make frontend/src/features/where/countries.json: what tells countries apart (side of the road, sockets, codes ...).

Run it again when the facts change:  .venv\\Scripts\\python scripts\\make_countries.py <empty folder for the downloads>

Sources: Unicode CLDR (names, languages, scripts, currencies), Google's libphonenumber (phone codes), Wikipedia
"Mains electricity by country", "Left- and right-hand traffic", "Decimal separator", "List of GS1 country codes" and
"List of aircraft registration prefixes", Wikidata (car, ship and emergency numbers) and scripts/road_facts.json (signs,
lines and plates, with its own sources). A fact that no source gives stays null, and the app never rules a country out
because of a null.
"""

from __future__ import annotations

import csv
import json
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import phonenumbers

CLDR = "https://raw.githubusercontent.com/unicode-org/cldr-json/main/cldr-json/"
WIKI = "https://en.wikipedia.org/w/index.php?action=raw&title="
FILES = {
    **{Path(p).name: CLDR + p for p in (
        "cldr-core/supplemental/territoryInfo.json", "cldr-core/supplemental/currencyData.json",
        "cldr-core/supplemental/likelySubtags.json", "cldr-core/supplemental/codeMappings.json",
        "cldr-localenames-full/main/en/territories.json", "cldr-localenames-full/main/en/languages.json",
        "cldr-localenames-full/main/en/scripts.json", "cldr-numbers-full/main/en/currencies.json")},
    "Mains_electricity_by_country.txt": WIKI + "Mains_electricity_by_country",
    **{f"{t}.txt": WIKI + t for t in ("Decimal_separator", "List_of_GS1_country_codes",
                                      "List_of_aircraft_registration_prefixes")},
    "wikidata.csv": "https://query.wikidata.org/sparql?format=csv&query=" + urllib.parse.quote(
        "SELECT ?iso ?car ?ship ?help WHERE { ?c wdt:P297 ?iso. OPTIONAL { ?c wdt:P395 ?car } "
        "OPTIONAL { ?c wdt:P2979 ?ship } "
        'OPTIONAL { ?c wdt:P2852 ?e. ?e rdfs:label ?help. FILTER(lang(?help) = "en") } }'),
    "Left-_and_right-hand_traffic.txt": WIKI + urllib.parse.quote("Left-_and_right-hand_traffic"),
}
ROAD = Path(__file__).with_name("road_facts.json")
OUT = Path(__file__).resolve().parent.parent / "frontend/src/features/where/countries.json"
PAST_MONEY = {"BG": ["BGN"]}  # gone since 2026, but still on most pictures of signs and price tags
# A language that is official only in other countries is mostly learned at school and hardly on signs. Not so for
# English and Russian, and for these, which people there speak at home or see every day.
STILL_WRITTEN = {"en", "ru"}
STILL_WRITTEN_IN = {("AD", "es"), ("BQ", "pap"), ("BV", "no"), ("BZ", "es"), ("CC", "ms"), ("DJ", "so"), ("FJ", "hi"),
                    ("GI", "es"), ("HK", "yue"), ("IR", "az"), ("LB", "fr"), ("SS", "ar"), ("TF", "fr")}
NOT_PLACES = {"EU", "EZ", "UN", "ZZ", "QO", "XA", "XB", "AC", "CP", "CQ", "DG", "EA", "IC", "TA"}
SAME = {  # Wikipedia's name -> CLDR's name
    "aland": "aland islands", "bonaire": "caribbean netherlands", "sint eustatius": "caribbean netherlands",
    "saba": "caribbean netherlands", "brunei darussalam": "brunei", "burma": "myanmar burma",
    "myanmar": "myanmar burma",
    "czech republic": "czechia", "cote divoire": "cote divoire", "ivory coast": "cote divoire",
    "macau": "macao sar china",
    "hong kong": "hong kong sar china", "democratic republic of the congo": "congo kinshasa",
    "dr congo": "congo kinshasa", "republic of the congo": "congo brazzaville", "congo": "congo brazzaville",
    "east timor": "timor leste", "falkland islands": "falkland islands islas malvinas", "the gambia": "gambia",
    "the bahamas": "bahamas", "palestine": "palestinian territories", "state of palestine": "palestinian territories",
    "saint martin": "st martin", "north cyprus": "", "republic of ireland": "ireland", "turkey": "turkiye",
    "swaziland": "eswatini", "cabo verde": "cape verde", "vatican": "vatican city", "holy see": "vatican city",
    "micronesia": "micronesia", "federated states of micronesia": "micronesia",
    "us virgin islands": "u s virgin islands",
    "united states virgin islands": "u s virgin islands", "peoples republic of china": "china",
    "macedonia": "north macedonia",
    "saint helena ascension and tristan da cunha": "st helena", "sao tome and principe": "sao tome principe",
    "congo democratic republic of the": "congo kinshasa", "congo republic of the": "congo brazzaville",
    "st vincent the grenadines": "st vincent grenadines", "bailiwick of guernsey": "guernsey",
    "kingdom of the netherlands": "netherlands",
    "south georgia the south sandwich islands": "south georgia south sandwich islands",
    "pitcairn": "pitcairn islands", "cocos keeling islands": "cocos keeling islands",
    "cocos islands": "cocos keeling islands", "faroes": "faroe islands", "congo republic of": "congo brazzaville",
    "turks caicos": "turks caicos islands", "st helena ascension": "st helena",
}

# Islands and territories that the traffic article only mentions in its text, and two states whose row has another form.
SIDE = {
    "L": "AI CX CC CK GG MS NU NF SH VC TK",
    "R": "AX AW BQ CW FO GF PF GL GP XK MQ YT NC RE SX BL MF PM WF EH SJ SY TW NL",
}


def fetch(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for name, url in FILES.items():
        if not (folder / name).exists():
            ask = urllib.request.Request(url, headers={"User-Agent": "Trace desktop app (build script)",
                                                      "Accept": "text/csv, */*"})
            with urllib.request.urlopen(ask, timeout=60) as r:
                (folder / name).write_bytes(r.read())


def key(name: str) -> str:
    plain = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c)).lower()
    plain = plain.replace("&", " ").replace("'", "").replace("’", "").replace("saint ", "st ")
    return " ".join(w for w in re.sub(r"[^a-z]+", " ", plain).split() if w != "and")


def plain(cell: str) -> str:
    """A wiki cell without references, templates and links."""
    cell = re.sub(r"<ref[^>]*/>|<ref.*?</ref>", "", cell, flags=re.DOTALL).replace("&nbsp;", " ")
    cell = re.sub(r"\{\{(?:sfn|refn|efn|dts|cn|citation needed)[^{}]*\}\}", "", cell, flags=re.IGNORECASE)
    cell = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", cell)
    return re.sub(r"<br ?/?>", " / ", cell).strip()


def rows(text: str) -> list[list[str]]:
    """The cells of each row, with cell attributes such as style and colspan removed."""
    out = []
    for block in re.split(r"\n\|-[^\n]*", text):
        cells: list[str] = []
        for line in re.sub(r"<ref[^>]*/>|<ref.*?</ref>", "", block, flags=re.DOTALL).split("\n"):
            if line.startswith("|") and not line.startswith(("|}", "|+")):
                for cell in line[1:].split("||"):
                    cells.append(re.sub(r'^\s*(?:\w+="[^"]*"\s*)+\|', "", cell))
            elif cells and not line.startswith("!"):
                cells[-1] += "\n" + line
        out.append([plain(c) for c in cells])
    return out


def flagged(cell: str) -> str | None:
    m = re.search(r"\{\{\s*(?:flag|flagcountry|flagu|flagdeco|flag icon)\s*\|\s*([^|}]+)", cell, re.IGNORECASE)
    return m.group(1).strip() if m else None


def bullets(text: str, start: str, end: str) -> list[str]:
    """The names of a bulleted list, without notes. Entries with a remark in brackets are left out: they are mixed."""
    part = text.split(start, 1)[1].split(end, 1)[0] + "\n"
    part = re.sub(r"<ref[^>]*/>|<ref.*?</ref>|\{\{cite.*?\}\}", "", part, flags=re.DOTALL)
    part = re.sub(r"\{\{efn.*?\}\}", "", part, flags=re.DOTALL).replace("</ref>", "").replace("}}", "")
    return [m.strip() for m in re.findall(r"^\* ([^\n]+)", part, re.MULTILINE) if "(" not in m]


def aircraft(text: str) -> list[tuple[str, str]]:
    """Country and prefix of each row of the first table; a country with several prefixes spans rows."""
    out = []
    country = ""
    for block in re.split(r"\n\|-[^\n]*", text.split("\n|}", 1)[0]):
        cells = [re.sub(r"<ref.*", "", c).strip() for line in block.split("\n") if line.startswith("|")
                 for c in line[1:].split("||")]
        cells = [re.sub(r"^\s*(?:\w+ ?= ?\"?\w+\"? *)+\|", "", c).strip() for c in cells]
        names = [re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", c) for c in cells]
        if not names:
            continue
        mark = re.compile(r"[A-Z0-9]{1,2}(?:-[A-Z0-9])?")
        if not mark.fullmatch(names[0]):
            country = re.sub(r"\{\{[^}]*\}\}", "", names[0])
            names = names[1:]
        if names and mark.fullmatch(names[0]):
            out.append((country, names[0]))
    return out


def main(folder: Path) -> None:
    fetch(folder)

    def read(name: str) -> Any:
        return json.loads((folder / name).read_text(encoding="utf-8"))

    names = read("territories.json")["main"]["en"]["localeDisplayNames"]["territories"]
    tongues = read("languages.json")["main"]["en"]["localeDisplayNames"]["languages"]
    scripts = read("scripts.json")["main"]["en"]["localeDisplayNames"]["scripts"]
    money = read("currencies.json")["main"]["en"]["numbers"]["currencies"]
    used = read("currencyData.json")["supplemental"]["currencyData"]["region"]
    likely = read("likelySubtags.json")["supplemental"]["likelySubtags"]
    codes = read("codeMappings.json")["supplemental"]["codeMappings"]
    info = read("territoryInfo.json")["supplemental"]["territoryInfo"]
    places = {c: n for c, n in names.items() if re.fullmatch(r"[A-Z]{2}", c) and c not in NOT_PLACES and c in codes}
    by_name = {key(n): c for c, n in places.items()} | {
        key(names[k]): k[:2] for k in names if k.endswith("-alt-short") and k[:2] in places}

    def find(name: str | None) -> str | None:
        if not name:
            return None
        k = key(name)
        return places.get(name) and name or by_name.get(k) or by_name.get(key(SAME.get(k, "-")))

    lost: set[str] = set()
    sockets: dict[str, dict[str, set[str]]] = {}
    for cells in rows((folder / "Mains_electricity_by_country.txt").read_text(encoding="utf-8")):
        name = flagged(cells[0]) if cells else None
        if name is None or len(cells) < 5:
            continue
        code = find(name)
        if code is None:
            lost.add(f"power: {name}")
            continue
        got = sockets.setdefault(code, {"plugs": set(), "hz": set()})
        got["plugs"] |= set(re.findall(r"\b([A-O])\b", cells[1]))
        got["hz"] |= set(re.findall(r"\b(50|60)\s*Hz", cells[4]))
    side: dict[str, set[str]] = {}
    for cells in rows((folder / "Left-_and_right-hand_traffic.txt").read_text(encoding="utf-8")):
        name = flagged(cells[0]) if cells else None
        if name is None or len(cells) < 2:
            continue
        hand = [m for c in cells[1:3] if (m := re.match(r"\s*(LHT|RHT)\b", c))]
        if not hand:
            continue
        code = find(name)
        if code is None:
            lost.add(f"side: {name}")
            continue
        side.setdefault(code, set()).add(hand[0].group(1)[0])

    for hand_side, listed in SIDE.items():
        for code in listed.split():
            side.setdefault(code, {hand_side})

    more: dict[str, dict[str, set[str]]] = {c: {k: set() for k in ("comma", "bar", "car", "plane", "ship", "help")}
                                            for c in places}

    def note(kind: str, name: str, value: str) -> None:
        code = find(name)
        if code is None:
            lost.add(f"{kind}: {name}")
        else:
            more[code][kind].add(value)

    marks = (folder / "Decimal_separator.txt").read_text(encoding="utf-8")
    for name in bullets(marks, "Countries using decimal comma====", "\n===="):
        note("comma", re.sub(r"^The |, The$", "", name), ",")
    for name in bullets(marks, "Countries using decimal point====", "Notes"):
        note("comma", {"Korea, North": "North Korea", "Korea, South": "South Korea"}.get(
            name, re.sub(r"^The |, The$", "", name)), ".")
    for cells in rows((folder / "List_of_GS1_country_codes.txt").read_text(encoding="utf-8")):
        if len(cells) > 1 and (span := re.match(r"\s*(\d{3})(?:\D(\d{3}))?", cells[0])) and "reserved" not in cells[1]:
            for name in re.findall(r"\{\{flag\|([^|}]+)", cells[1]):
                if name not in ("East Germany", "Soviet Union", "Yugoslavia", "Czechoslovakia"):
                    note("bar", name, f"{span[1]}-{span[2] or span[1]}")
    for name, prefix in aircraft((folder / "List_of_aircraft_registration_prefixes.txt").read_text(encoding="utf-8")):
        note("plane", name, prefix)
    for row in csv.DictReader((folder / "wikidata.csv").read_text(encoding="utf-8").splitlines()):
        if row["iso"] in more:
            for kind in ("car", "ship", "help"):
                if re.fullmatch(r"[A-Z]{1,3}|\d{3,4}", row[kind]):
                    more[row["iso"]][kind].add(row[kind])
    for code, kind, value in (("US", "comma", "."), ("GB", "car", "GB")):  # written in another way, and the old code
        more[code][kind].add(value)
    road = json.loads(ROAD.read_text(encoding="utf-8"))["facts"]

    def on_road(kind: str, code: str) -> list[str] | None:
        said = [v for v, where in road[kind].items() if code in where.split()]
        return said or (["km/h"] if kind == "speed" else None)  # the list of countries with miles is complete

    sockets["KP"]["hz"] = {50, 60}  # the sources do not agree, see frontend/src/features/audio/mains.ts
    out = []
    national = {k.split("_")[0] for c in places for k, v in info.get(c, {}).get("languagePopulation", {}).items()
                if v.get("_officialStatus") in ("official", "de_facto_official")}
    for code, name in sorted(places.items(), key=lambda p: key(p[1])):
        # main languages: official ones, and every other one that a tenth of the people speak
        spoken = info.get(code, {}).get("languagePopulation", {})
        share: dict[str, float] = {}  # how much of what is written there is in this language, roughly
        for k, v in spoken.items():
            rank = v.get("_officialStatus", "")
            least = 0.0 if not rank else 3.0 if "regional" in rank else 30.0
            part = max(float(v["_populationPercent"]), least)
            if part >= 1:
                short = k.split("_")[0]
                if not rank:  # many people know it, but few signs are written in it
                    school = short in national and short not in STILL_WRITTEN and (code, short) not in STILL_WRITTEN_IN
                    part *= 0.05 if school else 0.3
                share[short] = max(share.get(short, 0), round(part, 1), 0.1)
        main_ones = [k for k, v in spoken.items()
                     if "official" in v.get("_officialStatus", "") or float(v["_populationPercent"]) >= 10]
        written = {t for k in main_ones
                   for t in ([k.split("_")[1]] if "_" in k else likely.get(k, "").split("-")[1:2])}
        written = {{"Hans": "Hani", "Hant": "Hani"}.get(w, w) for w in written}
        now = [c for entry in used.get(code, []) for c, v in entry.items()
               if "_to" not in v and v.get("_tender") != "false"]
        now += PAST_MONEY.get(code, [])
        dial = phonenumbers.country_code_for_region(code)
        power = sockets.get(code, {"plugs": set(), "hz": set()})
        out.append({
            "code": code, "id": codes[code]["_numeric"], "name": name,
            "side": next(iter(side[code])) if len(side.get(code, ())) == 1 else None,
            "hz": sorted(int(h) for h in power["hz"]) or None, "plugs": sorted(power["plugs"]) or None,
            "dial": str(dial) if dial else None,
            "web": {"GB": "uk"}.get(code, code.lower()),
            "money": now or None, "speech": sorted({k.split("_")[0] for k in main_ones}) or None,
            "script": sorted(written) or None,
            "people": int(info.get(code, {}).get("_population", 0)), "share": share or None,
            **{k: sorted(more[code][k]) or None for k in ("comma", "bar", "car", "plane", "ship", "help")},
            **{k: on_road(k, code) for k in road},
        })
    words = {
        "speech": {k: tongues.get(k, k) for k in sorted({s for c in out for s in c["share"] or ()})},
        "script": {k: {"Hani": "Chinese characters", "Jpan": "Japanese", "Kore": "Korean"}.get(k, scripts.get(k, k))
                   for k in sorted({s for c in out for s in c["script"] or ()})},
        "letters": {s: {"Hans": "Hani", "Hant": "Hani"}.get(w, w)
                    for s in sorted({s for c in out for s in c["share"] or ()})
                    if (w := (likely.get(s, "").split("-") + ["", ""])[1])},
        "money": {k: money[k]["displayName"] for k in sorted({s for c in out for s in c["money"] or ()})},
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps({"words": words, "countries": "@"}, ensure_ascii=False, indent=1)
    lines = ",\n".join("  " + json.dumps(c, ensure_ascii=False, separators=(",", ":")) for c in out)
    OUT.write_text(text.replace('"@"', "[\n" + lines + "\n ]") + "\n", encoding="utf-8", newline="\n")
    print(f"{len(out)} countries and territories")
    for f in [k for k in out[0] if k not in ("code", "id", "name", "web", "people")]:
        none = [c["name"] for c in out if c[f] is None]
        print(f"  no {f}: {len(none)}", ", ".join(none) if len(none) < 40 else "")
    print("  names not matched:", ", ".join(sorted(lost)) or "none")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(Path(sys.argv[1]))
