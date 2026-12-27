"""Clues to a country from what the project already holds (SPEC §21): phone numbers, web addresses, prices, writing and
the mains hum.

A clue says which countries it fits. Nothing here is a place by itself: a sign can name a foreign shop, and a text can
quote a price from anywhere, so every clue comes with the words it was read from and the item they are in.
"""

from __future__ import annotations

import json
import re
import unicodedata
from typing import Any

import phonenumbers
from sqlmodel import col, select

from app.core.case import CaseContext
from app.models import AudioResult, Capture, Evidence, OcrResult, Post
from app.services.search import documents
from app.services.tongues import guess
from app.services.tongues import letters as letter_count


class ClueError(ValueError):
    pass


# ---------------------------------------------------------------- phone numbers

REGIONS = frozenset(phonenumbers.SUPPORTED_REGIONS)


def _regions_of(number: phonenumbers.PhoneNumber) -> list[str]:
    one = phonenumbers.region_code_for_number(number)
    if one and one != "001":
        return [one]
    return [r for r in phonenumbers.region_codes_for_country_code(number.country_code or 0) if r != "001"]


def _plain(text: str) -> str:
    return "".join(str(unicodedata.digit(c)) if not c.isascii() and unicodedata.category(c) == "Nd" else c
                   for c in text)


def phone(text: str) -> dict[str, Any]:
    """A code like +974 or 00974, or a whole number."""
    t = _plain(text).strip()
    digits = re.sub(r"\D", "", t)
    if not digits:
        raise ClueError("Type a phone code like +974, or a whole number that starts with it")
    if digits.startswith("00"):
        digits = digits[2:]
    if digits.startswith("0"):
        raise ClueError("A number that starts with one 0 has no country code in it")
    try:
        number = phonenumbers.parse(f"+{digits}", None)
        if phonenumbers.is_valid_number(number):
            return {"label": f"+{number.country_code}", "codes": _regions_of(number)}
    except phonenumbers.NumberParseException:
        pass
    # only the code, or a number that is not complete
    if digits[0] == "1" and len(digits) >= 4:
        area = [r for r in phonenumbers.region_codes_for_country_code(1)
                if (m := phonenumbers.PhoneMetadata.metadata_for_region(r)) and m.leading_digits
                and re.match(m.leading_digits, digits[1:4])]
        if area:
            return {"label": f"+1 {digits[1:4]}", "codes": area}
    for n in (1, 2, 3):
        codes = [r for r in phonenumbers.region_codes_for_country_code(int(digits[:n])) if r != "001"]
        if codes:
            return {"label": f"+{digits[:n]}", "codes": codes}
    raise ClueError(f"No country has the phone code +{digits[:3]}")


def _phones(text: str) -> list[tuple[str, str, list[str]]]:
    t = re.sub(r"(?<![\d+])00(?=[1-9]\d)", "+", _plain(text))
    out = []
    for m in phonenumbers.PhoneNumberMatcher(t, None):
        codes = _regions_of(m.number)
        if codes:
            out.append((f"+{m.number.country_code}", m.raw_string, codes))
    return out


# ---------------------------------------------------------------- web endings

# Endings that people all over the world buy for their sound or price, so they say nothing about a country.
SOLD_TO_ALL = frozenset("""
ai am as at bz cc cd cf cx dj fm fo ga gg gl gq gs io is la li ly me ml ms mu nu pn pw sc sh sr st su tc tk to
tv vc vg ws
""".split())  # noqa: SIM905
# Addresses that shorten links. Their ending is chosen for its looks.
SHORT = frozenset("""
amzn.eu bbc.in bloom.bg chng.it clck.ru cnn.it cutt.us flic.kr ift.tt lin.ee lnkd.in mas.to msft.it n.pr nyti.ms ouo.io
pin.it po.st politi.co rb.gy redd.it reut.rs s.id spoti.fi swll.to telegra.ph theatln.tc tnw.to urlz.fr we.tl yhoo.it
youtu.be zurl.co
""".split())  # noqa: SIM905
TLD = {"uk": "GB", **{r.lower(): r for r in REGIONS if r != "GB" and r.lower() not in SOLD_TO_ALL}}
_HOST = r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
_WEB = re.compile(rf"(?:https?://|www\.|(?<=[\w.+-])@)(?:{_HOST})([a-z]{{2}})(?![\w.-]*\w)", re.I)
_BARE = re.compile(r"(?<![\w@./-])(?:[a-z0-9-]+\.)*[a-z0-9-]{2,}\.(?:com|co|org|net|gov|edu|ac)\."
                   r"([a-z]{2})(?![\w-])", re.I)
