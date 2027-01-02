"""What can be read out of a number or an address on this PC alone, without asking anybody."""

from __future__ import annotations

import base64
import binascii
import contextlib
import hashlib
import ipaddress
import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qsl, unquote, urlsplit

import phonenumbers
from phonenumbers import carrier, timezone

from app.services import places
from app.services.lookup import detect, grid
from app.services.lookup.facts import Fact
from app.services.lookup.ranges import AIRCRAFT, SHIPS

FREE_MAIL = frozenset(
    [
        "gmail.com",
        "googlemail.com",
        "outlook.com",
        "hotmail.com",
        "live.com",
        "msn.com",
        "yahoo.com",
        "ymail.com",
        "icloud.com",
        "me.com",
        "mac.com",
        "aol.com",
        "gmx.com",
        "gmx.net",
        "gmx.de",
        "web.de",
        "mail.ru",
        "yandex.ru",
        "yandex.com",
        "bk.ru",
        "list.ru",
        "inbox.ru",
        "rambler.ru",
        "proton.me",
        "protonmail.com",
        "pm.me",
        "tutanota.com",
        "tuta.io",
        "zoho.com",
        "mail.com",
        "fastmail.com",
        "hey.com",
        "qq.com",
        "163.com",
        "126.com",
        "naver.com",
        "daum.net",
        "hanmail.net",
        "libero.it",
        "orange.fr",
        "free.fr",
        "wanadoo.fr",
        "t-online.de",
        "btinternet.com",
        "comcast.net",
    ]
)
ROLES = frozenset(
    [
        "info",
        "admin",
        "contact",
        "support",
        "sales",
        "office",
        "hello",
        "mail",
        "webmaster",
        "postmaster",
        "abuse",
        "security",
        "press",
        "media",
        "jobs",
        "careers",
        "hr",
        "billing",
        "help",
        "service",
        "team",
        "noreply",
        "no-reply",
        "privacy",
        "legal",
        "marketing",
    ]
)


def _time(ms: float) -> str:
    return (datetime(1970, 1, 1, tzinfo=UTC) + timedelta(milliseconds=ms)).strftime("%Y-%m-%d %H:%M:%S UTC")


def now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%d")


def ip(s: str) -> list[Fact]:
    a = ipaddress.ip_address(s)
    if a.is_loopback:
        return [Fact("Kind", say="This PC itself", warn=True)]
    if not a.is_global:
        return [
            Fact(
                "Kind",
                say="Address inside a home or company network. Nobody outside can say anything about it",
                warn=True,
            )
        ]
    inner = getattr(a, "sixtofour", None) or getattr(a, "ipv4_mapped", None)
    return [Fact("Address inside it", str(inner), look="ip", target=str(inner))] if inner else []


def email(address: str) -> list[Fact]:
    name, _, host = address.rpartition("@")
    out = [Fact("Website", host, look="domain", target=host)]
    base = name.split("+")[0]
    if "+" in name:
        out.append(
            Fact(
                "Tag after the plus",
                name.split("+", 1)[1],
                say="Mail to this address arrives at the one without the tag",
            )
        )
        out.append(Fact("Address without the tag", f"{base}@{host}", look="email", target=f"{base}@{host}"))
    if host in ("gmail.com", "googlemail.com"):
        plain = base.replace(".", "").lower()
        if plain != base or host != "gmail.com":
            out.append(
                Fact(
                    "Same mailbox",
                    f"{plain}@gmail.com",
                    look="email",
                    target=f"{plain}@gmail.com",
                    say="Gmail ignores dots and capitals, so both are one mailbox",
                )
            )
    if host in FREE_MAIL:
        out.append(Fact("Kind", say="Free mail provider: anybody can open an address here"))
    elif base.lower() in ROLES:
        out.append(Fact("Kind", say="Address of a department, not of one person"))
    if base.lower() not in ROLES and detect.USERNAME.fullmatch(base):
        out.append(Fact("Possible username", base, look="username", target=base))
        if "." in base or "_" in base:
            words = [w for w in re.split(r"[._\-\d]+", base) if len(w) > 1]
            if len(words) >= 2:
                out.append(
                    Fact(
                        "Possible name",
                        " ".join(w.capitalize() for w in words),
                        look="name",
                        target=" ".join(w.capitalize() for w in words),
                    )
                )
    return out


