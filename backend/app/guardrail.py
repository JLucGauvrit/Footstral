"""Guardrail: reject any Plan that breaks the formation, a Minute cap or the red-player rule."""

from .plan import FORMATION, MAX_SUBS, Plan, Player
from .risk import SUB_CAP


def check(plan: Plan, players: list[Player]) -> list[str]:
    """Return every violation found. An empty list means the plan may go to the human."""
    by_id = {p.id: p for p in players}
    violations = []

    # Structural problems first: the other checks are meaningless if the plan is malformed.
    seen: dict[str, int] = {}
    for s in plan.selections:
        seen[s.player_id] = seen.get(s.player_id, 0) + 1
    for pid, count in seen.items():
        if pid not in by_id:
            violations.append(f"plan: unknown player {pid}")
        elif count > 1:
            violations.append(f"plan: {by_id[pid].name} appears {count} times")
    if violations:
        return violations

    for position, expected in FORMATION.items():
        got = sum(
            1 for s in plan.selections if s.role == "start" and by_id[s.player_id].position == position
        )
        if got != expected:
            violations.append(f"formation: {got} {position} starters, expected {expected}")

    subs = sum(1 for s in plan.selections if s.role == "sub")
    if subs > MAX_SUBS:
        violations.append(f"subs: {subs} substitutes, maximum is {MAX_SUBS}")

    for s in plan.selections:
        player = by_id[s.player_id]
        if player.risk.level == "red" and s.role != "rest":
            violations.append(f"red: {player.name} is red and must rest")
        if s.role == "sub" and s.minutes > SUB_CAP:
            violations.append(f"sub: {player.name} comes on for {s.minutes} min, substitutes are capped at {SUB_CAP}")
        if s.minutes > player.risk.cap:
            violations.append(f"cap: {player.name} plays {s.minutes} min, cap is {player.risk.cap}")

    return violations
