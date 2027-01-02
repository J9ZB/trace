"""What did somebody type? An email, a website, a ship, an account number (SPEC §26).

Every answer names one kind and the clean form of what is asked. The first one is the best guess, the others are
offered as well, because "9074729" can be a ship and "rax" a name or a company.
"""

from __future__ import annotations

import hashlib
import ipaddress
import re
from dataclasses import asdict, dataclass
from typing import Any
from urllib.parse import urlsplit

import phonenumbers

from app.services import places

KINDS = (
    "email",
    "username",
    "domain",
    "link",
    "ip",
    "phone",
    "name",
    "aircraft",
    "ship",
    "vin",
    "iban",
    "vat",
    "wallet",
    "hash",
    "place",
    "mac",
    "cve",
)
LONGEST = 2000


class TargetError(ValueError):
    pass


@dataclass
class Guess:
    kind: str
    target: str
    problem: str = ""  # it looks like one, but a check digit says it is mistyped

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


EMAIL = re.compile(r"[a-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@((?:[a-z0-9-]{1,63}\.)+[a-z][a-z0-9-]{1,62})", re.I)
DOMAIN = re.compile(
    r"(?=.{4,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})", re.I
)
USERNAME = re.compile(r"[\w.\-]{2,40}")
REGISTRATION = re.compile(
    r"N[1-9]\d{0,4}|N[1-9]\d{0,3}[A-HJ-NP-Z]|N[1-9]\d{0,2}[A-HJ-NP-Z]{2}|"
    r"(?:[A-Z]|[A-Z]\d|\d[A-Z]|[A-Z]{2})-[A-Z0-9]{3,5}|A[679][CO]?-?[A-Z]{2,4}|JA\d{2}[A-Z0-9]{2}|HL\d{4}|UK\d{5}"
)
VAT = re.compile(
    r"(AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI)([0-9A-Z+*]{2,12})"
)
IBAN_LENGTH = {
    "AD": 24,
    "AE": 23,
    "AL": 28,
    "AT": 20,
    "AZ": 28,
    "BA": 20,
    "BE": 16,
    "BG": 22,
    "BH": 22,
    "BI": 27,
    "BR": 29,
    "BY": 28,
    "CH": 21,
    "CR": 22,
    "CY": 28,
    "CZ": 24,
    "DE": 22,
    "DJ": 27,
    "DK": 18,
    "DO": 28,
    "EE": 20,
    "EG": 29,
    "ES": 24,
    "FI": 18,
    "FK": 18,
    "FO": 18,
    "FR": 27,
    "GB": 22,
    "GE": 22,
    "GI": 23,
    "GL": 18,
    "GR": 27,
    "GT": 28,
    "HN": 28,
    "HR": 21,
    "HU": 28,
    "IE": 22,
    "IL": 23,
    "IQ": 23,
    "IS": 26,
    "IT": 27,
    "JO": 30,
    "KW": 30,
    "KZ": 20,
    "LB": 28,
    "LC": 32,
    "LI": 21,
    "LT": 20,
    "LU": 20,
    "LV": 21,
    "LY": 25,
    "MC": 27,
    "MD": 24,
    "ME": 22,
    "MK": 19,
    "MN": 20,
    "MR": 27,
    "MT": 31,
    "MU": 30,
    "NI": 28,
    "NL": 18,
    "NO": 15,
    "OM": 23,
    "PK": 24,
    "PL": 28,
    "PS": 29,
    "PT": 25,
    "QA": 29,
    "RO": 24,
    "RS": 22,
    "RU": 33,
    "SA": 24,
    "SC": 31,
    "SD": 18,
    "SE": 24,
    "SI": 19,
    "SK": 24,
    "SM": 27,
    "SO": 23,
    "ST": 25,
    "SV": 28,
    "TL": 23,
    "TN": 24,
    "TR": 26,
    "UA": 29,
    "VA": 22,
    "VG": 24,
    "XK": 20,
    "YE": 30,
}
HASHES = {32: "MD5", 40: "SHA-1", 56: "SHA-224", 64: "SHA-256", 96: "SHA-384", 128: "SHA-512"}


# ---------------------------------------------------------------- check digits


def iban_problem(s: str) -> str:
    want = IBAN_LENGTH.get(s[:2])
    if want is None:
        return "No country uses IBANs that start with these letters"
    if len(s) != want:
        return f"An IBAN of this country has {want} characters, this one has {len(s)}"
    number = int("".join(str(int(c, 36)) for c in s[4:] + s[:4]))
    return "" if number % 97 == 1 else "The check digits do not fit, so there is a typing mistake in it"


_VIN = {
    **{str(i): i for i in range(10)},
    **dict(zip("ABCDEFGH", range(1, 9), strict=True)),
    **dict(zip("JKLMN", range(1, 6), strict=True)),
    "P": 7,
    "R": 9,
    **dict(zip("STUVWXYZ", range(2, 10), strict=True)),
}
_WEIGHT = (8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2)


