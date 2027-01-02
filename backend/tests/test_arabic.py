"""Arabic (Phase 12): the server's own sentences, the reports and the bar in the browser."""

from __future__ import annotations

import ast
import json
import os
import re
from pathlib import Path

import pytest
from conftest import wait_job
from test_phase10_acceptance import everything, make, stuff  # noqa: F401 - stuff is a fixture

from app.core import arabic, config

APP = Path(arabic.__file__).parents[1]
ARABIC = re.compile("[\u0600-\u06ff]")
SPOKEN = ("services/full_report.py", "services/practice_writeup.py", "services/audio_export.py",
          "services/terrain_export.py", "services/report.py", "desktop.py")
SAME = {"frequency_hz", "time_s", "RMS", "SHA-256", "Trace", "#", "ExifTool", "FFmpeg"}  # the same in every language


def _strings(node: ast.AST) -> list[str]:
    return [n.value for n in ast.walk(node) if isinstance(n, ast.Constant) and isinstance(n.value, str)]


def _spoken(path: Path) -> set[str]:
    """Texts given to t("…"), the names in lists of facts, and the heads of tables."""
    out: set[str] = set()
    for n in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(n, ast.List) and len(n.elts) == 2 and isinstance(n.elts[0], ast.Constant):
            out.add(str(n.elts[0].value))  # ["Name", value] in a list of facts
        if not isinstance(n, ast.Call):
            continue
        name = ast.unparse(n.func)
        if name in ("t", "o.t", "Words()", "fact") and n.args:
            first = n.args[0]
            parts = [first.body, first.orelse] if isinstance(first, ast.IfExp) else [first]
            out |= {p.value for p in parts if isinstance(p, ast.Constant) and isinstance(p.value, str)}
        if name == "map" and ast.unparse(n.args[0]) == "t":
            out |= set(_strings(n.args[1]))
        if name == "o.text" and len(n.args) > 1 and isinstance(n.args[1], ast.Constant):
            out.add(str(n.args[1].value))
        if name == "o.table" and isinstance(n.args[0], ast.Tuple):
            out |= set(_strings(n.args[0].elts[0]))
    return {s for s in out if re.search("[A-Za-z]", s)} - SAME


@pytest.fixture
def in_arabic():
    config.change_settings(language="ar")
    yield
    config.change_settings(language="en")


def test_every_sentence_of_a_report_is_translated():
    from app.services import audio_lab, browser, full_report, practice, practice_writeup

    texts = arabic._book()["texts"] | arabic._book()["own"]
    want = set().union(*(_spoken(APP / f) for f in SPOKEN)) | set(browser.BAR_WORDS) | set(full_report.WHAT.values())
    want |= {v[0] for v in audio_lab.OPS.values()} | {"none (original sound)", "you", "hand", "a guess"}
    want |= {*practice.KINDS.values(), *practice_writeup.SURE.values(), *practice_writeup.STATUS.values()}
    assert len(want) > 150
    assert sorted(want - set(texts)) == []
    for word in {*full_report.KINDS.values(), "item", "video"}:
        assert word in arabic._book()["plurals"], word


def test_every_word_of_look_up_is_translated():
    """Labels, sentences and errors of the sources. Names of services stay as they are."""
    from app.services.lookup.hub import KIND_NAMES
    from app.services.lookup.sources import SOURCES

    known = arabic._book()["texts"] | arabic._book()["own"]
    want = set(KIND_NAMES.values()) | {x for s in SOURCES for x in (s.about, s.sends)}
    for path in [*(APP / "services" / "lookup").glob("*.py"), APP / "api" / "lookup.py"]:
        for n in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not isinstance(n, ast.Call):
                continue
            name = ast.unparse(n.func)
            parts = [k.value for k in n.keywords if k.arg == "say"]
            if n.args and (name == "Fact" or (name.endswith("Error") and name != "OSError")):
                parts.append(n.args[0])
            if name == "HTTPException" and len(n.args) > 1:
                parts.append(n.args[1])
            for p in parts:
                for x in [p.body, p.orelse] if isinstance(p, ast.IfExp) else [p]:
                    if isinstance(x, ast.Constant) and re.search("[a-z]", str(x.value)):
                        want.add(str(x.value))
                    if isinstance(x, ast.JoinedStr):
                        said = [str(v.value) if isinstance(v, ast.Constant) else "{}" for v in x.values]
                        want.add("".join(said).replace("{}", "{0}", 1).replace("{}", "{1}", 1))
    assert len(want) > 200
    assert sorted(want - set(known)) == []


def test_blanks_are_the_same_in_both_languages():
    for key, text in (arabic._book()["texts"] | arabic._book()["own"]).items():
        assert set(arabic.HOLE.findall(key)) == set(arabic.HOLE.findall(text)), key
    for forms in arabic._book()["plurals"].values():
        assert len(forms) == 5