_WEB_PATH = re.compile(rf"(?:https?://|www\.)(?:{_HOST})([a-z]{{2}})(?=[/:?#])", re.I)


def _webs(text: str) -> list[tuple[str, str, list[str]]]:
    out = {}
    for pattern in (_WEB, _WEB_PATH, _BARE):
        for m in pattern.finditer(text):
            code, host = TLD.get(m[1].lower()), re.split(r"//|@", m[0].lower())[-1].removeprefix("www.")
            # ".co" alone is sold to all, ".com.co" is Colombia
            if code and host not in SHORT and (code != "CO" or pattern is _BARE):
                out[m.start()] = (f".{m[1].lower()}", m[0].lstrip("@"), [code])
    return list(out.values())


# ---------------------------------------------------------------- money

MONEY = {
    "€": ["EUR"], "£": ["GBP"], "₺": ["TRY"], "₹": ["INR"], "₪": ["ILS"], "₩": ["KRW"], "₦": ["NGN"], "₴": ["UAH"],
    "₽": ["RUB"], "₱": ["PHP"], "₫": ["VND"], "฿": ["THB"], "₸": ["KZT"], "₾": ["GEL"], "₼": ["AZN"], "₲": ["PYG"],
    "₡": ["CRC"], "₮": ["MNT"], "₭": ["LAK"], "៛": ["KHR"], "₵": ["GHS"], "৳": ["BDT"], "¥": ["JPY", "CNY"],
    "R$": ["BRL"], "zł": ["PLN"], "Kč": ["CZK"], "лв": ["BGN"], "ден": ["MKD"], "грн": ["UAH"],
    "руб": ["RUB"], "ر.ق": ["QAR"], "ر.س": ["SAR"], "د.إ": ["AED"], "د.ك": ["KWD"], "د.ب": ["BHD"], "ر.ع": ["OMR"],
    "د.أ": ["JOD"], "ج.م": ["EGP"], "د.ت": ["TND"], "د.ج": ["DZD"], "د.م": ["MAD"], "ل.ل": ["LBP"], "د.ع": ["IQD"],
    "تومان": ["IRR"], "Dhs": ["AED"], "Rp": ["IDR"], "KSh": ["KES"], "TSh": ["TZS"], "USh": ["UGX"],
}
# These mean many things ("SR 71", "QR 12", petrol "RON 95", "AMD 7", "COP28"), so they count only next to an amount
# like 25.00.
WEAK = {"QR": ["QAR"], "SR": ["SAR"], "KD": ["KWD"], "BD": ["BHD"], "RM": ["MYR"], "S/": ["PEN"], "Ft": ["HUF"],
        **{c: [c] for c in ("AMD", "BND", "BOB", "CAD", "CDF", "COP", "GMD", "NAD", "RON", "SAR")}}
# Three-letter codes. Those that are also English words (ALL, TOP, TRY, CUP, GEL, PEN, MAD, MOP) are left out.
CODES = tuple("""
AED AFN AOA ARS AUD AZN BDT BGN BHD BIF BRL BWP BYN BZD CHF CLP CNY CRC CZK DKK DOP
EGP ERN ETB EUR FJD GBP GHS GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KMF
KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MDL MGA MKD MMK MNT MUR MVR MWK MXN MYR MZN NGN NIO NOK NZD OMR
PAB PGK PHP PKR PLN PYG QAR RSD RUB RWF SBD SCR SDG SEK SGD SYP SZL THB TJS TMT TND TTD TZS UAH UGX
UYU UZS VND VUV YER ZAR ZMW
""".split())  # noqa: SIM905
MONEY |= {c: [c] for c in CODES}
_AMOUNT = r"\d{1,3}(?:[ .,']\d{3}){0,5}(?:[.,]\d{1,3})?|\d+(?:[.,]\d{1,3})?"
_EXACT = r"\d{1,3}(?:[ .,']\d{3}){0,5}[.,]\d{2,3}"


