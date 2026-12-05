"""Where plans and the action log live. InMemoryStore is for tests; ClickHouse comes later."""

import uuid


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