def vin_fits(s: str) -> bool:
    n = sum(_VIN[c] * w for c, w in zip(s, _WEIGHT, strict=True)) % 11
    return s[8] == ("X" if n == 10 else str(n))


def imo_fits(s: str) -> bool:
    return len(s) == 7 and sum(int(c) * w for c, w in zip(s[:6], range(7, 1, -1), strict=True)) % 10 == int(s[6])


B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def base58(s: str) -> bytes | None:
    n = 0
    for c in s:
        if (i := B58.find(c)) < 0:
            return None
        n = n * 58 + i
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big")
    return b"\0" * (len(s) - len(s.lstrip("1"))) + raw


def _base58_checked(s: str) -> bytes | None:
    raw = base58(s)
    if raw is None or len(raw) != 25:
        return None
    return raw if hashlib.sha256(hashlib.sha256(raw[:-4]).digest()).digest()[:4] == raw[-4:] else None


def _bech32(s: str) -> bool:
    signs = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
    if s.lower() != s and s.upper() != s:
        return False
    s = s.lower()
    head, _, data = s.rpartition("1")
    if len(data) < 6 or any(c not in signs for c in data):
        return False
    chk = 1
    for v in [ord(c) >> 5 for c in head] + [0] + [ord(c) & 31 for c in head] + [signs.index(c) for c in data]:
        top, chk = chk >> 25, (chk & 0x1FFFFFF) << 5 ^ v
        for i, g in enumerate((0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)):
            chk ^= g if top >> i & 1 else 0
    return chk in (1, 0x2BC830A3)


def wallet(s: str) -> tuple[str, str] | None:
    """(coin, problem) of a crypto address."""
    if re.fullmatch(r"0x[0-9a-fA-F]{40}", s):
        return "Ethereum", ""
    if re.fullmatch(r"(bc1|ltc1)[02-9ac-hj-np-z]{8,87}", s, re.I):
        return (
            "Bitcoin" if s.lower().startswith("bc1") else "Litecoin",
            "" if _bech32(s) else "The check digits do not fit, so there is a typing mistake in it",
        )
    if re.fullmatch(rf"[13DLMT][{B58}]{{24,33}}", s) and (len(s) != 32 or not re.fullmatch("[0-9a-fA-F]+", s)):
        raw = _base58_checked(s)
        coin = {0: "Bitcoin", 5: "Bitcoin", 30: "Dogecoin", 22: "Dogecoin", 48: "Litecoin", 50: "Litecoin", 65: "Tron"}
        if raw:
            return coin.get(raw[0], ""), "" if raw[0] in coin else "This coin is not known to Trace"
        if s[0] in "13" and len(s) >= 33 and s != s.lower() and s != s.upper() and re.search(r"\d.*\d.*\d", s):
            return "Bitcoin", "The check digits do not fit, so there is a typing mistake in it"
    if re.fullmatch(rf"[{B58}]{{32,44}}", s) and len(base58(s) or b"") == 32 and not re.fullmatch("[0-9a-f]+", s):
        return "Solana", ""
    return None


# ---------------------------------------------------------------- what it is


def host_of(url: str) -> str:
    try:
        host = urlsplit(url).hostname or ""
        return host.encode("idna").decode() if not host.isascii() else host
    except (ValueError, UnicodeError):
        return ""


def _domain(t: str) -> str:
    t = t.strip(".").lower()
    if not t.isascii():
        try:
            t = t.encode("idna").decode()
        except UnicodeError:
            return ""
    return t if DOMAIN.fullmatch(t) else ""


def _ip(t: str) -> str:
    try:
        return str(ipaddress.ip_address(t.strip("[]")))
    except ValueError:
        return ""


def _phone(t: str) -> str:
    if not re.fullmatch(r"[+\d\s().\-/]{6,30}", t):
        return ""
    s = re.sub(r"^\s*00", "+", t)
    if not s.strip().startswith("+"):
        return ""
    try:
        n = phonenumbers.parse(s, None)
    except phonenumbers.NumberParseException:
        return ""
    return (
        phonenumbers.format_number(n, phonenumbers.PhoneNumberFormat.E164) if phonenumbers.is_possible_number(n) else ""
    )


