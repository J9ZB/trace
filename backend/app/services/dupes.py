"""Duplicate clustering.

Methods (each cluster says which one found it):
- pixels:          images whose decoded pixels are identical although the files differ (e.g. re-saved
                   with different metadata). Byte-identical files never get this far: import rejects them.
- phash:           images whose 64-bit perceptual hashes are within `threshold` bits (Hamming).
- video_keyframes: videos where ≥ 60 % of the shorter video's sampled frames have a match (pHash within
                   threshold) in the other video.
Distances are reported against the cluster's reference member (largest resolution).
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any

import numpy as np
from sqlmodel import col, delete, select

from app.core.case import CaseContext
from app.models import DuplicateGroup, DuplicateMember, Evidence, Metadata, PHash

VIDEO_MATCH_FRACTION = 0.6


def _popcount(x: np.ndarray) -> np.ndarray:
    return np.bitwise_count(x)


class _UF:
    def __init__(self, n: int) -> None:
        self.p = list(range(n))

    def find(self, a: int) -> int:
        while self.p[a] != a:
            self.p[a] = self.p[self.p[a]]
            a = self.p[a]
        return a

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.p[max(ra, rb)] = min(ra, rb)


def _pairs_within(hashes: np.ndarray, threshold: int, block: int = 1024) -> list[tuple[int, int]]:
    """All index pairs i<j with Hamming(hashes[i], hashes[j]) <= threshold, vectorised in blocks."""
    n = hashes.size
    out: list[tuple[int, int]] = []
    for s in range(0, n, block):
        a = hashes[s:s + block]
        d = _popcount(a[:, None] ^ hashes[None, :])
        ii, jj = np.nonzero(d <= threshold)
        for i, j in zip(ii + s, jj, strict=True):
            if i < j:
                out.append((int(i), int(j)))
    return out


def compute(ctx: CaseContext, threshold: int = 8) -> dict[str, Any]:
    with ctx.session() as s:
        rows = s.exec(select(PHash, Evidence.kind).join(Evidence, col(Evidence.id) == col(PHash.evidence_id))
                      .order_by(col(PHash.evidence_id), col(PHash.frame_index))).all()
        metas = {m.evidence_id: m for m in s.exec(select(Metadata))}
        evs = {e.id: e for e in s.exec(select(Evidence))}

    def area(eid: int) -> int:
        m = metas.get(eid)
        return (m.width or 0) * (m.height or 0) if m else 0

    clusters: list[dict[str, Any]] = []

    # --- pixel-identical images
    by_pixels: dict[str, list[int]] = defaultdict(list)
    for eid, m in metas.items():
        ev = evs.get(eid)
        if m.pixel_sha256 and ev and ev.kind == "image":
            by_pixels[m.pixel_sha256].append(eid)
    # Images whose pixels are identical are reported once (here); only one of each such group
    # goes on to pHash clustering, so the same pair is not listed again at distance 0.
    pixel_twins: set[int] = set()
    for ids in by_pixels.values():
        if len(ids) > 1:
            ref = max(ids, key=lambda e: (area(e), -e))
            pixel_twins.update(e for e in ids if e != ref)
            clusters.append({"method": "pixels", "threshold": 0, "reference_id": ref,
                             "members": [{"evidence_id": e, "distance": 0} for e in sorted(ids)]})

    # --- images by pHash
    img_ids: list[int] = []
    img_hash: list[str] = []
    vid_frames: dict[int, list[str]] = defaultdict(list)
    for ph, kind in rows:
        if kind == "image" and ph.frame_index == 0 and ph.evidence_id not in pixel_twins:
            img_ids.append(ph.evidence_id)
            img_hash.append(ph.phash)
        elif kind == "video":
            vid_frames[ph.evidence_id].append(ph.phash)

    if len(img_ids) > 1:
        arr = np.array([int(h, 16) for h in img_hash], dtype=np.uint64)
        uf = _UF(len(img_ids))
        for i, j in _pairs_within(arr, threshold):
            uf.union(i, j)
        groups: dict[int, list[int]] = defaultdict(list)
        for i in range(len(img_ids)):
            groups[uf.find(i)].append(i)
        for idxs in groups.values():
            if len(idxs) < 2:
                continue
            ref_i = max(idxs, key=lambda i: (area(img_ids[i]), -img_ids[i]))
            members: list[dict[str, Any]] = []
            for i in sorted(idxs, key=lambda i: img_ids[i]):
                d = int(_popcount(np.array([arr[i] ^ arr[ref_i]], dtype=np.uint64))[0])
                members.append({"evidence_id": img_ids[i], "distance": d})
            clusters.append({"method": "phash", "threshold": threshold, "reference_id": img_ids[ref_i],
                             "members": members})

    # --- videos by sampled keyframes
    vids = [v for v, fr in vid_frames.items() if fr]
    if len(vids) > 1:
        arrs = {v: np.array([int(h, 16) for h in vid_frames[v]], dtype=np.uint64) for v in vids}
        uf = _UF(len(vids))
        pair_score: dict[tuple[int, int], float] = {}
        for a in range(len(vids)):
            for b in range(a + 1, len(vids)):
                A, B = arrs[vids[a]], arrs[vids[b]]
                short, long_ = (A, B) if A.size <= B.size else (B, A)
                dmin = _popcount(short[:, None] ^ long_[None, :]).min(axis=1)
                frac = float((dmin <= threshold).mean())
                if frac >= VIDEO_MATCH_FRACTION:
                    uf.union(a, b)
                    pair_score[(vids[a], vids[b])] = pair_score[(vids[b], vids[a])] = frac
        vgroups: dict[int, list[int]] = defaultdict(list)
        for i in range(len(vids)):
            vgroups[uf.find(i)].append(vids[i])
        for ids in vgroups.values():
            if len(ids) < 2:
                continue
            ref = max(ids, key=lambda e: (area(e), -e))
            vmembers: list[dict[str, Any]] = [{"evidence_id": e, "distance": 0.0 if e == ref else
                        round(1 - pair_score.get((e, ref), 0.0), 3),
                        "match_fraction": 1.0 if e == ref else pair_score.get((e, ref))} for e in sorted(ids)]
            clusters.append({"method": "video_keyframes", "threshold": threshold, "reference_id": ref,
                             "min_match_fraction": VIDEO_MATCH_FRACTION, "members": vmembers})

    return {"threshold": threshold, "clusters": clusters,
            "counts": {m: sum(1 for c in clusters if c["method"] == m)
                       for m in ("pixels", "phash", "video_keyframes")}}


def persist(ctx: CaseContext, result: dict[str, Any]) -> int:
    """Replace stored duplicate groups with this result (done on every analysis run)."""
    with ctx.session() as s:
        s.exec(delete(DuplicateMember))  # type: ignore[call-overload]
        s.exec(delete(DuplicateGroup))  # type: ignore[call-overload]
        for c in result["clusters"]:
            g = DuplicateGroup(method=c["method"], threshold=c["threshold"])
            s.add(g)
            s.flush()
            for m in c["members"]:
                s.add(DuplicateMember(group_id=g.id or 0, evidence_id=m["evidence_id"], distance=m["distance"]))
        s.commit()
    return len(result["clusters"])


def group_index(ctx: CaseContext) -> dict[int, list[str]]:
    """evidence_id -> list of 'method#group_id' labels from the stored groups."""
    out: dict[int, list[str]] = defaultdict(list)
    with ctx.session() as s:
        for m, g in s.exec(select(DuplicateMember, DuplicateGroup)
                           .join(DuplicateGroup, col(DuplicateGroup.id) == col(DuplicateMember.group_id))):
            out[m.evidence_id].append(f"{g.method}#{g.id}")
    return out
