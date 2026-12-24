"""Reads a place out of what an examiner pastes: coordinates, a Google Maps address, or a plus code (SPEC §12).

Every result says how it was found, because the parts of a map address do not mean the same thing: ``!3d!4d`` is the
marked place, ``@`` is only the middle of the map that was on the screen. A name in words is looked up at OpenStreetMap,
one question for one press of the button, as its rules ask. ``TRACE_GEOCODER_URL`` points it at a test server.
"""

from __future__ import annotations

import http.client
import json
import os
import re
import threading
import time
import unicodedata
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass
from typing import Any
from urllib.parse import parse_qs, unquote, unquote_plus, urlencode, urljoin, urlsplit


class PlaceError(ValueError):
    pass


class JustWords(PlaceError):
    """The text holds no position at all, so it may be the name of a place."""


@dataclass
class Place:
    lat: float
    lon: float
    kind: str  # point | centre | camera | code | name
    how: str
    name: str = ""
    heading: float | None = None
    size_m: float | None = None  # a plus code is an area, not a point

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


NUM = r"[+-]?\d{1,3}(?:\.\d+)?"
PAIR = rf"({NUM})\s*,\s*({NUM})"
SHORT_HOSTS = ("maps.app.goo.gl", "goo.gl", "g.co")

_SIGNS = str.maketrans({
    "\u2212": "-", "\u2013": "-", "\u2032": "'", "\u2019": "'", "\u2018": "'", "\u02b9": "'",
    "\u2033": '"', "\u201d": '"', "\u201c": '"', "\u02ba": '"',
    "\u00ba": "°", "\u02da": "°", "\u066b": ".", "\u066c": ",", "\u060c": ",",
    "\u00a0": " ", "\u202f": " ", "\u200e": "", "\u200f": ""})


def clean(text: str) -> str:
    """Typographic signs and digits of other scripts to plain ones."""
    out = "".join(str(unicodedata.digit(c)) if not c.isascii() and unicodedata.category(c) == "Nd" else c
                  for c in text.translate(_SIGNS))
    return out.replace("''", '"').strip()


def _make(lat: float, lon: float, kind: str, how: str, **more: Any) -> Place | None:
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None
    return Place(lat, lon, kind, how, **more)


# ---------------------------------------------------------------- written coordinates

_TOKEN = re.compile(r"""(?P<num>[+-]?\d+(?:\.\d+)?)|(?P<deg>°|deg(?:rees?)?|d(?![a-z]))|
    (?P<min>'|min(?:utes?)?|m(?![a-z]))
    |(?P<sec>"|sec(?:onds?)?)|(?P<side>[NSEW](?![a-z]))|(?P<colon>:)|(?P<cut>[,;/])|(?P<space>\s+)""", re.X | re.I)
Token = tuple[str, str]


