"""Risk rules: turn a player's workload features into a Risk level and a Minute cap."""

from dataclasses import dataclass, field
from typing import Optional

CAPS = {"green": 90, "orange": 70, "red": 0}


@dataclass(frozen=True)
class Features:
    load_28d_min: float
    matches_last_10d: int
    days_since_injury: Optional[int]


@dataclass(frozen=True)
class Assessment:
    level: str
    cap: int
    reasons: list[str] = field(default_factory=list)


LOAD_LIMIT_MIN = 300
CONGESTION_MATCHES = 3
INJURY_RED_DAYS = 21
INJURY_ORANGE_DAYS = 60
SUB_CAP = 30  # a late substitute never plays more than this


def assess(features: Features) -> Assessment:
    reasons = []
    if features.load_28d_min > LOAD_LIMIT_MIN:
        reasons.append(f"load {features.load_28d_min:g} min in last 28 days (> {LOAD_LIMIT_MIN})")
    if features.matches_last_10d >= CONGESTION_MATCHES:
        reasons.append(f"{features.matches_last_10d} matches in last 10 days (>= {CONGESTION_MATCHES})")
    level = "orange" if reasons else "green"
    days = features.days_since_injury
    if days is not None and days < INJURY_RED_DAYS:
        reasons.append(f"injured {days} days ago (< {INJURY_RED_DAYS})")
        level = "red"
    elif days is not None and days < INJURY_ORANGE_DAYS:
        reasons.append(f"injured {days} days ago (< {INJURY_ORANGE_DAYS})")
        level = "orange"
    return Assessment(level=level, cap=CAPS[level], reasons=reasons)