KIND_OF_NUMBER = {
    0: "Landline",
    1: "Mobile",
    2: "Landline or mobile",
    3: "Free of charge",
    4: "Paid service",
    5: "Shared cost",
    6: "Internet phone (VoIP)",
    7: "Personal number",
    8: "Pager",
    9: "Company number",
    10: "Voicemail",
}


def phone(number: str) -> list[Fact]:
    n = phonenumbers.parse(number, None)
    form = phonenumbers.PhoneNumberFormat
    valid = phonenumbers.is_valid_number(n)
    out = [
        Fact("International", phonenumbers.format_number(n, form.INTERNATIONAL)),
        Fact("In the country", phonenumbers.format_number(n, form.NATIONAL)),
    ]
    region = phonenumbers.region_code_for_number(n) or ""
    codes = (
        [region]
        if region and region != "001"
        else [r for r in phonenumbers.region_codes_for_country_code(n.country_code or 0) if r != "001"][:6]
    )
    out += [Fact("Country", country=c) for c in codes]
    if valid:
        kind = KIND_OF_NUMBER.get(phonenumbers.number_type(n))
        if kind:
            out.append(Fact("Kind", say=kind))
        if name := carrier.name_for_number(n, "en"):
            out.append(Fact("Network", name, say="The network that gave out this number. It may have moved since"))
        zones = [z for z in timezone.time_zones_for_number(n) if z != "Etc/Unknown"]
        if 0 < len(zones) <= 4:
            out.append(Fact("Time zone", ", ".join(zones)))
    else:
        out.append(Fact("Check", say="No network gives out numbers like this, so a digit may be wrong", warn=True))
    return out


_YEAR = "ABCDEFGHJKLMNPRSTVWXY123456789"
_REGION = (
    ("AH", "Africa"),
    ("JR", "Asia"),
    ("SZ", "Europe"),
    ("15", "North America"),
    ("67", "Oceania"),
    ("89", "South America"),
)


def vin(s: str) -> list[Fact]:
    out = []
    region = next((name for span, name in _REGION if span[0] <= s[0] <= span[1]), "")
    if region:
        out.append(Fact("Built in", say=region))
    i = _YEAR.find(s[9])
    if i >= 0:
        now = datetime.now(UTC).year + 1
        years = [y for y in (1980 + i, 2010 + i, 2040 + i) if y <= now]
        out.append(
            Fact(
                "Model year",
                " / ".join(map(str, years)),
                say="Used in North America and by many others, not by all European makers",
            )
        )
    fits = detect.vin_fits(s)
    out.append(
        Fact(
            "Check digit",
            say="Fits"
            if fits
            else "Does not fit. Normal for many cars made for Europe, a mistake for one from North America",
            warn=not fits,
        )
    )
    out.append(Fact("Serial number", s[11:]))
    return out


def iban(s: str) -> list[Fact]:
    problem = detect.iban_problem(s)
    out = [
        Fact("Check digits", say=problem or "Fit, so there is no typing mistake in it", warn=bool(problem)),
        Fact("Country", country=s[:2]),
        Fact("Written in groups", " ".join(s[i : i + 4] for i in range(0, len(s), 4))),
    ]
    bank = {
        "GB": 4,
        "IE": 4,
        "NL": 4,
        "BH": 4,
        "JO": 4,
        "KW": 4,
        "QA": 4,
        "PK": 4,
        "PS": 4,
        "IQ": 4,
        "LB": 4,
        "SA": 2,
        "AE": 3,
        "DE": 8,
        "AT": 5,
        "CH": 5,
        "FR": 5,
        "ES": 4,
        "IT": 11,
        "BE": 3,
        "EG": 4,
        "TR": 5,
        "PL": 8,
        "PT": 4,
        "RO": 4,
        "BG": 4,
        "UA": 6,
        "OM": 3,
    }.get(s[:2])
    if bank:
        code = s[5 : 4 + bank] if s[:2] == "IT" else s[4 : 4 + bank]
        out.append(Fact("Code of the bank", code))
    out.append(
        Fact("Not in it", say="An IBAN does not say who owns the account, and there is no public list of owners")
    )
    return out


