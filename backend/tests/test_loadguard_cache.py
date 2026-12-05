from types import SimpleNamespace

import pytest

pytest.importorskip("clickhouse_connect")

from fastapi.testclient import TestClient

from app import main
from app.plan_store import InMemoryStore


def test_loadguard_run_uses_cache_unless_forced(tmp_path, monkeypatch):
    cache_file = tmp_path / "lg_cache.json"
    monkeypatch.setattr(main, "_LG_CACHE_PATH", cache_file)
    monkeypatch.setattr(main, "_lg_cache", {})
    monkeypatch.setattr(main, "_lg_latest_key", None)
    monkeypatch.setattr(main, "plan_store", InMemoryStore())

    calls = 0

    def fake_run(question, club_id, cutoff, store, club_name="Fulham"):
        nonlocal calls
        calls += 1
        plan = {"question": question, "club": club_name, "lineup": [], "message": f"run {calls}"}
        rec = store.create(plan)
        return {"plan_id": rec["id"], "state": rec["state"], "plan": plan, "seconds": 1.0}

    monkeypatch.setitem(
        __import__("sys").modules,
        "app.pipeline",
        SimpleNamespace(run=fake_run, LLMError=RuntimeError),
    )

    client = TestClient(main.app)
    assert client.get("/api/loadguard/latest").json() == {"available": False}

    r1 = client.post("/api/loadguard/run", json={"question": "Composition pour le prochain match ?"})
    assert r1.status_code == 200
    assert calls == 1
    assert r1.json().get("cached") is None

    # Repeat call hits cache with a fresh pending plan_id and no extra pipeline call.
    r2 = client.post("/api/loadguard/run", json={"question": "composition pour le prochain match ?"})
    assert r2.status_code == 200
    assert calls == 1
    assert r2.json()["cached"] is True
    assert r2.json()["plan_id"] != r1.json()["plan_id"]
    assert r2.json()["state"] == "pending"

    # Latest endpoint returns cached result for fresh browser sessions.
    latest = client.get("/api/loadguard/latest").json()
    assert latest["available"] is True
    assert latest["result"]["cached"] is True

    # force=True bypasses cache.
    r3 = client.post("/api/loadguard/run", json={"question": "Composition pour le prochain match ?", "force": True})
    assert r3.status_code == 200
    assert calls == 2
    assert r3.json()["plan"]["message"] == "run 2"
