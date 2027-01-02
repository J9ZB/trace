"""Phase 16: the Look up page. Every source is read from made-up answers on a server on this PC."""

from __future__ import annotations

import io
import json
import socket
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import cv2
import numpy as np
import pytest
from conftest import make_fixtures, wait_job
from fastapi.testclient import TestClient

from app.core.arabic import Words
from app.services.lookup import codes, detect, grid, hub, mail, net, offline, sources, usernames
from app.services.lookup.facts import Fact

GOOD = {  # kind → a target every source of that kind knows on the test server
    "email": ["dana@sample-market.test"], "domain": ["sample-market.test"], "link": ["https://sample-market.test/old"],
    "ip": ["93.184.216.34"], "name": ["Sample Market"], "vat": ["IE6388047V"], "aircraft": ["A9C-FG"],
    "ship": ["9074729"], "vin": ["1HGCM82633A004352"], "hash": ["d41d8cd98f00b204e9800998ecf8427e"],
    "mac": ["00:1A:11:33:44:55"], "cve": ["CVE-2021-44228"], "place": ["48.858400, 2.294500"],
    "wallet": ["1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa", "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
               "DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L", "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg"]}
EVERY = [(s.id, k, t) for k, ts in GOOD.items() for t in ts for s in sources.for_kind(k, t)]


@pytest.fixture
def web(monkeypatch: pytest.MonkeyPatch) -> Iterator[Any]:
    server = make_fixtures.terrain_server()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("TRACE_LOOKUP_URL", f"http://127.0.0.1:{server.server_port}/lookup")
    yield server
    server.shutdown()
    server.server_close()


def look(client: TestClient, kind: str, text: str, **more: Any) -> dict[str, Any]:
    r = client.post("/api/lookup", json={"kind": kind, "text": text, **more})
    assert r.status_code == 200, r.text
    wait_job(client, {"id": r.json()["job"]})
    return client.get(f"/api/lookup/{r.json()['id']}").json()


# ---------------------------------------------------------------- what is it

@pytest.mark.parametrize(("text", "kind"), [
    ("dana@sample-market.test", "email"), ("https://www.youtube.com/watch?v=2VTSKeAqNsY", "link"),
    ("traceosint.app", "domain"), ("8.8.8.8", "ip"), ("2606:4700:4700::1111", "ip"), ("+973 1712 3456", "phone"),
    ("N628TS", "aircraft"), ("IMO 9074729", "ship"), ("1HGCM82633A004352", "vin"),
    ("GB82 WEST 1234 5698 7654 32", "iban"),
    ("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa", "wallet"), ("d41d8cd98f00b204e9800998ecf8427e", "hash"),
    ("25.2854, 51.5310", "place"), ("00:1A:11:33:44:55", "mac"), ("cve-2021-44228", "cve"),
    ("@some_body", "username"), ("Linus Torvalds", "name"),
])
def test_every_kind_is_recognised(client: TestClient, text: str, kind: str) -> None:
    got = client.post("/api/lookup/detect", json={"text": text}).json()
    assert got and got[0]["kind"] == kind


def test_wrong_check_digits_are_said(client: TestClient) -> None:
    def problem(kind: str, text: str) -> str:
        r = client.post("/api/lookup/options", json={"kind": kind, "text": text})
        return r.json()["problem"] or json.dumps(r.json()["facts"]) if r.status_code == 200 else r.json()["detail"]

    assert "warn" not in problem("iban", "GB82WEST12345698765432")
    for kind, text in (("iban", "GB82WEST12345698765433"), ("vin", "1HGCM82643A004352"),
                       ("hash", "d41d8cd98f00b204e98009")):
        said = problem(kind, text)
        assert said and ("warn" in said or '"label"' not in said), (kind, said)


# ---------------------------------------------------------------- the sources

def test_every_source_is_tested() -> None:
    assert {e[0] for e in EVERY} == set(sources.BY_ID)


@pytest.mark.parametrize(("source", "kind", "target"), EVERY)
def test_a_source_is_read(web: Any, source: str, kind: str, target: str) -> None:
    ask = net.Ask()
    facts = sources.BY_ID[source].run(ask, "a@sample-drop.test" if source == "disposable" else target)
    assert facts and all(f.label and (f.text or f.say or f.country) for f in facts)
    assert all(not f.url or f.url.startswith("http") for f in facts)
    assert all(f.look in ("", *detect.KINDS) and bool(f.look) == bool(f.target) for f in facts)
    assert len(ask.sha256()) == 64
    for f in facts:  # what can be looked up next is accepted
        if f.look:
            assert detect.check(f.look, f.target).kind == f.look