def ship(s: str) -> list[Fact]:
    if len(s) == 7:
        good = detect.imo_fits(s)
        return [
            Fact("Kind", say="IMO number. It stays with the ship for life, also after a new name or flag"),
            Fact(
                "Check digit", say="Fits" if good else "Does not fit, so there is a typing mistake in it", warn=not good
            ),
        ]
    kinds = (
        ("111", "Rescue aircraft"),
        ("970", "Distress beacon of a life raft"),
        ("972", "Person overboard beacon"),
        ("974", "Distress beacon of a ship"),
        ("99", "Buoy or lighthouse"),
        ("98", "Small boat of a larger ship"),
        ("00", "Station on land"),
        ("0", "Group of ships"),
        ("8", "Handheld radio"),
    )
    kind = next((name for start, name in kinds if s.startswith(start)), "Ship")
    mid = re.match(r"(?:111|970|972|974|99|98|00|0|8)?(\d{3})", s)
    out = [Fact("Kind", say=f"MMSI of a radio: {kind}" if kind != "Ship" else "MMSI, the number of a ship's radio")]
    code = SHIPS.get(mid[1]) if mid else None
    if code:
        out.append(Fact("Flag", country=code, say="A ship gets a new MMSI when its flag changes"))
    return out


# the same prefixes that stand on the tail
_TAIL = {
    "A6": "AE",
    "A7": "QA",
    "A9C": "BH",
    "A4O": "OM",
    "AP": "PK",
    "B": "CN",
    "C": "CA",
    "CC": "CL",
    "CN": "MA",
    "CS": "PT",
    "D": "DE",
    "EC": "ES",
    "EI": "IE",
    "EP": "IR",
    "ER": "MD",
    "ES": "EE",
    "ET": "ET",
    "EW": "BY",
    "EX": "KG",
    "F": "FR",
    "G": "GB",
    "HA": "HU",
    "HB": "CH",
    "HC": "EC",
    "HI": "DO",
    "HK": "CO",
    "HL": "KR",
    "HP": "PA",
    "HS": "TH",
    "HZ": "SA",
    "I": "IT",
    "JA": "JP",
    "JY": "JO",
    "LN": "NO",
    "LV": "AR",
    "LX": "LU",
    "LY": "LT",
    "LZ": "BG",
    "M": "IM",
    "N": "US",
    "OD": "LB",
    "OE": "AT",
    "OH": "FI",
    "OK": "CZ",
    "OM": "SK",
    "OO": "BE",
    "OY": "DK",
    "P4": "AW",
    "PH": "NL",
    "PK": "ID",
    "PP": "BR",
    "PR": "BR",
    "PS": "BR",
    "PT": "BR",
    "PU": "BR",
    "RA": "RU",
    "RP": "PH",
    "S5": "SI",
    "S7": "SC",
    "SE": "SE",
    "SP": "PL",
    "ST": "SD",
    "SU": "EG",
    "SX": "GR",
    "TC": "TR",
    "TF": "IS",
    "TS": "TN",
    "UK": "UZ",
    "UP": "KZ",
    "UR": "UA",
    "VH": "AU",
    "VN": "VN",
    "VP-B": "BM",
    "VQ-B": "BM",
    "VP-C": "KY",
    "VT": "IN",
    "XA": "MX",
    "XB": "MX",
    "YI": "IQ",
    "YK": "SY",
    "YL": "LV",
    "YR": "RO",
    "YU": "RS",
    "YV": "VE",
    "ZA": "AL",
    "ZK": "NZ",
    "ZS": "ZA",
    "3B": "MU",
    "4K": "AZ",
    "4L": "GE",
    "4R": "LK",
    "4X": "IL",
    "5A": "LY",
    "5B": "CY",
    "5H": "TZ",
    "5N": "NG",
    "5R": "MG",
    "5Y": "KE",
    "6V": "SN",
    "7O": "YE",
    "7T": "DZ",
    "8Q": "MV",
    "9A": "HR",
    "9H": "MT",
    "9K": "KW",
    "9M": "MY",
    "9N": "NP",
    "9V": "SG",
}


def is_hex(s: str) -> bool:
    return bool(re.fullmatch(r"[0-9A-F]{6}", s))


