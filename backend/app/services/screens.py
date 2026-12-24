"""Which phone, tablet or watch makes screenshots of exactly this size (SPEC §20).

The table holds the size of a screenshot, upright, in pixels. It was put together in December 2026 from makers'
specification pages, Apple's list of screenshot sizes and Wikipedia. A trailing ``*`` marks a size known from only one
place or worked out, and ``~`` marks a size the phone makes only when its display is set to larger text and icons.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import cache
from typing import Any

TABLE = """
[iPhone]
640x960: 4, 4s
640x1136: 5, 5c, 5s, SE (1st); ~6*, 6s*, 7*, 8, SE (2nd), SE (3rd)*
750x1334: 6, 6s, 7, 8, SE (2nd), SE (3rd)
1125x2001: ~6 Plus*, 6s Plus*, 7 Plus*, 8 Plus
1242x2208: 6 Plus, 6s Plus, 7 Plus, 8 Plus
828x1792: XR, 11
750x1624: ~XR, 11
1125x2436: X, XS, 11 Pro, 12 mini, 13 mini; ~XS Max, 11 Pro Max, 12 Pro Max, 13 Pro Max, 14 Plus*, 14 Pro Max*, \
15 Plus*, 15 Pro Max*, 16 Plus*, 16 Pro Max*, 17 Pro Max*, Air*
960x2079: ~X, XS, 11 Pro, 12 mini, 12, 12 Pro, 13 mini, 13, 13 Pro, 14*, 14 Pro*, 15*, 15 Pro*, 16*, 16 Pro*, 16e*, \
17*, 17 Pro*, 17e*
1242x2688: XS Max, 11 Pro Max
1170x2532: 12, 12 Pro, 13, 13 Pro, 14, 16e, 17e
1284x2778: 12 Pro Max, 13 Pro Max, 14 Plus
1179x2556: 14 Pro, 15, 15 Pro, 16
1290x2796: 14 Pro Max, 15 Plus, 15 Pro Max, 16 Plus
1206x2622: 16 Pro, 17, 17 Pro, 18 Pro
1320x2868: 16 Pro Max, 17 Pro Max, 18 Pro Max
1260x2736: Air
1398x2034: Duo (outer screen)
2007x2853: Duo (inner screen)*
[iPad]
768x1024: 1, 2, mini 1
1536x2048: 3, 4, 5, 6, Air 1, Air 2, mini 2, mini 3, mini 4, mini 5, Pro 9.7
1620x2160: 7, 8, 9
1668x2224: Pro 10.5, Air 3
1640x2360: 10, A16, Air 4, Air 5, Air 11 (M2 to M4)
1488x2266: mini 6, mini A17 Pro
1512x2316: mini A20 Pro
1668x2388: Pro 11 (1st to 4th)
1668x2420: Pro 11 (M4, M5)
2048x2732: Pro 12.9 (all), Air 13 (M2 to M4)
2064x2752: Pro 13 (M4, M5)
[Apple Watch]
272x340: 38 mm Series 0 to 3*
312x390: 42 mm Series 0 to 3
324x394: 40 mm Series 4 to 6, 40 mm SE
368x448: 44 mm Series 4 to 6, 44 mm SE
352x430: 41 mm Series 7 to 9
396x484: 45 mm Series 7 to 9
374x446: 42 mm Series 10 to 12
416x496: 46 mm Series 10 to 12
410x502: Ultra, Ultra 2
422x514: Ultra 3, Ultra 4
[Samsung Galaxy]
1440x2960: S8, S8+, S9, S9+, Note8, Note9
1080x2220: S8*, S8+*, S9*, S9+*, Note8*, Note9*
1080x2280: S10e, Note10, S10*, S10+*, S10 5G*, Note10+*
1440x3040: S10, S10+, S10 5G, Note10+
1080x2400: S10 Lite, Note10 Lite, Note20, S20 FE, S21, S21+, S20*, S20+*, S20 Ultra*, S21 Ultra*, A31*, A32*, A33*, \
A51*, A52*, A53*, A70*, A71*, A72*
1440x3200: S20, S20+, S20 Ultra, S21 Ultra
1080x2316: Note20 Ultra*, S22 Ultra*, S23 Ultra*
1440x3088: Note20 Ultra, S22 Ultra, S23 Ultra
1080x2340: S21 FE, S22, S22+, S23, S23+, S23 FE*, S24, S24+, S24 Ultra, S24 FE, S25, S25 FE, S25+*, S25 Ultra*, \
S25 Edge*, S26, S26 FE, S26+*, S26 Ultra*, A15*, A16*, A17, A24*, A25*, A26, A34*, A35*, A36*, A37, A50*, A54*, \
A55*, A56*, A57
1440x3120: S24+, S24 Ultra, S25+, S25 Ultra, S25 Edge, S26+, S26 Ultra
1080x2408: A13*, A14, A22 5G*, A23*
720x1520: A10*
720x1560: A20*
720x1600: A02s*, A03*, A04*, A05*, A06*, A07*, A12
1536x2152: Fold (inner screen)*
1768x2208: Z Fold2 (inner screen)*, Z Fold3 (inner screen)
1812x2176: Z Fold4 (inner screen)*, Z Fold5 (inner screen)
1856x2160: Z Fold6 (inner screen)
1968x2184: Z Fold7 (inner screen)
1848x2448: Z Fold8 (inner screen)
2256x2504: Z Fold8 Ultra (inner screen)
1584x2160: Z TriFold (inner screen)
1080x2636: Z Flip*, Z Flip 5G*
1080x2640: Z Flip3*, Z Flip4, Z Flip5, Z Flip6
1080x2520: Z Flip7, Z Flip8, Z Fold7 (cover screen)*, Z Fold8 Ultra (cover screen), Z TriFold (cover screen)*
720x1680: Fold (cover screen)*
816x2260: Z Fold2 (cover screen)*
832x2268: Z Fold3 (cover screen)*
904x2316: Z Fold4 (cover screen)*, Z Fold5 (cover screen)*
968x2376: Z Fold6 (cover screen)*
1248x1972: Z Fold8 (cover screen)
1048x948: Z Flip7 (cover screen)*, Z Flip8 (cover screen)
720x748: Z Flip5 (cover screen)*, Z Flip6 (cover screen)*
[Google Pixel]
1080x1920: 2
1440x2880: 2 XL
1080x2160: 3, 3a XL
1440x2960: 3 XL
1080x2220: 3a
1080x2280: 4
1440x3040: 4 XL
1080x2340: 4a, 4a 5G, 5, 6 Pro*, 7 Pro*
1080x2400: 5a, 6, 6a, 7, 7a, 8, 8a
1440x3120: 6 Pro, 7 Pro
1008x2244: 8 Pro*, 9 Pro XL, 10 Pro XL*, 11 Pro XL*
1344x2992: 8 Pro, 9 Pro XL, 10 Pro XL, 11 Pro XL
960x2142: 9 Pro, 10 Pro*, 11 Pro*
1280x2856: 9 Pro, 10 Pro, 11 Pro
1080x2424: 9, 9a, 10, 10a, 11, 9 Pro Fold (cover screen)
1080x2092: Fold (cover screen)
1840x2208: Fold (inner screen)
2076x2152: 9 Pro Fold (inner screen), 10 Pro Fold (inner screen), 11 Pro Fold (inner screen)
1080x2364: 10 Pro Fold (cover screen)
1080x2342: 11 Pro Fold (cover screen)
[Xiaomi and Redmi]
1080x2340: Redmi Note 15 4G
1080x2392: Redmi Note 15 5G
1080x2400: Redmi Note 10*, Redmi Note 11*, Redmi Note 12*, Redmi Note 13*, Redmi Note 14 Pro 4G, Xiaomi 13*
1200x2608: Xiaomi 17 Ultra
1200x2670: Xiaomi 14, Xiaomi 15
1220x2656: Xiaomi 17 Pro*
1220x2712: Redmi Note 13 Pro+*, Redmi Note 14 Pro 5G, Redmi Note 14 Pro+
1280x2772: Redmi Note 15 Pro
1440x3200: Xiaomi 13 Pro*, Xiaomi 14 Ultra*, Xiaomi 15 Ultra*
[OnePlus]
1080x2280: 6*
1080x2340: 6T*, 7*
1080x2400: 7T*, 8*, 9*, Nord*
1440x3120: 7 Pro*, 7T Pro*
1440x3168: 8 Pro, 12, 13
1080x2376: 8 Pro*, 12*, 13*
1440x3216: 9 Pro, 10 Pro*, 11*
1080x2412: 9 Pro*, 10 Pro*, 11*
1240x2772: Nord 4
1272x2772: 15
[Huawei]
1080x2160: Mate 10 Pro*
1080x2240: P20 Pro*
1080x2244: P20*, Mate 20*
1080x2340: P30*, P30 Pro*, P40*
1440x3120: Mate 20 Pro*
1176x2400: Mate 30 Pro*
1200x2640: P40 Pro*
1224x2700: P50*
1228x2700: P50 Pro*
1220x2700: P60*, P60 Pro
1344x2772: Mate 40 Pro*
1260x2720: Mate 60 Pro*
1316x2832: Mate 70 Pro
1280x2832: Mate 80, Mate 80 Pro
1256x2760: Pura 80
1276x2848: Pura 80 Pro, Pura 80 Ultra
"""
# sizes that cameras, videos and computer screens make all the time
EVERYDAY = {(1080, 1920), (768, 1024), (1536, 2048), (720, 1600), (1080, 2160), (640, 960)}
METHOD = "Exact picture size compared with a table of screenshot sizes made in December 2026"


@dataclass(frozen=True)
class Device:
    maker: str
    name: str
    sure: bool  # False: known from one place only, or worked out
    zoomed: bool


@cache
def table() -> dict[tuple[int, int], list[Device]]:
    out: dict[tuple[int, int], list[Device]] = {}
    maker = ""
    for line in filter(None, TABLE.splitlines()):
        if line[0] == "[":
            maker = line[1:-1]
            continue
        size, names = line.split(": ", 1)
        w, h = (int(v) for v in size.split("x"))
        for part in names.split("; "):
            zoomed = part.startswith("~")
            # a comma inside brackets belongs to the name
            for n in re.split(r", (?![^(]*\))", part.lstrip("~")):
                out.setdefault((w, h), []).append(Device(maker, n.rstrip("*"), not n.endswith("*"), zoomed))
    return out


def match(width: int | None, height: int | None, md: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """The devices that fit, or None when the size is not in the table or a camera took the picture.

    ``md``: ``make``/``model`` (camera), ``comment`` (what the file says about itself), ``name`` (of the file).
    """
    md = md or {}
    if not width or not height or md.get("make") or md.get("model"):
        return None
    found = table().get((width, height))
    sideways = False
    if not found:
        found, sideways = table().get((height, width)), True
    if not found:
        return None
    says_so = "screenshot" in str(md.get("comment") or "").lower()
    named = "screenshot" in str(md.get("name") or "").lower()
    makers = {d.maker for d in found}
    apple = makers <= {"iPhone", "iPad", "Apple Watch"}
    key = (height, width) if sideways else (width, height)
    if sideways and key in EVERYDAY and not apple:
        return None  # the size of a computer screen or a video far more often than of a phone held sideways
    why = []
    if says_so:
        why.append("The file itself says it is a screenshot.")
    elif named:
        why.append("The file name says it is a screenshot, but computers use that word too.")
    if key in EVERYDAY:
        why.append("Many cameras, videos and computers make pictures of this size too.")
    if not apple:
        why.append("Android phones share a small number of screen sizes, so other models fit as well.")
    if sideways:
        why.append("Held sideways.")
    if key in EVERYDAY:
        level = "low"
    elif apple:
        level = "high"
    else:
        level = "medium" if says_so or len(makers) == 1 else "low"
    groups: dict[tuple[str, bool], list[Device]] = {}
    for d in found:
        groups.setdefault((d.maker, d.zoomed), []).append(d)
    return {"confidence": level, "why": why, "method": METHOD, "says_so": says_so,
            "groups": [{"maker": m, "zoomed": z, "names": [d.name for d in ds if d.sure],
                        "unsure": [d.name for d in ds if not d.sure]}
                       for (m, z), ds in groups.items()]}
