from __future__ import annotations

import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import make_fixtures  # noqa: E402


@pytest.fixture(autouse=True)
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("TRACE_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("TRACE_CASES_ROOT", str(tmp_path / "cases"))
    monkeypatch.setenv("TRACE_NO_AUTOSCAN", "1")  # tests start OCR / object scans explicitly
    monkeypatch.setenv("TRACE_NO_WORKSPACE", "1")  # each test opens what it needs
    yield
    from app.core import case

    case.close_case()


@pytest.fixture
def fixtures_basic(tmp_path: Path) -> list[Path]:
    return make_fixtures.make_basic(tmp_path / "fixtures" / "basic")


@pytest.fixture
def client() -> Iterator[TestClient]:
    from app.main import app

    with TestClient(app) as c:
        yield c


def wait_job(client: TestClient, job: dict) -> dict:
    from app.core.jobs import job_to_dict, manager

    return job_to_dict(manager.wait(job["id"], timeout=120))


@pytest.fixture
def open_case(client: TestClient) -> dict:
    r = client.post("/api/cases", json={"name": "Test Case", "examiner_name": "Tester",
                                        "timezone_default": "Asia/Riyadh"})
    assert r.status_code == 200, r.text
    return r.json()