def aircraft(s: str) -> list[Fact]:
    if is_hex(s):
        n = int(s, 16)
        code = next((c for a, b, c in AIRCRAFT if a <= n <= b), None)
        out = [Fact("Kind", say="Address of the radio on board, six signs from 0 to F")]
        return (
            [*out, Fact("Country", country=code)]
            if code
            else [*out, Fact("Country", say="This number was given to no country", warn=True)]
        )
    code = next((_TAIL[s[:n]] for n in (4, 3, 2, 1) if s[:n] in _TAIL and (len(s) > n)), None)
    out = [Fact("Kind", say="Registration, the sign on the tail")]
    return [*out, Fact("Country", country=code)] if code else out


def hashed(s: str) -> list[Fact]:
    names = {32: "MD5, or NTLM", 40: "SHA-1", 56: "SHA-224", 64: "SHA-256", 96: "SHA-384", 128: "SHA-512"}
    out = [Fact("Kind", names[len(s)])]
    for h in ("md5", "sha1", "sha256", "sha512"):
        if hashlib.new(h, b"").hexdigest() == s:
            out.append(Fact("Note", say="This is the hash of an empty file", warn=True))
    return out


def wallet(s: str) -> list[Fact]:
    coin, problem = detect.wallet(s) or ("", "")
    out = [Fact("Coin", coin or "?")]
    if coin == "Ethereum":
        out.append(
            Fact("Note", say="The same address also works on Polygon, BNB Chain, Base and other copies of Ethereum")
        )
    if s.lower().startswith("bc1p"):
        out.append(Fact("Kind", "Taproot"))
    elif s.lower().startswith("bc1"):
        out.append(Fact("Kind", "SegWit"))
    elif coin == "Bitcoin" and s[0] == "3":
        out.append(Fact("Kind", say="Script, often a wallet with several owners or a company"))
    if problem:
        out.append(Fact("Check digits", say=problem, warn=True))
    return out


def mac(s: str) -> list[Fact]:
    first = int(s[:2], 16)
    if first & 1:
        return [Fact("Kind", say="Address for a group of devices, not for one")]
    if first & 2:
        return [
            Fact(
                "Kind",
                say="Made up by the device itself, as phones do in Wi-Fi to stay private. "
                "It says nothing about the maker",
                warn=True,
            )
        ]
    return [Fact("Kind", say="Given by the maker of the device")]


def place(s: str) -> list[Fact]:
    lat, lon = (float(x) for x in s.split(","))
    return [
        Fact(f["label"], f["text"], lat=lat, lon=lon) if i == 0 else Fact(f["label"], f["text"])
        for i, f in enumerate(grid.forms(lat, lon))
    ]


# ---------------------------------------------------------------- links


def _snow(n: int, epoch: int, low: int = 22) -> str:
    return _time((n >> low) + epoch)


def post_time(url: str) -> tuple[str, str] | None:
    """Many sites build the time of a post into its number. (time, which site)."""
    try:
        found = _post_time(url)
    except (ValueError, OverflowError):  # no real address, or a made-up number
        return None
    tomorrow = (datetime.now(UTC) + timedelta(days=1)).strftime("%Y-%m-%d")
    return found if found and found[0][:10] <= tomorrow else None


def _post_time(url: str) -> tuple[str, str] | None:
    p = urlsplit(url)
    host, path = (p.hostname or "").removeprefix("www.").removeprefix("m."), p.path
    rules: list[tuple[str, str, str, Any]] = [
        (
            "X (Twitter)",
            r"(?:^|\.)(?:x|twitter)\.com$",
            r"/status(?:es)?/(\d{15,20})",
            lambda n: _snow(n, 1288834974657),
        ),
        ("TikTok", r"(?:^|\.)tiktok\.com$", r"/(?:video|photo)/(\d{18,20})", lambda n: _time((n >> 32) * 1000)),
        (
            "Discord",
            r"(?:^|\.)discord(?:app)?\.com$",
            r"/channels/(?:\d+|@me)/\d+/(\d{16,20})",
            lambda n: _snow(n, 1420070400000),
        ),
        ("LinkedIn", r"(?:^|\.)linkedin\.com$", r"(?:activity|share|ugcPost)[-:](\d{18,20})", lambda n: _snow(n, 0)),
    ]
    for name, site, number, when in rules:
        if re.search(site, host) and (m := re.search(number, path)):
            return when(int(m[1])), name
    if re.search(r"(?:^|\.)instagram\.com$", host) and (m := re.search(r"/(?:p|reel|tv)/([\w-]{10,12})(?:/|$)", path)):
        signs = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        n = 0
        for c in m[1]:
            n = n * 64 + signs.index(c)
        return _snow(n, 1314220021721, 23), "Instagram"
    if host == "bsky.app" and (m := re.search(r"/post/([2-7a-z]{13})$", path)):
        n = 0
        for c in m[1]:
            n = n * 32 + "234567abcdefghijklmnopqrstuvwxyz".index(c)
        return _time((n >> 10) / 1000), "Bluesky"
    if m := re.fullmatch(r"/@[^/]+/(1\d{17})", path):
        return _time(int(m[1]) >> 16), "Mastodon"
    return None