@pytest.mark.parametrize(("source", "kind", "target"), EVERY)
@pytest.mark.parametrize("trouble", [503, 429, 403, "offline", "rubbish", "empty"])
def test_trouble_is_never_nothing_found(
        monkeypatch: pytest.MonkeyPatch, source: str, kind: str, target: str, trouble: Any) -> None:
    def fetch(url: str, **_k: Any) -> net.Reply:
        if trouble == "offline":
            raise net.AskError("The connection failed")
        if isinstance(trouble, int):
            return net.Reply(trouble, url, {}, b"")
        return net.Reply(200, url, {}, b'{"unexpected": [1]}' if trouble == "rubbish" else b"")

    if source == "site" and trouble in ("rubbish", "empty"):
        pytest.skip("any text is a page")
    monkeypatch.setattr(net, "fetch", fetch)
    got = hub._ask(sources.BY_ID[source], target, hub.JobContext(hub.manager, hub.Job(id="x", type="x")))
    assert got and got[0]["status"] == "failed" and got[0]["problem"], got


def test_nothing_found_is_said(client: TestClient, open_case: dict, web: Any) -> None:
    got = look(client, "email", "nobody@other-place.test", sources=["breaches"])
    assert [(s["status"], s["problem"]) for s in got["sources"]] == [("nothing", "")]


# ---------------------------------------------------------------- addresses that point inside

def test_private_addresses_are_refused() -> None:
    with pytest.raises(net.PrivateAddress):
        net.fetch("http://127.0.0.1:9/", public_only=True)
    for bad in ("10.0.0.1", "192.168.1.1", "169.254.169.254", "::1", "::ffff:10.0.0.1", "100.64.0.1", "0.0.0.0",
                "224.0.0.1"):
        assert not net.is_public(bad), bad
    with pytest.raises(net.AskError):
        net.fetch("file:///C:/Windows/win.ini")


