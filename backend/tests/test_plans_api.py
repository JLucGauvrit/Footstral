import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.plan_store import InMemoryStore
from app.plans_api import create_router

PLAN = {"selections": [{"player_id": "att1", "role": "start", "minutes": 90}], "summary": "att1 starts"}


@pytest.fixture
def store():
    return InMemoryStore()


@pytest.fixture
def client(store):
    app = FastAPI()
    app.include_router(create_router(store))
    return TestClient(app)


def test_a_new_plan_is_pending_and_can_be_read_back(client):
    created = client.post("/api/plans", json={"plan": PLAN})

    assert created.status_code == 201
    plan_id = created.json()["id"]
    got = client.get(f"/api/plans/{plan_id}").json()
    assert got["state"] == "pending"
    assert got["plan"] == PLAN


def new_plan(client):
    return client.post("/api/plans", json={"plan": PLAN}).json()["id"]


def test_approving_logs_the_decision_then_a_simulated_execution(client, store):
    plan_id = new_plan(client)

    resp = client.post(f"/api/plans/{plan_id}/approve", json={"decided_by": "coach", "comment": "ok"})

    assert resp.status_code == 200
    assert resp.json()["state"] == "approved"
    assert [(e["action"], e["plan_id"]) for e in store.action_log] == [
        ("approved", plan_id),
        ("executed_simulated", plan_id),
    ]
    decision = store.action_log[0]
    assert decision["decided_by"] == "coach"
    assert decision["comment"] == "ok"
    assert decision["at"]  # timestamp present


def test_rejecting_logs_the_decision_and_executes_nothing(client, store):
    plan_id = new_plan(client)

    resp = client.post(f"/api/plans/{plan_id}/reject", json={"decided_by": "coach", "comment": "too risky"})

    assert resp.json()["state"] == "rejected"
    assert [e["action"] for e in store.action_log] == ["rejected"]


DECISION = {"decided_by": "coach"}


@pytest.mark.parametrize("first,second", [("approve", "reject"), ("reject", "approve"), ("approve", "approve")])
def test_a_decided_plan_cannot_be_decided_again(client, store, first, second):
    plan_id = new_plan(client)
    client.post(f"/api/plans/{plan_id}/{first}", json=DECISION)
    log_before = list(store.action_log)

    resp = client.post(f"/api/plans/{plan_id}/{second}", json=DECISION)

    assert resp.status_code == 409
    assert store.action_log == log_before
    assert client.get(f"/api/plans/{plan_id}").json()["state"] == {"approve": "approved", "reject": "rejected"}[first]


@pytest.mark.parametrize("call", [
    lambda c: c.get("/api/plans/nope"),
    lambda c: c.post("/api/plans/nope/approve", json=DECISION),
    lambda c: c.post("/api/plans/nope/reject", json=DECISION),
])
def test_an_unknown_plan_is_a_404_and_logs_nothing(client, store, call):
    assert call(client).status_code == 404
    assert store.action_log == []