TRACKERS = {
    "fbclid": "Facebook",
    "gclid": "Google Ads",
    "msclkid": "Microsoft Ads",
    "igsh": "Instagram",
    "igshid": "Instagram",
    "ttclid": "TikTok",
    "twclid": "X (Twitter)",
    "li_fat_id": "LinkedIn",
    "yclid": "Yandex",
    "mc_eid": "Mailchimp",
    "si": "Spotify / YouTube",
    "gbraid": "Google Ads",
    "wbraid": "Google Ads",
}


def link(url: str) -> list[Fact]:
    try:
        p = urlsplit(url)
    except ValueError:
        return [Fact("Careful", say="This address is not written correctly, so no browser opens it", warn=True)]
    host = detect.host_of(url)
    out = []
    if found := post_time(url):
        out.append(Fact("Made on", found[0], say=f"Worked out from the number in a link of {found[1]}"))
    if host:
        out.append(Fact("Website", host, look="ip" if detect._ip(host) else "domain", target=host))
    if "@" in p.netloc:
        out.append(Fact("Careful", say="The part before the @ is not the website. This is often a trick", warn=True))
    if host.startswith("xn--") or ".xn--" in host:
        try:
            shown = host.encode().decode("idna")
        except UnicodeError:
            shown = host
        out.append(
            Fact(
                "Careful",
                shown,
                say="Written with letters of another alphabet that can look like normal ones",
                warn=True,
            )
        )
    query = parse_qsl(p.query, keep_blank_values=True)[:40]
    marks = [k for k, _ in query if k.lower() in TRACKERS or k.lower().startswith("utm_")]
    if marks:
        keep = "&".join(x for x in p.query.split("&") if x.split("=")[0] not in marks)
        clean = p._replace(query=keep).geturl()
        out.append(
            Fact(
                "Without tracking",
                clean,
                url=clean,
                say="It was shared or advertised. The marks that say so are removed here",
            )
        )
    for k, v in query:
        if k.lower().startswith("utm_") or k.lower() in TRACKERS:
            out.append(Fact("Tracking mark", f"{k} = {v[:120]}"))
        elif re.match(r"https?://", v):
            out.append(Fact("Link inside it", v, look="link", target=v))
    for m in re.finditer(r"@(-?\d{1,2}\.\d{3,}),(-?\d{1,3}\.\d{3,})", unquote(url)):
        out.append(Fact("Place in the link", f"{m[1]}, {m[2]}", lat=float(m[1]), lon=float(m[2])))
        break
    return out


# ---------------------------------------------------------------- numbers that hold a time, and packed text


def _plausible(ms: float) -> bool:
    return 946684800000 <= ms <= (datetime.now(UTC) + timedelta(days=3660)).timestamp() * 1000