def test_words_and_counts():
    ar, en = arabic.Words("ar"), arabic.Words("en")
    assert en("{0} of {1}", 1, 3) == "1 of 3" and en.count(1, "item") == "1 item" and en.count(2, "item") == "2 items"
    assert [ar.count(n, "file") for n in (0, 1, 2, 3, 11, 100)] == ["0 ملف", "ملف واحد", "ملفان", "3 ملفات", "11 ملفاً",
                                                                    "100 ملف"]
    said = ar("{0}, frame {1}", "photo (1).jpg", 4)
    assert ARABIC.search(said) and "\u2066photo (1).jpg\u2069" in said
    assert ar.known("holiday in Rome.jpg") == "holiday in Rome.jpg"
    assert ARABIC.search(ar.known("Saved page not found"))
    assert en.known("Saved page not found") == "Saved page not found"


def test_how_a_place_was_found():
    ar, en = arabic.Words("ar"), arabic.Words("en")
    for how in ("Placed by hand on the map", "moved by hand", "position in the file (GPS)", "stop 2 of the route",
                "marked place in the address (!3d !4d)", "searched for (decimal coordinates)", "plus code 7H3Q+VX",
                "decimal coordinates, from a short link opened at Google", "Location stored in a.jpg (EXIF)",
                "City: Paris, France. Found by name at OpenStreetMap",
                "Found by what stands together: School, Police station (OpenStreetMap)"):
        assert en.way(how) == how
        rest = re.sub("\u2066[^\u2069]*\u2069|OpenStreetMap|Google|GPS|Plus Code", "", ar.way(how))
        assert ARABIC.search(rest) and not re.search("[A-Za-z]", rest), ar.way(how)
    assert ar.way("") == "" and ar.known(", files") == ", files"


def test_every_kind_of_place_has_its_name():
    from app.services import nearby

    words = {*arabic._book()["texts"], *arabic._book()["own"]}
    assert sorted({v[0] for v in nearby.THINGS.values()} - words) == []


def test_language_is_a_setting(client):
    assert client.get("/api/system/settings").json()["values"]["language"] == "en"
    assert client.put("/api/system/settings", json={"language": "xx"}).status_code == 400
    assert client.put("/api/system/settings", json={"language": "ar"}).status_code == 200
    assert client.get("/api/system/settings").json()["values"]["language"] == "ar"
    assert client.put("/api/system/settings", json={"language": "en"}).status_code == 200


def test_the_bar_gets_its_words(in_arabic):
    from app.services import browser

    first = browser.bar_script().split("\n", 1)[0]
    words = json.loads(first.removeprefix("globalThis.traceWords = ").removesuffix(";"))
    assert ARABIC.search(words["Save page"])
    config.change_settings(language="en")
    assert browser.bar_script().startswith("globalThis.traceWords = {};")


def _latin(text: str) -> list[str]:
    """English sentences left in a document: three or more small Latin words in a row."""
    return re.findall(r"(?<![\w/.])[A-Z]?[a-z]{2,} [a-z]{2,} [a-z]{2,}(?: [a-z]+)*", text)


def test_a_whole_report_is_in_arabic(client, stuff, in_arabic):  # noqa: F811
    everything(client, stuff)
    job = make(client, title="الميناء", scope="أي ميناء هذا؟")
    assert job["status"] == "done", job
    files = {f["name"].rsplit(".", 1)[-1]: f for f in job["result"]["files"][:2]}
    text = client.get(files["md"]["url"]).text
    assert text.startswith('<div dir="rtl">') and text.rstrip().endswith("</div>")
    for want in ("## الخط الزمني", "## سجل النشاط", "الطريقة", "كل الملفات"):
        assert want in text, want
    if keep := os.environ.get("TRACE_KEEP_REPORT"):
        for kind, f in files.items():
            (Path(keep) / f"arabic.{kind}").write_bytes(client.get(f["url"]).content)
    assert client.get(files["pdf"]["url"]).content.startswith(b"%PDF")
    assert _latin(re.sub(r"Hello \*there\*|Sun (day|times|places)", "", text)) == []
    wait_job(client, client.post("/api/analysis/run", json={}).json())
    summary = client.get("/api/analysis/files/summary.md").text
    assert "ملخص التحليل" in summary and _latin(summary) == []


def test_every_tool_has_its_words(client):
    """Names, descriptions and hints of the tools in the viewer and the Audio Lab."""
    words = json.loads((APP / "core" / "arabic.json").read_text(encoding="utf-8"))
    known = {*words["own"], *words["texts"]}
    missing: set[str] = set()

    def look(v: object, named: bool = False) -> None:
        if isinstance(v, dict):
            for k, x in v.items():
                look(x, k in {"label", "description", "hint", "method"})
        elif isinstance(v, list):
            for x in v:
                look(x, named)
        elif named and isinstance(v, str) and re.search("[A-Za-z]{3}", v) and " ".join(v.split()) not in known:
            missing.add(v)

    look(client.get("/api/viewer/ops").json())
    look(client.get("/api/audio/schema").json())
    assert not missing