def test_a_redirect_into_the_home_network_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # name fixed by the base class
            asked.append(self.path)
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{self.server.server_address[1]}/secret")
            self.end_headers()

        def log_message(self, *_a: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    real, connect = net.resolve, net.socket.create_connection
    monkeypatch.setattr(net, "resolve", lambda h, p: ["93.184.216.34"] if h == "outside.test" else real(h, p))
    monkeypatch.setattr(net.socket, "create_connection",
                        lambda a, *r, **k: connect(("127.0.0.1", a[1]) if a[0] == "93.184.216.34" else a, *r, **k))
    with pytest.raises(net.PrivateAddress):
        net.fetch(f"http://outside.test:{server.server_address[1]}/start", public_only=True)
    assert asked == ["/start"]
    server.shutdown()
    server.server_close()


# ---------------------------------------------------------------- usernames

def test_username_needs_code_and_text(client: TestClient, open_case: dict, web: Any) -> None:
    got = look(client, "username", "samplename", sources=[])["username"]
    assert [(f["name"], f["url"]) for f in got["found"]] == [("CodeTown", "https://codetown.test/@samplename")]
    assert [f["name"] for f in got["unsure"]] == ["Refuses"]  # refused is not the same as no page
    assert (got["asked"], got["no"], got["blocked"], got["left_out"]) == (3, 1, 1, 1)
    asked = "".join(web.asked)
    assert "guarded.test" not in asked and "hearts.test" not in asked
    assert not list((hub.folder(_ctx(), 1)).glob("*"))  # no page of anybody is kept
    more = look(client, "username", "samplename", sources=[], extra=["dating"])["username"]
    assert {f["name"] for f in more["found"]} == {"CodeTown", "Hearts"}


def _ctx() -> Any:
    from app.core.case import current_case

    ctx = current_case()
    assert ctx is not None
    return ctx


def test_variants_keep_the_name_recognisable() -> None:
    got = usernames.variants("dana.sample99")
    assert got and "dana.sample99" not in got and len(got) == len(set(got))


# ---------------------------------------------------------------- what stays in the project

def test_lookup_lands_in_the_project(client: TestClient, open_case: dict, web: Any) -> None:
    got = look(client, "email", "dana@sample-market.test", sources=["gravatar", "github_mail"])
    assert got["status"] == "done" and [s["status"] for s in got["sources"]] == ["found", "found"]
    raw = got["sources"][0]["files"][0]
    body = (hub.folder(_ctx(), got["id"]) / raw["file"]).read_bytes()
    import hashlib

    assert hashlib.sha256(body).hexdigest() == raw["sha256"] == got["sources"][0]["sha256"]
    r = client.get(f"/api/lookup/{got['id']}/raw/{raw['file']}")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/plain")
    assert client.get(f"/api/lookup/{got['id']}/raw/..%5C..%5Ccase.db").status_code == 404
    log = client.get("/api/log").json()
    rows = [x for x in (log["items"] if isinstance(log, dict) else log) if x["action"].startswith("lookup.")]
    assert {x["action"] for x in rows} == {"lookup.start", "lookup.finish"}
    assert raw["sha256"] in json.dumps(rows) and "SHA-256 of the address" in json.dumps(rows)
    assert [(h["target"], h["answers"]) for h in client.get("/api/lookup").json()] == [("dana@sample-market.test", 2)]

    pin = client.post("/api/pins", json={"kind": "lookup", "ref_id": got["id"]})
    assert pin.status_code == 200, pin.text
    saved = client.post(f"/api/lookup/{got['id']}/save")
    assert saved.status_code == 200, saved.text
    item = client.get(f"/api/evidence/{saved.json()['id']}").json()
    assert len(item["sha256"]) == 64 and item["original_name"].endswith(".txt")
    text = next(_ctx().originals.rglob("*.txt")).read_text(encoding="utf-8")
    assert "dana-sample" in text and raw["sha256"] in text

    assert client.delete(f"/api/lookup/{got['id']}").status_code == 200
    assert client.get(f"/api/lookup/{got['id']}").status_code == 404 and not hub.folder(_ctx(), got["id"]).exists()


def test_report_with_a_pinned_lookup(client: TestClient, open_case: dict, web: Any) -> None:
    from app.services import full_report, pins

    got = look(client, "domain", "sample-market.test", sources=["rdap"])
    client.post("/api/pins", json={"kind": "lookup", "ref_id": got["id"]})
    assert full_report.BLOCKS.keys() == pins.TABLES.keys()
    row = hub.get(_ctx(), got["id"])
    from app.core.arabic import Words

    told = dict(hub.told(row, Words()))
    assert "Sample Registrar" in "\n".join(told["Domain register (RDAP) (data.iana.org)"])


def test_lookup_can_be_stopped_and_survives_a_restart(
        client: TestClient, open_case: dict, web: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    inside, go = threading.Event(), threading.Event()

    def slow(ask: net.Ask, t: str) -> list[Any]:
        inside.set()
        go.wait(10)
        ask.stop()
        return []

    s = sources.BY_ID["rdap"]
    monkeypatch.setattr(sources, "SOURCES", [sources.Source(
        s.id, s.name, s.host, s.kinds, s.about, s.sends, slow), sources.BY_ID["site_leaks"]])
    r = client.post("/api/lookup", json={"kind": "domain", "text": "sample-market.test"}).json()
    assert inside.wait(5)
    assert client.get(f"/api/lookup/{r['id']}").json()["status"] == "running"
    assert client.delete(f"/api/lookup/{r['id']}").status_code == 400  # not while it runs
    assert client.post(f"/api/lookup/{r['id']}/stop").json() == {"stopped": True}
    go.set()
    wait_job(client, {"id": r["job"]})
    got = client.get(f"/api/lookup/{r['id']}").json()
    assert got["status"] == "stopped" and got["sources"][0]["status"] == "skipped"

    from app.models import Lookup

    with _ctx().session() as db:  # as Trace leaves it when it is closed in the middle
        db.add(Lookup(kind="domain", target="sample-market.test", results_json=json.dumps(
            {"sources": [{"id": "dns", "service": "DNS", "host": "x", "status": "asking"}]})))
        db.commit()
    got = client.get("/api/lookup/2").json()
    assert got["status"] == "stopped" and got["sources"][0]["status"] == "skipped"


def test_nothing_goes_out_before_the_start(client: TestClient, open_case: dict, web: Any) -> None:
    client.post("/api/lookup/detect", json={"text": "dana@sample-market.test"})
    got = client.post("/api/lookup/options", json={"kind": "email", "text": "dana@sample-market.test"}).json()
    assert web.asked == [] and all(s["sends"] and s["about"] for s in got["sources"])
    got = client.post("/api/lookup/options", json={"kind": "domain", "text": "a-b.test"}).json()
    off = {s["id"] for s in got["sources"] if not s["on"]}
    assert off == {"lookalikes"}
    assert client.post("/api/lookup", json={"kind": "name", "text": "Sample Market", "sources": []}).status_code == 400
    for private in ("192.168.1.10", "10.1.1.1"):
        assert client.post("/api/lookup/options", json={"kind": "ip", "text": private}).json()["sources"] == []


# ---------------------------------------------------------------- tools on this PC

@pytest.mark.parametrize(("text", "lat", "lon"), [
    ("48.8584, 2.2945", 48.8584, 2.2945), ("48°51'30.2\"N 2°17'40.2\"E", 48.85839, 2.2945),
    ("31U DQ 48251 11932", 48.8582, 2.2945), ("33.8568 S 151.2153 E", -33.8568, 151.2153),
])
def test_coordinates_in_every_form(client: TestClient, text: str, lat: float, lon: float) -> None:
    got = tuple(float(x) for x in detect.check("place", text).target.split(","))
    assert got == (pytest.approx(lat, abs=2e-4), pytest.approx(lon, abs=2e-4))
    r = client.post("/api/lookup/tools/coordinates", json={"text": text})
    assert r.status_code == 200 and r.json()
    assert client.post("/api/lookup/tools/coordinates", json={"text": "hello"}).status_code == 400


def test_mgrs_of_a_known_place() -> None:
    assert grid.from_text("31U DQ 48251 11932") == (pytest.approx(48.8582, abs=1e-4), pytest.approx(2.2945, abs=1e-4))
    assert grid.mgrs(48.8584, 2.2945).replace(" ", "").startswith("31UDQ4825")


def test_decode_and_hashes(client: TestClient) -> None:
    got = client.post("/api/lookup/tools/decode", json={"text": "aGVsbG8gd29ybGQ="}).json()
    assert "hello world" in json.dumps(got["decoded"])
    assert "2024-" in json.dumps(client.post("/api/lookup/tools/decode", json={"text": "1704067200"}).json()["times"])
    assert "5d41402abc4b2a76b9719d911017c592" in client.post("/api/lookup/tools/hashes", json={"text": "hello"}).text


def test_mail_headers(client: TestClient) -> None:
    raw = ("Received: from mail.sample.test (mail.sample.test [93.184.216.34]) by mx.other.test;"
           " Mon, 6 Jan 2025 10:00:00 +0000\nFrom: Dana <dana@sample-market.test>\nTo: a@other.test\nSubject: Hi\n"
           "Date: Mon, 6 Jan 2025 09:59:00 +0000\n\nbody")
    r = client.post("/api/lookup/tools/mail", json={"text": raw})
    assert r.status_code == 200 and "93.184.216.34" in r.text and "dana@sample-market.test" in r.text
    assert client.post("/api/lookup/tools/mail", json={"text": "just words"}).status_code == 400
    with pytest.raises(mail.MailError):
        mail.read("")


def test_possible_addresses(client: TestClient) -> None:
    who = {"person": "Dana Sample", "domain": "sample-market.test"}
    got = client.post("/api/lookup/tools/addresses", json=who).json()
    assert {"dana.sample@sample-market.test", "dsample@sample-market.test"} <= set(got)
    assert client.post("/api/lookup/tools/addresses", json={"person": "Dana", "domain": "no domain"}).status_code == 400


@pytest.mark.parametrize("change", ["plain", "small", "turned", "pale"])
def test_qr_code_in_a_picture(client: TestClient, change: str) -> None:
    text = "https://sample-market.test/menu"
    code = cv2.copyMakeBorder(cv2.QRCodeEncoder.create().encode(text), 4, 4, 4, 4, cv2.BORDER_CONSTANT, value=255)
    k = 4 if change == "small" else 10
    code = cv2.resize(code, None, fx=k, fy=k, interpolation=cv2.INTER_NEAREST)
    page = np.full((600, 800, 3), 200, np.uint8)
    page[50:50 + code.shape[0], 60:60 + code.shape[1]] = code[..., None]
    if change == "turned":
        turn = cv2.getRotationMatrix2D((220, 210), 20, 1)
        page = cv2.warpAffine(page, turn, (800, 600), borderValue=(200, 200, 200))
    if change == "pale":
        page = (150 + page.astype(float) * 0.2).astype(np.uint8)
    png = cv2.imencode(".png", page)[1].tobytes()
    r = client.post("/api/lookup/tools/codes/upload", files={"file": ("a.png", io.BytesIO(png), "image/png")})
    assert r.status_code == 200, r.text
    assert [(x["type"], x["text"]) for x in r.json()] == [("QR code", text)]
    assert r.json()[0]["guesses"][0]["kind"] == "link"


def test_picture_without_a_code(client: TestClient) -> None:
    assert codes.read(cv2.imencode(".png", np.full((200, 200, 3), 90, np.uint8))[1].tobytes()) == []
    r = client.post("/api/lookup/tools/codes/upload", files={"file": ("a.png", b"no picture", "image/png")})
    assert r.status_code == 400


def test_post_times_hide_in_the_number() -> None:
    assert offline.post_time("https://x.com/a/status/1212092628029698048")[0].startswith("2019-12-31")  # type: ignore[index]


# ---------------------------------------------------------------- what a review found

def _dripping(monkeypatch: pytest.MonkeyPatch, pieces: int, wait: float) -> tuple[str, Any]:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # name fixed by the base class
            self.send_response(200)
            self.end_headers()
            try:
                for _ in range(pieces):
                    self.wfile.write(b"x")
                    self.wfile.flush()
                    time.sleep(wait)
            except OSError:
                pass

        def log_message(self, *_a: Any) -> None:
            pass

    monkeypatch.delenv("TRACE_LOOKUP_URL", raising=False)
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_address[1]}/", server


def test_a_dripping_server_cannot_hold_a_look_up(monkeypatch: pytest.MonkeyPatch) -> None:
    url, server = _dripping(monkeypatch, 200, 0.05)
    t = time.monotonic()
    with pytest.raises(net.AskError, match="No answer in time"):
        net.fetch(url, timeout=0.25)
    assert time.monotonic() - t < 4

    class Stop(Exception):
        pass

    def stop() -> None:
        raise Stop

    with pytest.raises(Stop):
        net.fetch(url, stop=stop)
    server.shutdown()
    server.server_close()


def test_a_short_answer_is_not_a_whole_one(monkeypatch: pytest.MonkeyPatch) -> None:
    with socket.create_server(("127.0.0.1", 0)) as s:
        def serve() -> None:
            c, _ = s.accept()
            with c:
                c.recv(4096)
                c.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nonly this")

        threading.Thread(target=serve, daemon=True).start()
        monkeypatch.delenv("TRACE_LOOKUP_URL", raising=False)
        with pytest.raises(net.AskError):
            net.fetch(f"http://127.0.0.1:{s.getsockname()[1]}/", timeout=3)


def test_404_of_a_moved_service_is_no_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(net, "fetch", lambda url, **_k: net.Reply(404, url, {}, b""))
    for s, target in (("digitraffic", "230000000"), ("disposable", "a@b.test"), ("site_leaks", "sample-market.test"),
                      ("wikidata", "Dana")):
        with pytest.raises(net.AskError):
            sources.BY_ID[s].run(net.Ask(), target)
    with pytest.raises(net.Nothing):
        sources.BY_ID["breaches"].run(net.Ask(), "a@b.test")


def test_stopped_username_keeps_what_it_found(
        client: TestClient, open_case: dict, web: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    inside, go, real = threading.Event(), threading.Event(), usernames.check

    def slow(s: Any, *a: Any) -> tuple[str, str]:
        if s.name != "CodeTown":
            inside.set()
            go.wait(10)
        return real(s, *a)

    monkeypatch.setattr(usernames, "check", slow)
    r = client.post("/api/lookup", json={"kind": "username", "text": "samplename", "sources": []}).json()
    assert inside.wait(5)
    for _ in range(50):  # what is known shows up while it runs
        box = client.get(f"/api/lookup/{r['id']}").json()["username"]
        if box["found"]:
            break
        time.sleep(0.1)
    client.post(f"/api/lookup/{r['id']}/stop")
    go.set()
    wait_job(client, {"id": r["job"]})
    got = client.get(f"/api/lookup/{r['id']}").json()
    box = got["username"]
    assert (got["status"], box["status"], [f["name"] for f in box["found"]]) == ("stopped", "skipped", ["CodeTown"])
    assert 0 < box["done"] < box["asked"] == 3
    said = " ".join(dict(hub.told(got, Words("en")))[hub.WMN])
    assert "Stopped after" in said and "Nothing found" not in said
    box.update(found=[], done=0)
    assert dict(hub.told(got, Words("en")))[hub.WMN] == ["Not asked"]


@pytest.mark.parametrize(("name", "own"), [
    ("www.example.com", "example.com"), ("example.com", "example.com"), ("a.b.example.co.uk", "example.co.uk"),
    ("www.shop.com.bh", "shop.com.bh"), ("com.bh", "com.bh"), ("www.nic.io", "nic.io"),
])
def test_the_registered_name(name: str, own: str) -> None:
    assert sources._own(name) == own


def test_mail_setup_follows_the_rules_of_mail(monkeypatch: pytest.MonkeyPatch) -> None:
    dns = {("plain.test", "A"): ["93.184.216.34"], ("none.test", "MX"): ["0 ."], ("none.test", "A"): ["93.184.216.34"],
           ("news.plain.test", "MX"): ["10 mx.plain.test."],
           ("_dmarc.plain.test", "TXT"): ['"v=DMARC1; p=none; sp=reject"']}
    monkeypatch.setattr(net.Ask, "dns", lambda _s, name, kind: dns.get((name, kind), []))

    def said(host: str) -> list[str]:
        return [f.say for f in sources._mail_setup(net.Ask(), host)]

    assert said("plain.test")[0].startswith("None is named") and "does not ask" in said("plain.test")[-1]
    assert said("none.test")[0].startswith("There is none")
    assert said("news.plain.test")[-1].startswith("The website asks others")


def test_zero_is_a_place() -> None:
    d = Fact("Place", "0, 0", lat=0.0, lon=0.0).as_dict()
    assert d == {"label": "Place", "text": "0, 0", "lat": 0.0, "lon": 0.0}


def test_a_street_is_not_a_car() -> None:
    assert "vin" not in [g.kind for g in detect.detect("10000 Sunset Blvd LA")]
    assert detect.detect("1HGCM 82633 A004352")[0].kind == "vin"


def test_ipv6_in_mail_headers() -> None:
    assert mail._ips("from x ([IPv6:2606:4700:4700::1111]) by y") == ["2606:4700:4700::1111"]


@pytest.mark.parametrize("text", [
    "²²²²²²²", "http://[abc", "https://instagram.com/p/____________/", r"\ud83d\ude00", r"\ud83d and more", "\ud83d",
    "https://x.com/a/status/99999999999999999999", "٢٢٢٢٢٢٢", "0x", "@", "https://", "http://a:b:c/",
])
def test_odd_text_never_breaks_a_tool(client: TestClient, open_case: dict, text: str) -> None:
    raw = json.dumps({"text": text})  # half an emoji arrives as \ud83d
    for tool in ("detect", "tools/decode", "tools/hashes", "tools/coordinates", "tools/mail"):
        r = client.post(f"/api/lookup/{tool}", content=raw, headers={"Content-Type": "application/json"})
        assert r.status_code in (200, 400), (tool, r.text)
    for kind in detect.KINDS:
        r = client.post("/api/lookup/options", content=json.dumps({"kind": kind, "text": text}),
                        headers={"Content-Type": "application/json"})
        assert r.status_code in (200, 400), (kind, r.text)


def test_a_whole_emoji_is_put_together() -> None:
    assert offline.decode(r"\ud83d\ude00")[0]["text"] == "\U0001f600"
    assert offline.post_time("https://instagram.com/p/____________/") is None


def test_empty_picture(client: TestClient) -> None:
    r = client.post("/api/lookup/tools/codes/upload", files={"file": ("a.png", b"", "image/png")})
    assert r.status_code == 400


def test_answers_travel_with_the_project(client: TestClient, open_case: dict, web: Any) -> None:
    got = look(client, "domain", "sample-market.test", sources=["site_leaks"])
    name = got["sources"][0]["files"][0]["file"]
    before = client.get(f"/api/lookup/{got['id']}/raw/{name}").content
    job = wait_job(client, client.post("/api/cases/current/export").json())
    job = wait_job(client, client.post("/api/cases/import-path", json={"path": job["result"]["path"]}).json())
    assert job["status"] == "done", job
    client.post("/api/cases/open", json={"path": job["result"]["path"]})
    r = client.get(f"/api/lookup/{got['id']}/raw/{name}")
    assert r.status_code == 200 and r.content == before
