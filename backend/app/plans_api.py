"""HTTP routes for plans: create, read, then a human approves or rejects."""

from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel


class NewPlan(BaseModel):
    plan: dict


class Decision(BaseModel):
    decided_by: str
    comment: str = ""


def create_router(store) -> APIRouter:
    router = APIRouter(prefix="/api/plans")

    @router.post("", status_code=201)
    def create(body: NewPlan):
        return store.create(body.plan)

    def _pending(plan_id: str) -> dict:
        record = _existing(plan_id)
        if record["state"] != "pending":
            raise HTTPException(409, f"plan already {record['state']}: a decision is final")
        return record

    def _existing(plan_id: str) -> dict:
        record = store.get(plan_id)
        if record is None:
            raise HTTPException(404, "unknown plan")
        return record

    @router.get("/{plan_id}")
    def read(plan_id: str):
        return _existing(plan_id)

    def _log(plan_id: str, action: str, decision: Decision | None = None):
        store.log({
            "plan_id": plan_id,
            "action": action,
            "decided_by": decision.decided_by if decision else "system",
            "comment": decision.comment if decision else "",
            "at": datetime.now(timezone.utc).isoformat(),
        })

    @router.post("/{plan_id}/approve")
    def approve(plan_id: str, decision: Decision):
        _pending(plan_id)
        record = store.set_state(plan_id, "approved")
        _log(plan_id, "approved", decision)
        _log(plan_id, "executed_simulated")  # nothing real happens: the rules require a sandbox
        return record

    @router.post("/{plan_id}/reject")
    def reject(plan_id: str, decision: Decision):
        _pending(plan_id)
        record = store.set_state(plan_id, "rejected")
        _log(plan_id, "rejected", decision)
        return record

    return router