def times_in(text: str) -> list[dict[str, str]]:
    """Every sensible reading of a number or id as a moment."""
    t = text.strip()
    out: list[tuple[str, str]] = []

    def add(name: str, ms: float) -> None:
        if _plausible(ms):
            out.append((name, _time(ms)))

    if re.fullmatch(r"\d{9,20}(\.\d+)?", t):
        n = float(t) if "." in t else int(t)
        add("Seconds since 1970 (Unix)", n * 1000)
        add("Milliseconds since 1970", n)
        add("Microseconds since 1970", n / 1000)
        add("Seconds since 2001 (Apple)", (n + 978307200) * 1000)
        add("Microseconds since 1601 (Chrome)", n / 1000 - 11644473600000)
        add("100 nanoseconds since 1601 (Windows)", n / 10000 - 11644473600000)
        if isinstance(n, int) and n > 1 << 50:
            add("Number of a post on X (Twitter)", (n >> 22) + 1288834974657)
            add("Number on Discord", (n >> 22) + 1420070400000)
            add("Number of a video on TikTok", (n >> 32) * 1000)
            add("Number of a post on Mastodon", n >> 16)
            add("Number of a post on LinkedIn", n >> 22)
            add("Number of a post on Instagram", (n >> 23) + 1314220021721)
    if re.fullmatch(r"[0-9a-f]{24}", t, re.I):
        add("MongoDB number", int(t[:8], 16) * 1000)
    if re.fullmatch(r"[0-9A-HJKMNP-TV-Z]{26}", t, re.I):
        n = 0
        for c in t.upper()[:10]:
            n = n * 32 + "0123456789ABCDEFGHJKMNPQRSTVWXYZ".index(c)
        add("ULID", n)
    try:
        u = uuid.UUID(t)
        if u.version == 1:
            add("UUID version 1", u.time / 10000 - 12219292800000)
        elif u.version == 7:
            add("UUID version 7", u.int >> 80)
    except ValueError:
        pass
    if re.match(r"https?://", t) and (found := post_time(t)):
        out.append((f"Link of {found[1]}", found[0]))
    return [{"key": k, "label": k, "text": v} for k, v in out]


_MORSE = dict(
    zip(
        [
            ".-",
            "-...",
            "-.-.",
            "-..",
            ".",
            "..-.",
            "--.",
            "....",
            "..",
            ".---",
            "-.-",
            ".-..",
            "--",
            "-.",
            "---",
            ".--.",
            "--.-",
            ".-.",
            "...",
            "-",
            "..-",
            "...-",
            ".--",
            "-..-",
            "-.--",
            "--..",
            "-----",
            ".----",
            "..---",
            "...--",
            "....-",
            ".....",
            "-....",
            "--...",
            "---..",
            "----.",
        ],
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
        strict=True,
    )
)


def _whole(s: str) -> str:
    """Two halves of one sign (\\ud83d\\ude00) put together. A half alone becomes the sign for "unreadable"."""
    return s.encode("utf-16", "surrogatepass").decode("utf-16", "replace")


def _readable(raw: bytes) -> str:
    """The text, if the bytes are text at all."""
    try:
        s = raw.decode("utf-8")
    except UnicodeDecodeError:
        return ""
    return s if s.strip() and all(c.isprintable() or c in "\r\n\t" for c in s) else ""


