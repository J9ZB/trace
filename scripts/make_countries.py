"""Make frontend/src/features/where/countries.json: what tells countries apart (side of the road, sockets, codes ...).

Run it again when the facts change:  .venv\\Scripts\\python scripts\\make_countries.py <empty folder for the downloads>

Sources: Unicode CLDR (names, languages, scripts, currencies), Google's libphonenumber (phone codes), Wikipedia
"Mains electricity by country" and "Left- and right-hand traffic" (sockets, frequency, side of the road). A fact that no
source gives stays null, and the app never rules a country out because of a null.
"""

from __future__ import annotations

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
    "Left-_and_right-hand_traffic.txt": WIKI + urllib.parse.quote("Left-_and_right-hand_traffic"),
}
OUT = Path(__file__).resolve().parent.parent / "frontend/src/features/where/countries.json"
PAST_MONEY = {"BG": ["BGN"]}  # gone since 2026, but still on most pictures of signs and price tags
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
    "cocos islands": "cocos keeling islands",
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
            ask = urllib.request.Request(url, headers={"User-Agent": "Trace desktop app (build script)"})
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

    sockets["KP"]["hz"] = {50, 60}  # the sources do not agree, see frontend/src/features/audio/mains.ts
    out = []
    for code, name in sorted(places.items(), key=lambda p: key(p[1])):
        # main languages: official ones, and every other one that a tenth of the people speak
        spoken = info.get(code, {}).get("languagePopulation", {})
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
        })
    words = {
        "speech": {k: tongues.get(k, k) for k in sorted({s for c in out for s in c["speech"] or ()})},
        "script": {k: {"Hani": "Chinese characters", "Jpan": "Japanese", "Kore": "Korean"}.get(k, scripts.get(k, k))
                   for k in sorted({s for c in out for s in c["script"] or ()})},
        "money": {k: money[k]["displayName"] for k in sorted({s for c in out for s in c["money"] or ()})},
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps({"words": words, "countries": "@"}, ensure_ascii=False, indent=1)
    lines = ",\n".join("  " + json.dumps(c, ensure_ascii=False, separators=(",", ":")) for c in out)
    OUT.write_text(text.replace('"@"', "[\n" + lines + "\n ]") + "\n", encoding="utf-8", newline="\n")
    print(f"{len(out)} countries and territories")
    for f in ("side", "hz", "plugs", "dial", "money", "speech", "script"):
        print(f"  no {f}:", ", ".join(c["name"] for c in out if c[f] is None) or "none")
    print("  names not matched:", ", ".join(sorted(lost)) or "none")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(Path(sys.argv[1]))
