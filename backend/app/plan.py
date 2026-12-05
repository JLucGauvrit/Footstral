"""Shared types for a Plan: who is in the squad and who does what in a Fixture."""

from dataclasses import dataclass
from typing import Optional

from .risk import Assessment

# The fixed 4-3-3: one Slot per position, filled only by a player of that position.
FORMATION = {"GK": 1, "DEF": 4, "MID": 3, "ATT": 3}
MAX_SUBS = 5


@dataclass(frozen=True)
class Player:
    id: str
    name: str
    position: str  # GK, DEF, MID or ATT
    risk: Assessment
    season_minutes: int
    forecast_median: Optional[float] = None  # point forecast used for ranking; only MID and ATT get one
    forecast_q10: Optional[float] = None
    forecast_q90: Optional[float] = None


@dataclass(frozen=True)
class Selection:
    player_id: str
    role: str  # "start", "sub" or "rest"
    minutes: int


@dataclass(frozen=True)
class Plan:
    selections: list[Selection]
