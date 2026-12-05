"""Series: turn raw appearance rows into one ordered Contribution-rate series per player."""

from dataclasses import dataclass

MIN_MINUTES = 20  # shorter appearances give meaningless per-90 rates, so they count as missing


@dataclass(frozen=True)
class PlayerSeries:
    player_id: str
    dates: list
    values: list[float]


def prepare(appearances: list[dict], before=None) -> dict[str, PlayerSeries]:
    """Series per player. With `before` (the Cut-off), only strictly earlier matches are kept."""
    by_player: dict[str, PlayerSeries] = {}
    for a in sorted(appearances, key=lambda a: a["date"]):
        if before is not None and a["date"] >= before:
            continue
        s = by_player.setdefault(a["player_id"], PlayerSeries(a["player_id"], [], []))
        s.dates.append(a["date"])
        s.values.append(_rate(a))
    return by_player


def _rate(a: dict) -> float:
    minutes = a["minutes"]
    if not minutes or minutes < MIN_MINUTES:
        return float("nan")
    return (a["goals"] + a["assists"]) * 90 / minutes