def _halves(tokens: list[Token]) -> tuple[list[Token], list[Token]] | None:
    """Cut the text into its two angles."""
    kinds = [k for k, _ in tokens]
    if "cut" in kinds:
        i = kinds.index("cut")
        return tokens[:i], tokens[i + 1:]
    sides = [i for i, k in enumerate(kinds) if k == "side"]
    if len(sides) == 2:
        i = sides[1] if sides[0] == 0 else sides[0] + 1
        return tokens[:i], tokens[i:]
    nums = [i for i, k in enumerate(kinds) if k == "num"]
    if sides or not nums or len(nums) % 2:
        return None
    i = nums[len(nums) // 2]
    return tokens[:i], tokens[i:]


def _angle(tokens: list[Token]) -> tuple[float, str, bool] | None:
    """Value, side letter, and whether it was written with minutes."""
    side = ""
    if tokens and tokens[0][0] == "side":
        side, tokens = tokens[0][1].upper(), tokens[1:]
    elif tokens and tokens[-1][0] == "side":
        side, tokens = tokens[-1][1].upper(), tokens[:-1]
    # a number, then its unit; a unit left out follows from the order
    parts: list[float] = []
    sign, order = 1.0, ("deg", "min", "sec")
    for i, (kind, text) in enumerate(tokens):
        if kind == "num":
            if len(parts) == 3 or (parts and (text[0] in "+-" or parts[-1] % 1)):
                return None
            if not parts and text[0] == "-":
                sign = -1.0
            parts.append(abs(float(text)))
        elif kind == "colon":
            if not parts or i + 1 == len(tokens) or tokens[i - 1][0] != "num":
                return None
        elif not parts or tokens[i - 1][0] != "num" or kind != order[len(parts) - 1]:
            return None
    if not parts or any(p >= 60 for p in parts[1:]) or (side and sign < 0):
        return None  # "-25 N" says two things at once
    value = sum(p / 60 ** i for i, p in enumerate(parts))
    return (-value if side in ("S", "W") else value * sign), side, len(parts) > 1


def written(text: str) -> Place | None:
    """Decimal degrees or degrees, minutes and seconds; the whole text must be the coordinates."""
    t = clean(text).strip("()[] ").rstrip(".")
    tokens: list[Token] = []
    at = 0
    while at < len(t):
        m = _TOKEN.match(t, at)
        if not m or not m.lastgroup:
            return None
        if m.lastgroup == "num" and at and t[at - 1] in "0123456789.":
            return None
        if m.lastgroup != "space":
            tokens.append((m.lastgroup, m[0]))
        at = m.end()
    cut = _halves(tokens)
    a, b = (_angle(cut[0]), _angle(cut[1])) if cut else (None, None)
    if not a or not b or bool(a[1]) != bool(b[1]):
        return None
    if a[1] in ("E", "W"):
        a, b = b, a
    if a[1] and (a[1] not in ("N", "S") or b[1] not in ("E", "W")):
        return None
    return _make(a[0], b[0], "point", "coordinates in degrees and minutes" if a[2] or b[2] else "decimal coordinates")


# ---------------------------------------------------------------- plus codes

ALPHABET = "23456789CFGHJMPQRVWX"
_STEPS = (20.0, 1.0, 0.05, 0.0025, 0.000125)
CODE = re.compile(rf"(?<![A-Z0-9+])([{ALPHABET}0]{{2,8}}\+[{ALPHABET}]{{0,7}})(?![A-Z0-9+])", re.I)


def _encode8(lat: float, lon: float) -> str:
    y, x = min(max(lat, -90.0), 89.9999) + 90, (lon + 180) % 360
    out = ""
    for step in _STEPS[:4]:
        i, j = int(y / step + 1e-9), int(x / step + 1e-9)
        out += ALPHABET[min(i, 19)] + ALPHABET[min(j, 19)]
        y, x = max(0.0, y - i * step), max(0.0, x - j * step)
    return out


def _decode(code: str) -> tuple[float, float, float, float]:
    """South-west corner and size of a full code."""
    digits = code.replace("+", "").rstrip("0")
    lat, lon, dy, dx = -90.0, -180.0, 20.0, 20.0
    for i in range(0, min(len(digits), 10), 2):
        dy = dx = _STEPS[i // 2]
        lat += ALPHABET.index(digits[i]) * dy
        lon += ALPHABET.index(digits[i + 1]) * dx
    for c in digits[10:]:
        dy, dx = dy / 5, dx / 4
        row, column = divmod(ALPHABET.index(c), 4)
        lat += row * dy
        lon += column * dx
    return lat, lon, dy, dx


def plus_code(text: str, near: tuple[float, float] | None = None) -> Place | None:
    """A full plus code, or a short one together with a place near it."""
    m = CODE.search(text)
    if not m:
        return None
    code = m[1].upper()
    head, tail = code.split("+")
    if len(head) % 2 or len(tail) == 1 or ("0" in head and (tail or not re.fullmatch(r"[^0]{2,6}0+", head)
                                                            or len(head) != 8)):
        return None
    how = f"plus code {code}"
    if len(head) < 8:
        if near is None:
            raise PlaceError(f"{code} is a short plus code: move the map near the right town first, "
                             "or paste the full code")
        full = _encode8(*near)[:8 - len(head)] + code
        size = {2: 20.0, 4: 1.0, 6: 0.05}[8 - len(head)]
        lat, lon, dy, dx = _decode(full)
        lat, lon = lat + dy / 2, lon + dx / 2
        if near[0] - lat > size / 2 and lat + size < 90:
            lat += size
        elif lat - near[0] > size / 2 and lat - size > -90:
            lat -= size
        if near[1] - lon > size / 2:
            lon += size
        elif lon - near[1] > size / 2:
            lon -= size
        lon = (lon + 180) % 360 - 180
        how += ", the one nearest to the middle of the map"
    else:
        if ALPHABET.index(head[0]) > 8 or ALPHABET.index(head[1]) > 17:
            return None
        lat, lon, dy, dx = _decode(code)
        lat, lon = lat + dy / 2, lon + dx / 2
    name = re.sub(r"^[\s,]+|[\s,]+$", "", text[:m.start()] + text[m.end():])
    return _make(lat, lon, "code", how, name=name, size_m=round(dy * 111_195, 1))


# ---------------------------------------------------------------- map addresses

def _named(value: str) -> tuple[Place | None, str]:
    """'25.1,51.2', 'loc:25.1,51.2(Label)', a plus code or a name."""
    v = clean(value)
    v = re.sub(r"^loc:\s*", "", v, flags=re.I)
    label = ""
    if m := re.search(r"\(([^()]*)\)\s*$", v):
        label, v = m[1].strip(), v[:m.start()].strip()
    v = re.sub(rf"^({NUM})\s+({NUM})$", r"\1,\2", v)
    p = written(v)
    if not p:
        try:
            p = plus_code(v)
        except PlaceError:
            p = None
    if p:
        p.name = label or p.name
    return p, "" if p else v


def is_short_link(text: str) -> bool:
    u = urlsplit(text.strip())
    host = (u.hostname or "").lower()
    return host in SHORT_HOSTS and (host != "goo.gl" or u.path.startswith("/maps")) and len(u.path) > 1


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_a: Any, **_k: Any) -> None:
        return None


def _location(url: str) -> str | None:
    """Where an address points to, without opening the target."""
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Trace desktop app)"})
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=15):  # noqa: S310 - https and Google only
            return None
    except urllib.error.HTTPError as exc:
        return exc.headers.get("Location") if 300 <= exc.code < 400 else None
    except (OSError, ValueError) as exc:
        raise PlaceError("The short link could not be opened. Check the internet connection.") from exc


