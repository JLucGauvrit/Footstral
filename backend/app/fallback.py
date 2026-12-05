"""Fallback: a deterministic Plan with no LLM, used when the guardrail rejects the LLM's plan."""

from .plan import FORMATION, MAX_SUBS, Plan, Player, Selection
from .risk import SUB_CAP


class InfeasibleError(Exception):
    """The squad has too few available players to fill the 4-3-3."""


def build(players: list[Player]) -> Plan:
    selections = []
    for position, count in FORMATION.items():
        pool = sorted((p for p in players if p.position == position and p.risk.level != "red"), key=_rank)
        if len(pool) < count:
            raise InfeasibleError(f"cannot fill {count} {position} slot: {len(pool)} available")
        for p in pool[:count]:
            selections.append(Selection(p.id, "start", p.risk.cap))

    used = {s.player_id for s in selections}
    bench = sorted((p for p in players if p.id not in used and p.position != "GK" and p.risk.level != "red"), key=_rank)
    for p in bench[:MAX_SUBS]:
        selections.append(Selection(p.id, "sub", min(p.risk.cap, SUB_CAP)))

    used = {s.player_id for s in selections}
    selections += [Selection(p.id, "rest", 0) for p in players if p.id not in used]
    return Plan(selections)


def _rank(p: Player):
    """Best first: green before orange, then higher forecast median, then more season minutes."""
    level_rank = 0 if p.risk.level == "green" else 1
    return (level_rank, -(p.forecast_median if p.forecast_median is not None else 0), -p.season_minutes)