def decode(text: str) -> list[dict[str, str]]:
    """Tries every usual packing and keeps what comes out as text. Packed twice is opened twice."""
    out: list[tuple[str, str]] = []
    seen = {text.strip()}

    def attempt(t: str, before: str, depth: int) -> None:
        tight = re.sub(r"\s", "", t)
        tries: list[tuple[str, str]] = []
        if re.fullmatch(r"[01]{8,}", tight) and len(tight) % 8 == 0:
            tries.append(("Binary", _readable(int(tight, 2).to_bytes(len(tight) // 8, "big"))))
        if re.fullmatch(r"(?:[0-9a-f]{2}){2,}", tight, re.I) and not tight.isdigit():
            tries.append(("Hexadecimal", _readable(bytes.fromhex(tight))))
        elif re.fullmatch(r"(?:0x|\\x)?[0-9a-f]{2}(?:[\s,:]*(?:0x|\\x)?[0-9a-f]{2}){2,}", t.strip(), re.I):
            tries.append(("Hexadecimal", _readable(bytes.fromhex(re.sub(r"0x|\\x|[\s,:]", "", t.strip(), flags=re.I)))))
        if re.fullmatch(r"[A-Za-z0-9+/_-]{6,}={0,2}", tight) and len(tight.rstrip("=")) % 4 != 1:
            bare = tight.rstrip("=").replace("-", "+").replace("_", "/")
            tries.append(("Base64", _readable(base64.b64decode(bare + "=" * (-len(bare) % 4)))))
        if re.fullmatch(r"[A-Z2-7]{8,}={0,6}", tight):
            bare = tight.rstrip("=")
            with contextlib.suppress(binascii.Error):
                tries.append(("Base32", _readable(base64.b32decode(bare + "=" * (-len(bare) % 8)))))
        if "%" in t and unquote(t) != t:
            tries.append(("Web address signs (%20)", unquote(t)))
        if re.search(r"\\u[0-9a-f]{4}", t, re.I):
            signs = re.sub(r"\\u([0-9a-fA-F]{4})", lambda m: chr(int(m[1], 16)), t)
            tries.append(("Unicode signs (\\u0041)", _whole(signs)))
        if re.fullmatch(r"[.\-/|\s·−–]{5,}", t.strip()):
            plain = re.sub("[·]", ".", re.sub("[−–]", "-", t.strip()))
            words = [[_MORSE.get(x, "?") for x in w.split()] for w in re.split(r"\s*[/|]\s*|\s{3,}", plain)]
            tries.append(("Morse code", " ".join("".join(w) for w in words)))
        if re.fullmatch(r"(?:\d{2,3}[\s,]+){2,}\d{2,3}", t.strip()):
            numbers = [int(x) for x in re.split(r"[\s,]+", t.strip())]
            if all(32 <= x < 127 for x in numbers):
                tries.append(("Numbers of letters (ASCII)", "".join(map(chr, numbers))))
        for name, got in tries:
            if got and got not in seen and got.count("\ufffd") == 0 and "\0" not in got:
                seen.add(got)
                name = f"{before} → {name}" if before else name
                out.append((name, got[:20_000]))
                if depth < 4:
                    attempt(got, name, depth + 1)

    attempt(text[:200_000], "", 0)
    if not out and re.search("[A-Za-z]{3}", text):
        table = str.maketrans(
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
            "NOPQRSTUVWXYZABCDEFGHIJKLMnopqrstuvwxyzabcdefghijklm",
        )
        out.append(("ROT13", text[:20_000].translate(table)))
        out.append(("Backwards", text[:20_000][::-1]))
    return [{"key": k.split(" → ")[-1], "label": k, "text": v} for k, v in out]


def hashes_of(text: str) -> list[dict[str, str]]:
    raw = text.encode()
    return [
        {"key": n, "label": n, "text": hashlib.new(h, raw).hexdigest()}
        for n, h in (("MD5", "md5"), ("SHA-1", "sha1"), ("SHA-256", "sha256"), ("SHA-512", "sha512"))
    ]


_LATIN = str.maketrans({"ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss", "ø": "o", "ł": "l", "đ": "d", "æ": "ae"})


def addresses(name: str, domain: str) -> list[str]:
    """The ways companies and people usually build an address out of a name. Guesses: nothing is asked or tested."""
    import unicodedata

    low = unicodedata.normalize("NFKD", name.lower().translate(_LATIN))
    words = [w for w in re.split(r"[^a-z]+", "".join(c for c in low if not unicodedata.combining(c))) if w]
    site = detect._domain(domain.strip().removeprefix("@"))
    if not words or not site:
        return []
    f, la = words[0], words[-1]
    if len(words) == 1:
        return [f"{f}@{site}"]
    shapes = [
        f"{f}.{la}",
        f"{f[0]}{la}",
        f"{f}{la}",
        f,
        la,
        f"{f}_{la}",
        f"{f}-{la}",
        f"{f[0]}.{la}",
        f"{f}{la[0]}",
        f"{la}.{f}",
        f"{la}{f[0]}",
        f"{la}{f}",
        f"{f}.{la[0]}",
    ]
    if len(words) > 2:
        shapes += [f"{f}.{words[1]}.{la}", f"{f}{words[1][0]}{la}", f"{f}.{words[1]}"]
    return [f"{x}@{site}" for x in dict.fromkeys(shapes)]


def coordinates(text: str) -> list[dict[str, Any]]:
    g = next((g for g in detect.detect(text) if g.kind == "place"), None)
    if g is None:
        raise places.PlaceError("No position was found in this text")
    lat, lon = (float(x) for x in g.target.split(","))
    return grid.forms(lat, lon)