def expand(url: str) -> str:
    """The full map address behind a short link. Only Google's own https addresses are asked."""
    for _ in range(5):
        u = urlsplit(url)
        if u.scheme != "https" or not (is_short_link(url) or is_google((u.hostname or "").lower())):
            break
        if not is_short_link(url):
            return url
        target = _location(url)
        if not target:
            break
        url = urljoin(url, target)
    raise PlaceError("This short link does not lead to a map address. Open it in a browser and copy the long address.")


def is_google(host: str) -> bool:
    return bool(re.fullmatch(r"(?:[a-z0-9-]+\.)*google(?:\.com?)?(?:\.[a-z]{2,3})?", host))


def from_url(url: str) -> list[Place]:
    """All places in a map address, the most exact one first."""
    u = urlsplit(url.strip())
    host = (u.hostname or "").lower()
    q = {k.lower(): v[0] for k, v in parse_qs(u.query).items()}
    if is_google(host) and "continue" in q and "/maps" in unquote(q["continue"]):
        return from_url(q["continue"])  # the cookie page in front of the map
    if host.endswith("openstreetmap.org"):
        return _osm(q, u.fragment)
    if not (is_google(host) or host.endswith(("apple.com", "bing.com"))):
        raise PlaceError("This is not a map address Trace can read")
    path = unquote_plus(u.path)
    whole = unquote(u.path + "?" + u.query)
    found: list[Place | None] = []
    name = ""

    if m := re.search(r"/place/([^/@]+)", path):
        p, name = _named(m[1])
        if p:
            p.how = f"place in the address ({p.how})"
        found.append(p)
    pins = re.findall(rf"!3d({NUM})!4d({NUM})", whole)
    # newest last: the address keeps the pins of nearby results in front of the chosen one
    for i, (a, b) in enumerate(pins, 1):
        chosen = i == len(pins)
        found.insert(0, _make(float(a), float(b), "point", "marked place in the address (!3d !4d)" if chosen else
                              "another place in the address (!3d !4d)", name=name if chosen else ""))
    stops = re.search(r"/dir/(.+)", path)
    if stops:
        parts = [s for s in stops[1].split("/") if s and not s.startswith(("@", "data=", "am="))]
        points = [_named(s)[0] for s in parts]
        for i, p in enumerate(points):
            if p:
                p.how = "start of the route" if i == 0 and len(points) > 1 else (
                    "end of the route" if i == len(points) - 1 else f"stop {i} of the route")
        found += reversed(points)
        found += [_make(float(b), float(a), "point", "stop of the route (!1d !2d)")
                  for a, b in re.findall(rf"!2m2!1d({NUM})!2d({NUM})", whole)][::-1]
    if m := re.search(r"/search/([^/@?]+)", path):
        p, _ = _named(m[1])
        if p:
            p.how = f"searched for ({p.how})"
        found.append(p)
    for key, how in (("destination", "end of the route"), ("daddr", "end of the route"), ("query", "searched for"),
                     ("q", "searched for"), ("viewpoint", "camera position"), ("cbll", "camera position"),
                     ("center", "middle of the map"), ("ll", "middle of the map"), ("sll", "middle of the map"),
                     ("origin", "start of the route"), ("saddr", "start of the route"), ("cp", "middle of the map")):
        if key not in q:
            continue
        p, text = _named(q[key].replace("~", ",") if key == "cp" else q[key])
        if p:
            p.how = f"{how} ({key}=)"
            p.kind = {"camera position": "camera", "middle of the map": "centre"}.get(how, p.kind)
            if p.kind == "camera" and re.fullmatch(NUM, q.get("heading", "")):
                p.heading = float(q["heading"]) % 360
        elif key in ("query", "q"):
            name = name or text
        found.append(p)
    if m := re.search(rf"!2d({NUM})!3d({NUM})", whole):  # embedded maps: length first
        found.append(_make(float(m[2]), float(m[1]), "centre", "middle of the map (!2d !3d)"))
    if m := re.search(rf"/@{PAIR}((?:,[^/,]+)*)", path):
        view = m[3]
        if ",3a" in view:
            h = re.search(rf",({NUM})h", view)
            found.append(_make(float(m[1]), float(m[2]), "camera", "camera position of Street View (@)",
                               heading=float(h[1]) % 360 if h else None))
        else:
            found.append(_make(float(m[1]), float(m[2]), "centre", "middle of the map (@), not a marked place",
                               name=name))
    order = {"point": 0, "code": 0, "camera": 1, "centre": 2}
    out: list[Place] = []
    for p in sorted((p for p in found if p), key=lambda p: order[p.kind]):
        if not any(abs(p.lat - o.lat) < 1e-7 and abs(p.lon - o.lon) < 1e-7 for o in out):
            out.append(p)
    if not out:
        raise PlaceError("This address has a name but no coordinates. Open it in a browser, wait until the map is "
                         "there, and copy the address again." if name else "No coordinates in this address")
    return out


