"""Where plans and the action log live. InMemoryStore is for tests; ClickHouse comes later."""

import json
import uuid
from datetime import datetime, timezone


class InMemoryStore:
    def __init__(self):
        self.plans: dict[str, dict] = {}
        self.action_log: list[dict] = []

    def create(self, plan: dict) -> dict:
        record = {"id": str(uuid.uuid4()), "state": "pending", "plan": plan}
        self.plans[record["id"]] = record
        return record

    def get(self, plan_id: str):
        return self.plans.get(plan_id)

    def set_state(self, plan_id: str, state: str) -> dict:
        self.plans[plan_id]["state"] = state
        return self.plans[plan_id]

    def log(self, entry: dict) -> None:
        self.action_log.append(entry)


class ClickHousePlanStore:
    """Plans and the action log in ClickHouse, so decisions survive a restart.

    `plans` is a ReplacingMergeTree: a state change inserts a newer row for the same id.
    """

    def __init__(self, client, run_id: str = ""):
        self.client = client
        self.run_id = run_id

    def create(self, plan: dict) -> dict:
        record = {"id": str(uuid.uuid4()), "state": "pending", "plan": plan}
        self._save(record)
        return record

    def get(self, plan_id: str):
        rows = self.client.query(
            "SELECT id, state, plan FROM plans FINAL WHERE id = {id:String}", parameters={"id": plan_id}
        ).result_rows
        return {"id": rows[0][0], "state": rows[0][1], "plan": json.loads(rows[0][2])} if rows else None

    def set_state(self, plan_id: str, state: str) -> dict:
        record = {**self.get(plan_id), "state": state}
        self._save(record)
        return record

    def log(self, entry: dict) -> None:
        self.client.insert(
            "action_log",
            [[entry["plan_id"], entry["action"], entry["decided_by"], entry["comment"], datetime.fromisoformat(entry["at"])]],
            column_names=["plan_id", "action", "decided_by", "comment", "at"],
        )

    def _save(self, record: dict) -> None:
        self.client.insert(
            "plans",
            [[record["id"], self.run_id, datetime.now(timezone.utc), record["state"], json.dumps(record["plan"])]],
            column_names=["id", "run_id", "created_at", "state", "plan"],
        )