def detect(text: str) -> list[Guess]:
    """Everything this can be, the best guess first."""
    t = places.clean(text)[:LONGEST].strip().strip('<>"“”')
    if t.lower().startswith("mailto:"):
        t = t[7:].split("?")[0]
    if not t:
        return []
    out: list[Guess] = []

    def add(kind: str, target: str, problem: str = "") -> None:
        if target and all(g.kind != kind for g in out):
            out.append(Guess(kind, target, problem))

    tight = re.sub(r"[\s]", "", t)
    plain = re.sub(r"[\s.\-:/]", "", t).upper()

    if re.match(r"https?://", t, re.I) and not re.search(r"\s", t):
        add("link", t)
        host = host_of(t)
        add("ip" if _ip(host) else "domain", _ip(host) or _domain(host))
        return out
    if EMAIL.fullmatch(tight):
        name, _, host = tight.rpartition("@")
        add("email", f"{name}@{host.lower()}")
        add("domain", _domain(host))
        add("username", name.split("+")[0] if USERNAME.fullmatch(name.split("+")[0]) else "")
        return out
    if m := re.fullmatch(r"CVE-?(\d{4})-?(\d{4,7})", tight, re.I):
        return [Guess("cve", f"CVE-{m[1]}-{m[2]}")]
    if re.fullmatch(r"([0-9a-f]{2}([:-])){5}[0-9a-f]{2}", t, re.I) or re.fullmatch(
        r"([0-9a-f]{4}\.){2}[0-9a-f]{4}", t, re.I
    ):
        return [Guess("mac", ":".join(plain[i : i + 2] for i in range(0, 12, 2)))]
    if _ip(t):
        return [Guess("ip", _ip(t))]
    if re.fullmatch(r"[0-9a-f]+", tight, re.I) and len(tight) in HASHES:
        add("hash", tight.lower())
    if w := wallet(tight):
        add("wallet", tight, w[1])
    if re.fullmatch(r"[A-Z]{2}\d{2}[A-Z0-9]{10,30}", plain) and plain[:2] in IBAN_LENGTH:
        add("iban", plain, iban_problem(plain))
    if re.fullmatch(r"[A-HJ-NPR-Z0-9]{17}", plain) and re.search(r"\d", plain) and re.search("[A-Z]", plain):
        words = re.search(r"\s", t) and re.search("[a-z]", t)  # "10000 Sunset Blvd LA" is as long as a car number
        if not words or vin_fits(plain):
            add("vin", plain)
    if m := re.fullmatch(r"(IMO|MMSI)[:#]?(\d+)", plain):
        wrong = len(m[2]) != (7 if m[1] == "IMO" else 9)
        add(
            "ship",
            m[2],
            "An IMO number has 7 digits and an MMSI has 9"
            if wrong
            else ""
            if m[1] == "MMSI" or imo_fits(m[2])
            else "The check digit does not fit, so there is a typing mistake in it",
        )
    place = places.written(t) or _mgrs(t)
    if place is not None:
        add("place", f"{place.lat:.6f}, {place.lon:.6f}")
    try:
        code = places.plus_code(t)
        if code:
            add("place", f"{code.lat:.6f}, {code.lon:.6f}")
    except places.PlaceError:
        pass
    add("phone", _phone(t))
    if tight.isascii() and tight.isdigit():
        if len(tight) == 9 and tight[0] in "234567":
            add("ship", tight)
        if len(tight) == 7 and imo_fits(tight):
            add("ship", tight)
    if REGISTRATION.fullmatch(t.upper()) and re.search(r"\d|-", t):
        add("aircraft", t.upper())
    if (m := VAT.fullmatch(plain)) and sum(c.isdigit() for c in m[2]) >= 7:
        add("vat", plain)
    if not re.search(r"\s", t):
        add("domain", _domain(t) if "@" not in t else "")
        if t.startswith("@") and USERNAME.fullmatch(t[1:]):
            add("username", t[1:])
            return out
        if re.fullmatch(r"[0-9a-f]{6}", t, re.I) and re.search(r"\d", t):
            add("aircraft", t.upper())
        if USERNAME.fullmatch(t) and not (out and out[0].kind in ("hash", "iban", "wallet", "vin", "phone")):
            add("username", t)
    if (
        re.search(r"[^\W\d_]{2}", t)
        and "@" not in t
        and len(t) <= 120
        and not (out and out[0].kind in ("hash", "iban", "wallet", "vin", "place"))
    ):
        add("name", " ".join(t.split()))
    return out


def _mgrs(t: str) -> places.Place | None:
    from app.services.lookup import grid

    try:
        lat, lon = grid.from_text(t)
    except grid.GridError:
        return None
    return places.Place(lat, lon, "point", "grid")


def check(kind: str, text: str) -> Guess:
    """The clean form of a target whose kind the user chose."""
    if kind not in KINDS:
        raise TargetError("Trace does not know this kind")
    t = " ".join(text.split())[:LONGEST]
    for g in detect(text):
        if g.kind == kind:
            return g
    bare = t.removeprefix("@")
    host = host_of(t) if "://" in t else t.split("/")[0]
    if kind == "domain" and _domain(host):
        return Guess(kind, _domain(host))
    if kind == "username" and USERNAME.fullmatch(bare):
        return Guess(kind, bare)
    if kind == "name" and 2 <= len(t) <= 120:
        return Guess(kind, t)
    if kind == "link" and _domain(host):
        return Guess(kind, t if "://" in t else f"https://{t}")
    if kind == "aircraft" and re.fullmatch(r"[A-Z0-9-]{2,10}", t.upper()):
        return Guess(kind, t.upper())
    if kind == "ship" and re.fullmatch(r"\d{7}|\d{9}", t):
        return Guess(
            kind,
            t,
            "" if len(t) == 9 or imo_fits(t) else "The check digit does not fit, so there is a typing mistake in it",
        )
    if kind == "phone":
        raise TargetError("Type the whole number with its country code, such as +973")
    raise TargetError("This does not look like one. Check what you typed, or choose another kind")
