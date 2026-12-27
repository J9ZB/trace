"""Phase 13: the language of a few words, and lists that take several values."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from test_phase11_acceptance import bring, files  # noqa: F401  (a fixture)

from app.services import tongues


@pytest.mark.parametrize(("text", "code"), [
    ("Uwaga! Teren prywatny, wstęp surowo wzbroniony", "pl"),
    ("Betreten der Baustelle verboten, Eltern haften für ihre Kinder", "de"),
    ("ห้ามจอดรถบริเวณนี้", "th"),
    ("Απαγορεύεται η είσοδος στους μη έχοντες εργασία", "el"),
    ("ممنوع الوقوف أمام المدخل", "ar"),
    ("PROIBIDO ESTACIONAR EM FRENTE AO PORTÃO DA GARAGEM", "pt"),
])
def test_language_of_a_sign(client: TestClient, text: str, code: str) -> None:
    r = client.post("/api/where/language", json={"text": text})
    assert r.status_code == 200, r.text
    got = r.json()
    assert got["languages"][0]["code"] == code
    assert sum(x["share"] for x in got["languages"]) <= 1.001


def test_short_text_says_so_and_no_text_is_refused(client: TestClient) -> None:
    assert client.post("/api/where/language", json={"text": "Exit"}).json()["short"] is True
    r = client.post("/api/where/language", json={"text": "12 34 !"})
    assert r.status_code == 400 and "at least one word" in r.json()["detail"]


def test_addresses_and_numbers_do_not_decide() -> None:
    plain = tongues.guess("Zimmer frei mit Frühstück")
    mixed = tongues.guess("https://www.example.com/rooms Zimmer frei mit Frühstück 0043 660")
    assert mixed[0][0] == plain[0][0] == "de"


def test_library_takes_several_kinds(client: TestClient, open_case: dict, files) -> None:  # type: ignore[no-untyped-def]  # noqa: F811
    bring(client, files / "turn_1.jpg", files / "pan.mp4")
    names = lambda kind: {i["original_name"] for i in client.get(f"/api/evidence?kind={kind}").json()["items"]}  # noqa: E731
    assert names("image,video") == {"turn_1.jpg", "pan.mp4"}
    assert names("image") == {"turn_1.jpg"}
    assert names("audio,document") == set()


def test_objects_of_several_labels(client: TestClient, open_case: dict, files, monkeypatch) -> None:  # type: ignore[no-untyped-def]  # noqa: F811
    from app.core.case import current_case
    from app.models import Detection

    a, b = bring(client, files / "turn_1.jpg", files / "turn_2.jpg")
    ctx = current_case()
    assert ctx is not None
    with ctx.session() as s:
        for eid, label in ((a, "car"), (a, "dog"), (b, "car")):
            s.add(Detection(evidence_id=eid, label=label, confidence=0.9, x=0, y=0, w=0.5, h=0.5, model="test"))
        s.commit()
    ids = lambda q: {i["evidence_id"] for i in client.get(f"/api/objects/items?{q}").json()["items"]}  # noqa: E731
    assert ids("label=car,dog") == {a, b}
    assert ids("label=car,dog&every=true") == {a}
    assert ids("label=dog") == {a}