def _price_pattern(signs: dict[str, list[str]], amount: str) -> re.Pattern[str]:
    sign = "|".join(re.escape(s) for s in sorted(signs, key=len, reverse=True))
    return re.compile(rf"(?<!\w)(?P<a>{sign})\.?\s?(?:{amount})(?![\w%])"
                      rf"|(?<![\w.,/:-])(?:{amount})\s?(?P<b>{sign})(?!\w)")


_PRICES = [(MONEY, _price_pattern(MONEY, _AMOUNT)), (WEAK, _price_pattern(WEAK, _EXACT))]


def _prices(text: str) -> list[tuple[str, str, list[str]]]:
    plain = _plain(text)
    return [(m["a"] or m["b"], m[0].strip(), signs[m["a"] or m["b"]])
            for signs, pattern in _PRICES for m in pattern.finditer(plain)]


# ---------------------------------------------------------------- writing

SCRIPTS = {"ARABIC": "Arab", "ARMENIAN": "Armn", "BENGALI": "Beng", "CYRILLIC": "Cyrl", "DEVANAGARI": "Deva",
           "ETHIOPIC": "Ethi", "GEORGIAN": "Geor", "GREEK": "Grek", "GUJARATI": "Gujr", "GURMUKHI": "Guru",
           "HEBREW": "Hebr", "HIRAGANA": "Jpan", "KATAKANA": "Jpan", "KANNADA": "Knda", "KHMER": "Khmr",
           "HANGUL": "Kore", "LAO": "Laoo", "MALAYALAM": "Mlym", "MYANMAR": "Mymr", "ORIYA": "Orya", "SINHALA": "Sinh",
           "TAMIL": "Taml", "TELUGU": "Telu", "TIFINAGH": "Tfng", "THAANA": "Thaa", "THAI": "Thai", "TIBETAN": "Tibt",
           "CJK": "Hani"}
ENOUGH_LETTERS = 6
# Letters, or pairs of them, that few written languages use. Two different words must have one.
LETTERS: dict[str, tuple[str | tuple[str, ...], list[str]]] = {
    "Turkish letters": ("ğıİ", ["tr", "az"]), "Polish letters": ("łŁ", ["pl"]), "Hungarian letters": ("őűŐŰ", ["hu"]),
    "Romanian letters": ("șțȘȚ", ["ro"]), "Czech letters": ("řůŘŮ", ["cs"]), "Slovak letters": ("ĺŕĽľ", ["sk"]),
    "Icelandic letters": ("þðÞÐ", ["is", "fo"]), "Vietnamese letters": ("ơưƠƯạảấầẩậắằặẹẻẽếềểệ", ["vi"]),
    "Ukrainian letters": ("їєґЇЄҐ", ["uk"]), "Belarusian letters": ("ўЎ", ["be", "uz"]),
    "Macedonian letters": ("ѓќЃЌ", ["mk"]), "Kazakh letters": ("ұҰ", ["kk"]), "German letters": ("ß", ["de"]),
    "Portuguese letters": (("çã", "çõ", "ões", "ÇÃ", "ÇÕ", "ÕES"), ["pt"]), "Spanish letters": ("ñÑ¿¡", ["es"]),
    "Latvian letters": ("ģķļņĢĶĻŅ", ["lv"]), "Lithuanian letters": ("ėįųĖĮŲ", ["lt"]), "Urdu letters": ("ٹڈڑے", ["ur"]),
}


def _writing(text: str) -> list[tuple[str, str, list[str], str]]:
    count: dict[str, list[str]] = {}
    for c in text:
        if c.isalpha() and ord(c) > 0x24F:
            name = SCRIPTS.get(unicodedata.name(c, "").split(" ")[0])
            if name:
                count.setdefault(name, []).append(c)
    out = []
    for name, letters in count.items():
        if name == "Hani" and "Jpan" in count or len(letters) < ENOUGH_LETTERS:
            continue
        both = ["Hani", "Jpan"] if name == "Hani" else [name]
        out.append((name, "".join(letters[:16]), both, "script"))
    words = re.findall(r"[^\W\d_]+", text)
    for label, (letters_of, langs) in LETTERS.items():
        hits = {w for w in words if any(c in w for c in letters_of)}
        if len(hits) >= 2:
            out.append((label, " ".join(sorted(hits)[:4]), langs, "speech"))
    return out