def _osm(q: dict[str, str], fragment: str) -> list[Place]:
    out = []
    if "mlat" in q and "mlon" in q and re.fullmatch(NUM, q["mlat"]) and re.fullmatch(NUM, q["mlon"]):
        out.append(_make(float(q["mlat"]), float(q["mlon"]), "point", "marker in the address (mlat, mlon)"))
    if m := re.search(rf"map=[\d.]+/({NUM})/({NUM})", fragment):
        out.append(_make(float(m[1]), float(m[2]), "centre", "middle of the map (#map=), not a marked place"))
    good = [p for p in out if p]
    if not good:
        raise PlaceError("No coordinates in this address")
    return good


# ---------------------------------------------------------------- everything

def find(text: str, near: tuple[float, float] | None = None) -> list[Place]:
    text = text.strip()
    if not text:
        raise PlaceError("Paste coordinates, a map address or a plus code")
    if re.match(r"(?:https?://)?(?:[\w-]+\.)+[a-z]{2,}(?:/|\?|$)", text, re.I):
        if not text.lower().startswith("http"):
            text = "https://" + text
        if is_short_link(text):
            found = from_url(expand(re.sub(r"^http:", "https:", text, flags=re.I)))
            for p in found:
                p.how += ", from a short link opened at Google"
            return found
        return from_url(text)
    if text.lower().startswith("geo:"):
        text = re.split(r"[;?]", text[4:])[0]
    if one := written(text) or plus_code(text, near):
        return [one]
    nums = re.findall(r"[+-]?\d+(?:\.\d+)?", clean(text))
    if len(nums) == 2 and (abs(float(nums[0])) > 90 or abs(float(nums[1])) > 180):
        raise PlaceError("Latitude must be between -90 and 90 and longitude between -180 and 180. "
                         "Latitude comes first.")
    problem = "No place found. Paste coordinates like 25.2854, 51.5310, a map address or a plus code, or type a name."
    raise (JustWords if any(c.isalpha() for c in text) else PlaceError)(problem)


