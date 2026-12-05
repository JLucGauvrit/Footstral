from dataclasses import replace

from app.plan import Player, Plan, Selection
from app.risk import CAPS, Assessment


def player(pid, position, level="green", season_minutes=1000, median=None):
    return Player(
        id=pid,
        name=pid.upper(),
        position=position,
        risk=Assessment(level=level, cap=CAPS[level], reasons=[]),
        season_minutes=season_minutes,
        forecast_median=median,
    )


def squad():
    """2 GK, 6 DEF, 5 MID, 4 ATT, all green. Season minutes fall with the number."""
    players = []
    for position, count in [("GK", 2), ("DEF", 6), ("MID", 5), ("ATT", 4)]:
        for i in range(1, count + 1):
            players.append(player(f"{position.lower()}{i}", position, season_minutes=3000 - i * 100))
    return players


def valid_plan():
    """gk1 + def1-4 + mid1-3 + att1-3 start, three subs, everyone else rests."""
    starters = ["gk1", "def1", "def2", "def3", "def4", "mid1", "mid2", "mid3", "att1", "att2", "att3"]
    subs = ["def5", "mid4", "att4"]
    selections = [Selection(pid, "start", 90) for pid in starters]
    selections += [Selection(pid, "sub", 30) for pid in subs]
    rested = [p.id for p in squad() if p.id not in starters + subs]
    selections += [Selection(pid, "rest", 0) for pid in rested]
    return Plan(selections)


def with_selection(plan, player_id, **changes):
    return Plan([replace(s, **changes) if s.player_id == player_id else s for s in plan.selections])


def with_risk(players, player_id, level):
    """Same squad, but one player gets the given Risk level (and its cap)."""
    return [
        replace(p, risk=Assessment(level=level, cap=CAPS[level], reasons=[level])) if p.id == player_id else p
        for p in players
    ]