# English is written everywhere, so a text in English is no clue.
SURE_LANGUAGE = 0.95
ENOUGH_FOR_LANGUAGE = 40


def _language(text: str) -> list[tuple[str, str, list[str], str]]:
    """The language of a longer text, when the reader is nearly certain."""
    if letter_count(text) < ENOUGH_FOR_LANGUAGE:
        return []
    code, share = guess(text)[0]
    return [("Language of the text", text, [code], "speech")] if share >= SURE_LANGUAGE and code != "en" else []


# ---------------------------------------------------------------- all together

def _home(doc: dict[str, Any], ocr: dict[int, int], names: dict[int, str]) -> dict[str, Any]:
    """Which item, post or page a text belongs to, so that it can be opened."""
    kind, ref = doc["kind"], doc["ref"]
    if kind == "ocr":
        ev = ocr.get(ref, 0)
        return {"kind": "item", "id": ev, "name": names.get(ev, "")}
    if kind == "note" and doc["key"].startswith("note:ev:"):
        return {"kind": "item", "id": ref, "name": doc["title"]}
    if kind == "post" or doc["key"].startswith("note:post:"):
        return {"kind": "post", "id": ref, "name": doc["title"] or "Post"}
    if kind == "capture":
        return {"kind": "item", "id": ocr.get(-ref, 0), "name": doc["title"]}
    return {"kind": "note", "id": ref, "name": doc["title"]}


def found(ctx: CaseContext) -> list[dict[str, Any]]:
    """Everything in the project that points at a country, strongest first."""
    clues: dict[tuple[str, str], dict[str, Any]] = {}

    def add(kind: str, label: str, fits: list[str], words: str, home: dict[str, Any]) -> None:
        c = clues.setdefault((kind, "|".join(sorted(fits))), {
            "kind": kind, "label": label, "fits": sorted(fits), "count": 0, "from": []})
        if any(f["kind"] == home["kind"] and f["id"] == home["id"] for f in c["from"]):
            return
        c["count"] += 1
        if len(c["from"]) < 12:
            c["from"].append({**home, "words": " ".join(words.split())[:80]})

    with ctx.session() as s:
        names = {e.id or 0: e.original_name for e in s.exec(select(Evidence)).all()}
        ocr = {r.id or 0: r.evidence_id for r in s.exec(select(OcrResult)).all()}
        for c in s.exec(select(Capture)).all():
            role = json.loads(c.evidence_ids_json or "{}")
            shot = role.get("png") or role.get("html")
            if isinstance(shot, int):
                ocr[-(c.id or 0)] = shot
        hums = s.exec(select(AudioResult).where(AudioResult.kind == "enf").order_by(col(AudioResult.id))).all()
        places = {p.id for p in s.exec(select(Post)).all()}
    for doc in documents(ctx):
        text = f"{doc['title']}\n{doc['body']}" if doc["kind"] == "post" else doc["body"]
        home = _home(doc, ocr, names)
        if home["kind"] == "post" and home["id"] not in places:
            continue
        for label, words, codes in _phones(text):
            add("phone", label, codes, words, home)
        for label, words, codes in _webs(text):
            add("web", label, codes, words, home)
        for _, words, codes in _prices(text):
            add("money", " or ".join(codes), codes, words, home)
        for label, words, codes, kind in _writing(text) + _language(text):
            add(kind, label, codes, words, home)
    last: dict[int, dict[str, Any]] = {}
    for r in hums:
        last[r.evidence_id] = json.loads(r.result_json)
    for ev, res in last.items():
        if res.get("found") and res.get("mains") in (50, 60) and ev in names:
            add("hz", f"{res['mains']} Hz", [str(res["mains"])],
                f"Hum measured on the Audio screen, confidence {res.get('confidence', '')}",
                {"kind": "item", "id": ev, "name": names[ev]})
    order = ("phone", "web", "money", "hz", "speech", "script")
    return sorted(clues.values(), key=lambda c: (order.index(c["kind"]), -c["count"]))
