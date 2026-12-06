"""Full-text search across OCR text, post text, notes and captured page text (SPEC §8), plus regex entities.

The SQLite FTS5 table ``search_fts`` is a cache rebuilt from the tables whenever their text changes (the
signature is a hash of every document), so it never disagrees with the tables. Text is normalised before it is
indexed and before it is queried: case-folded, Latin accents removed, and for Arabic the short vowels and
tatweel removed and letter variants unified (أ إ آ ٱ → ا, ى → ي, ة → ه, ؤ → و, ئ → ي), so a search for
"مدرسة" finds "مدرسه" and "Café" finds "cafe". Snippets are cut from the original text, not the normalised copy.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

from sqlalchemy import text as sql
from sqlmodel import col, select

from app.core.case import CaseContext
from app.models import Account, Capture, Evidence, OcrResult, Post, PostMedia, TimelineEvent, utcnow_iso

KINDS = ("ocr", "post", "note", "capture")
_AR_MAP = str.maketrans({"أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي", "ة": "ه", "ؤ": "و", "ئ": "ي",
                         **{chr(0x0660 + i): str(i) for i in range(10)},  # Arabic-Indic digits
                         **{chr(0x06F0 + i): str(i) for i in range(10)}})
_DROP = re.compile(r"[ً-ٰٟـؐ-ؚۖ-ۭ]")  # harakat, tatweel, Quranic marks
WORD = re.compile(r"\w+", re.UNICODE)


def _norm_char(ch: str) -> str:
    if _DROP.match(ch):
        return ""
    d = unicodedata.normalize("NFKD", ch)
    d = "".join(c for c in d if not unicodedata.combining(c) or "؀" <= c <= "ۿ")
    d = _DROP.sub("", d)
    return d.translate(_AR_MAP).casefold()


def normalize(text: str) -> str:
    return "".join(_norm_char(c) for c in text)


def _normalize_mapped(text: str) -> tuple[str, list[int]]:
    """Normalised text plus, for each normalised character, the index of the original character it came from."""
    out: list[str] = []
    idx: list[int] = []
    for i, ch in enumerate(text):
        n = _norm_char(ch)
        out.append(n)
        idx.extend([i] * len(n))
    return "".join(out), idx


# ------------------------------------------------------------------ documents


class _TextOnly(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag: str, attrs: Any) -> None:
        if tag in ("script", "style", "noscript", "template"):
            self._skip += 1

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style", "noscript", "template") and self._skip:
            self._skip -= 1

    def handle_data(self, data: str) -> None:
        if not self._skip and data.strip():
            self.parts.append(data.strip())


_html_cache: dict[str, str] = {}


def html_text(path: Path, sha: str) -> str:
    if sha not in _html_cache:
        try:
            raw = path.read_bytes()[:5_000_000].decode("utf-8", errors="replace")
        except OSError:
            return ""
        p = _TextOnly()
        p.feed(raw)
        _html_cache[sha] = re.sub(r"\s+", " ", " ".join(p.parts))[:300_000]
    return _html_cache[sha]


def documents(ctx: CaseContext) -> list[dict[str, Any]]:
    """Every searchable text in the case, one dict per document."""
    docs: list[dict[str, Any]] = []
    with ctx.session() as s:
        evs = {e.id: e for e in s.exec(select(Evidence)).all()}
        for r in s.exec(select(OcrResult).order_by(col(OcrResult.id))).all():
            ev = evs.get(r.evidence_id)
            docs.append({"key": f"ocr:{r.id}", "kind": "ocr", "ref": r.id,
                         "title": ev.original_name if ev else "", "body": r.text})
        for p in s.exec(select(Post).order_by(col(Post.id))).all():
            if p.text or p.title:
                docs.append({"key": f"post:{p.id}", "kind": "post", "ref": p.id, "title": p.title,
                             "body": p.text})
            if p.notes:
                docs.append({"key": f"note:post:{p.id}", "kind": "note", "ref": p.id,
                             "title": p.title or "Post", "body": p.notes})
        for e in evs.values():
            if e.notes:
                docs.append({"key": f"note:ev:{e.id}", "kind": "note", "ref": e.id, "title": e.original_name,
                             "body": e.notes})
        for a in s.exec(select(Account)).all():
            if a.notes:
                docs.append({"key": f"note:acct:{a.id}", "kind": "note", "ref": a.id, "title": f"@{a.handle}",
                             "body": a.notes})
        for t in s.exec(select(TimelineEvent).where(TimelineEvent.kind == "note")).all():
            if t.title or t.description:
                docs.append({"key": f"note:tl:{t.id}", "kind": "note", "ref": t.id, "title": t.title,
                             "body": t.description})
        for c in s.exec(select(Capture).order_by(col(Capture.id))).all():
            roles = json.loads(c.evidence_ids_json or "{}")
            html_ev = evs.get(roles.get("html")) if isinstance(roles.get("html"), int) else None
            body = html_text(ctx.root / html_ev.stored_path, html_ev.sha256) if html_ev else ""
            docs.append({"key": f"capture:{c.id}", "kind": "capture", "ref": c.id, "title": c.title or c.url,
                         "body": f"{c.final_url or c.url}\n{body}".strip()})
            if c.notes:
                docs.append({"key": f"note:cap:{c.id}", "kind": "note", "ref": c.id, "title": c.title or c.url,
                             "body": c.notes})
    return docs


def ensure_index(ctx: CaseContext) -> dict[str, Any]:
    docs = documents(ctx)
    h = hashlib.sha256()
    for d in docs:
        h.update(f"{d['key']}\x1f{d['title']}\x1f{d['body']}\x1e".encode())
    sig = h.hexdigest()
    with ctx.engine.begin() as conn:
        row = conn.execute(sql("SELECT signature, docs, built_at FROM searchstate WHERE id = 1")).first()
        if row and row[0] == sig:
            return {"docs": row[1], "built_at": row[2], "rebuilt": False}
        conn.execute(sql("DELETE FROM search_fts"))
        if docs:
            conn.execute(
                sql("INSERT INTO search_fts (doc_key, kind, ref_id, title, body) VALUES (:k, :kind, :r, :t, :b)"),
                [{"k": d["key"], "kind": d["kind"], "r": d["ref"], "t": normalize(d["title"]),
                  "b": normalize(d["body"])} for d in docs],
            )
        now = utcnow_iso()
        conn.execute(sql("INSERT OR REPLACE INTO searchstate (id, signature, docs, built_at) VALUES (1, :s, :n, :t)"),
                     {"s": sig, "n": len(docs), "t": now})
    return {"docs": len(docs), "built_at": now, "rebuilt": True}


# ------------------------------------------------------------------ query


def parse_query(q: str) -> tuple[str, list[str]]:
    """User text → (FTS5 MATCH expression, normalised terms). Quoted text is a phrase; other words match as
    prefixes ("schoo" finds "school"). All parts must match."""
    parts: list[str] = []
    terms: list[str] = []
    for m in re.finditer(r'"([^"]+)"|(\S+)', q):
        if m.group(1):
            words = WORD.findall(normalize(m.group(1)))
            if words:
                parts.append('"' + " ".join(words) + '"')
                terms.append(" ".join(words))
        else:
            for w in WORD.findall(normalize(m.group(2))):
                parts.append(f'"{w}"*')
                terms.append(w)
    return " AND ".join(parts), terms


def snippet(text: str, terms: list[str], width: int = 90) -> list[dict[str, Any]]:
    """Segments [{text, hit}] around the first match, cut from the original text."""
    norm, idx = _normalize_mapped(text)
    spans: list[tuple[int, int]] = []
    for t in terms:
        pat = re.compile(r"(?<!\w)" + r"\W+".join(re.escape(w) for w in t.split()), re.UNICODE)
        for m in pat.finditer(norm):
            # a prefix term extends to the end of the word it starts
            end = m.end()
            while end < len(norm) and (norm[end].isalnum() or norm[end] == "_") and " " not in t:
                end += 1
            if m.start() < len(idx):
                spans.append((idx[m.start()], idx[min(end, len(idx)) - 1] + 1))
    spans.sort()
    merged: list[tuple[int, int]] = []
    for a, b in spans:
        if merged and a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(b, merged[-1][1]))
        else:
            merged.append((a, b))
    if not merged:
        return [{"text": text[: width * 2] + ("…" if len(text) > width * 2 else ""), "hit": False}]
    start = max(0, merged[0][0] - width)
    end = min(len(text), merged[0][1] + width)
    while start > 0 and not text[start - 1].isspace() and merged[0][0] - start < width + 20:
        start -= 1
    segs: list[dict[str, Any]] = []
    pos = start
    for a, b in merged:
        if a >= end:
            break
        if a > pos:
            segs.append({"text": text[pos:a], "hit": False})
        segs.append({"text": text[a:b], "hit": True})
        pos = b
    if pos < end:
        segs.append({"text": text[pos:end], "hit": False})
    if start > 0:
        segs.insert(0, {"text": "…", "hit": False})
    if end < len(text):
        segs.append({"text": "…", "hit": False})
    for sg in segs:
        sg["text"] = re.sub(r"\s+", " ", sg["text"])
    return segs


def _term_hit(word: str, terms: list[str]) -> bool:
    """Does an OCR word (which may hold several tokens, e.g. "www.example.com") match a search term?"""
    parts = WORD.findall(normalize(word))
    return any(p.startswith(t) or (" " in t and p in t.split()) for p in parts for t in terms)


def search(ctx: CaseContext, q: str, kinds: list[str] | None = None, limit: int = 100) -> dict[str, Any]:
    state = ensure_index(ctx)
    match, terms = parse_query(q)
    if not match:
        return {"query": q, "terms": [], "results": [], "total": 0, "index": state}
    params: dict[str, Any] = {"m": match, "lim": limit}
    where = ""
    if kinds:
        where = " AND kind IN (" + ",".join(f":k{i}" for i in range(len(kinds))) + ")"
        params.update({f"k{i}": k for i, k in enumerate(kinds)})
    with ctx.engine.connect() as conn:
        try:
            rows = conn.execute(sql(
                "SELECT doc_key, kind, ref_id, bm25(search_fts, 2.0, 1.0) AS rank FROM search_fts "
                f"WHERE search_fts MATCH :m{where} ORDER BY rank LIMIT :lim"), params).all()
            total = conn.execute(sql(f"SELECT count(*) FROM search_fts WHERE search_fts MATCH :m{where}"),
                                 params).scalar() or 0
        except Exception as exc:  # noqa: BLE001 - malformed FTS syntax from odd input
            return {"query": q, "terms": terms, "results": [], "total": 0, "index": state, "error": str(exc)}
    docs = {d["key"]: d for d in documents(ctx)} if rows else {}
    results = [_result(ctx, docs[r[0]], terms, float(r[3])) for r in rows if r[0] in docs]
    return {"query": q, "terms": terms, "results": results, "total": int(total), "index": state}


def _result(ctx: CaseContext, d: dict[str, Any], terms: list[str], rank: float) -> dict[str, Any]:
    out: dict[str, Any] = {"key": d["key"], "kind": d["kind"], "title": d["title"], "rank": round(rank, 4),
                           "snippet": snippet(d["body"], terms) if d["body"] else [],
                           "title_snippet": snippet(d["title"], terms) if d["title"] else []}
    with ctx.session() as s:
        if d["kind"] == "ocr":
            r = s.get(OcrResult, d["ref"])
            if r:
                boxes = json.loads(r.boxes_json)
                for b in boxes:
                    b["hit"] = _term_hit(b["text"], terms)
                out.update(evidence_id=r.evidence_id, frame_index=r.frame_index, frame_ms=r.frame_ms,
                           confidence=r.confidence, lang=r.lang, width=r.width, height=r.height, boxes=boxes,
                           indicator=True, method=f"Tesseract OCR ({r.lang}), mean word confidence {r.confidence}")
        elif d["key"].startswith("post:") or d["key"].startswith("note:post:"):
            pm = s.exec(select(PostMedia).where(PostMedia.post_id == d["ref"], col(PostMedia.evidence_id).is_not(None))
                        .order_by(col(PostMedia.position))).first()
            p = s.get(Post, d["ref"])
            out.update(post_id=d["ref"], evidence_id=pm.evidence_id if pm else None,
                       platform=p.platform if p else "", posted_at_utc=p.posted_at_utc if p else None)
        elif d["key"].startswith("note:ev:"):
            out.update(evidence_id=d["ref"])
        elif d["key"].startswith("capture:") or d["key"].startswith("note:cap:"):
            c = s.get(Capture, d["ref"])
            roles = json.loads(c.evidence_ids_json or "{}") if c else {}
            out.update(capture_id=d["ref"], url=c.url if c else "",
                       evidence_id=roles.get("png") if isinstance(roles.get("png"), int) else None)
        elif d["key"].startswith("note:acct:"):
            out.update(account_id=d["ref"])
        elif d["key"].startswith("note:tl:"):
            out.update(timeline_event_id=d["ref"])
    return out


# ------------------------------------------------------------------ entities

ENTITY_PATTERNS: dict[str, tuple[re.Pattern[str], str]] = {
    "url": (re.compile(r"\b(?:https?://|www\.)[^\s<>\"'()\[\]{}]+", re.I), "URLs"),
    "email": (re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b"), "Emails"),
    "phone": (re.compile(r"(?<![\w+])\+?\d[\d ().-]{6,}\d(?!\w)"), "Phone numbers"),
    "handle": (re.compile(r"(?<![\w@.])@[A-Za-z0-9_][A-Za-z0-9_.]{1,29}(?<!\.)"), "@handles"),
    "hashtag": (re.compile(r"(?<![\w#&])#\w*[^\W\d_]\w*", re.UNICODE), "#hashtags"),
    "plate": (re.compile(r"(?<![\w-])(?:[A-Z]{1,3}[ -]?\d{1,4}(?:[ -]?[A-Z]{1,3})?|\d{1,4}[ -]?[A-Z]{1,3})(?![\w-])"),
              "Plate-like strings"),
}
PLATE_NOTE = ("Indicator: regex pattern of 1–3 capital letters and 1–4 digits (either order). Matches many "
              "things that are not number plates; check each one.")


def _clean(kind: str, value: str) -> str | None:
    v = value.strip().rstrip(".,;:!?…")
    if kind == "phone":
        digits = re.sub(r"\D", "", v)
        if not 8 <= len(digits) <= 15 or re.fullmatch(r"(19|20)\d{2}[-.]\d{2}[-.]\d{2}.*", v):
            return None
    if kind == "plate" and (len(re.sub(r"\W", "", v)) < 4 or not re.search(r"\d", v)
                            or not re.search(r"[A-Z]", v)):
        return None
    if kind in ("handle", "hashtag", "email"):
        v = v.lower() if kind != "hashtag" else v
    return v


def entities(ctx: CaseContext) -> dict[str, Any]:
    docs = documents(ctx)
    found: dict[str, dict[str, dict[str, Any]]] = {k: {} for k in ENTITY_PATTERNS}
    for d in docs:
        text = f"{d['title']}\n{d['body']}".translate(_AR_MAP)
        seen: set[tuple[str, str]] = set()
        emails = {m.group(0).lower() for m in ENTITY_PATTERNS["email"][0].finditer(text)}
        for kind, (pat, _label) in ENTITY_PATTERNS.items():
            for m in pat.finditer(text):
                v = _clean(kind, m.group(0))
                if not v or (kind == "handle" and any(v[1:] in e for e in emails)):
                    continue
                if (kind, v) in seen:
                    continue
                seen.add((kind, v))
                e = found[kind].setdefault(v, {"value": v, "count": 0, "docs": []})
                e["count"] += 1
                if len(e["docs"]) < 20:
                    e["docs"].append(d["key"])
    out = {k: {"label": ENTITY_PATTERNS[k][1],
               "items": sorted(found[k].values(), key=lambda e: (-e["count"], e["value"]))[:200]}
           for k in ENTITY_PATTERNS}
    out["plate"]["note"] = PLATE_NOTE
    return {"entities": out, "documents": len(docs),
            "method": "Regular expressions over OCR text, post text, notes and captured page text"}


def tag_cloud(ctx: CaseContext) -> dict[str, Any]:
    """Hashtags and mentions from posts (export fields plus the post text), counted once per post."""
    tags: Counter[str] = Counter()
    mentions: Counter[str] = Counter()
    with ctx.session() as s:
        posts = s.exec(select(Post)).all()
    for p in posts:
        t = {h.lstrip("#") for h in json.loads(p.hashtags_json or "[]") if isinstance(h, str)}
        t |= {m.group(0)[1:] for m in ENTITY_PATTERNS["hashtag"][0].finditer(p.text or "")}
        mm = {h.lstrip("@").lower() for h in json.loads(p.mentions_json or "[]") if isinstance(h, str)}
        mm |= {m.group(0)[1:].lower() for m in ENTITY_PATTERNS["handle"][0].finditer(p.text or "")}
        tags.update({x for x in t if x})
        mentions.update({x for x in mm if x})
    return {"hashtags": [{"value": k, "count": v} for k, v in tags.most_common(150)],
            "mentions": [{"value": k, "count": v} for k, v in mentions.most_common(150)], "posts": len(posts)}