# ---------------------------------------------------------------- names

GEOCODER = "https://nominatim.openstreetmap.org/search"
_asking = threading.Lock()
_asked_at = 0.0
_answers: dict[str, list[dict[str, Any]]] = {}


def _ask(url: str) -> list[dict[str, Any]]:
    """The public server allows one question a second and wants answers to be kept."""
    global _asked_at
    with _asking:
        if url not in _answers:
            time.sleep(max(0.0, _asked_at + 1 - time.monotonic()))
            req = urllib.request.Request(url, headers={"User-Agent": "Trace desktop app"})
            try:
                with urllib.request.urlopen(req, timeout=15) as r:  # noqa: S310 - fixed https address or the test server
                    answer = json.loads(r.read(2_000_000))
            except (OSError, http.client.HTTPException, ValueError) as exc:
                raise PlaceError("OpenStreetMap could not be asked for this name. Check the internet connection, or "
                                 "paste coordinates or a map address.") from exc
            finally:
                _asked_at = time.monotonic()
            if len(_answers) > 200:
                _answers.clear()
            _answers[url] = answer if isinstance(answer, list) else []
        return _answers[url]


def by_name(name: str, near: tuple[float, float] | None = None) -> list[Place]:
    """Places with this name at OpenStreetMap, the ones around ``near`` first when several fit."""
    q: dict[str, Any] = {"q": " ".join(name.split())[:200], "format": "jsonv2", "limit": 8, "accept-language": "en"}
    if near:  # rounded, so the answer can be kept and the server does not learn the exact view
        y, x0 = round(near[0]), round(near[1])
        q["viewbox"] = f"{max(-180, x0 - 2)},{min(90, y + 2)},{min(180, x0 + 2)},{max(-90, y - 2)}"
    out = []
    for x in _ask(f"{os.environ.get('TRACE_GEOCODER_URL') or GEOCODER}?{urlencode(q)}"):
        try:
            lat, lon = float(x["lat"]), float(x["lon"])
            south, north, west, east = (float(v) for v in x["boundingbox"])
        except (KeyError, TypeError, ValueError):
            continue
        whole = str(x.get("display_name") or name)
        kind = str(x.get("type") or "").replace("_", " ")
        about = kind.capitalize() + ": " if kind and kind != "yes" else ""
        place = _make(lat, lon, "name", f"{about}{whole}. Found by name at OpenStreetMap",
                      name=str(x.get("name") or whole.split(",")[0])[:200],
                      size_m=round(max(north - south, abs(east - west)) * 111_320, 1) or None)
        if place:
            out.append(place)
    if not out:
        raise PlaceError(f"OpenStreetMap knows no place called “{q['q']}”. Try fewer words, the city, or the name in "
                         "the local language.")
    return out
