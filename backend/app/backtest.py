"""Backtest: score Timestral's forecasts on a held-out window against simple baselines."""

from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class Case:
    """One forecast origin for one player: what was known, what happened, what Timestral said."""

    player_id: str
    history: list[float]
    actual: list[float]
    q10: list[float]
    median: list[float]
    q90: list[float]


@dataclass(frozen=True)
class Score:
    mae: float
    mae_last_value: float
    mae_mean_last_5: float
    ratio_vs_last_value: Optional[float]  # None when the baseline is perfect (0 / 0)
    coverage: float  # share of actuals inside [q10, q90]; ideal is 0.80
    n_cases: int
    n_players: int


def _mae(errors: list[float]) -> float:
    return sum(errors) / len(errors)


def score(cases: list[Case]) -> Score:
    if not cases:
        raise ValueError("no cases to score")
    model, naive, mean5, inside = [], [], [], []
    for c in cases:
        recent = c.history[-5:]
        recent_mean = sum(recent) / len(recent)
        for actual, median, lo, hi in zip(c.actual, c.median, c.q10, c.q90):
            inside.append(lo <= actual <= hi)
            model.append(abs(actual - median))
            naive.append(abs(actual - c.history[-1]))
            mean5.append(abs(actual - recent_mean))
    mae, mae_naive = _mae(model), _mae(naive)
    return Score(mae=mae, mae_last_value=mae_naive, mae_mean_last_5=_mae(mean5), ratio_vs_last_value=mae / mae_naive if mae_naive else None,
        coverage=sum(inside) / len(inside),
        n_cases=len(cases),
        n_players=len({c.player_id for c in cases}),
    )


@dataclass(frozen=True)
class Miss:
    player_id: str
    mae: float
    actual: list[float]
    median: list[float]


def worst_misses(cases: list[Case], k: int = 5) -> list[Miss]:
    """The k cases where the model was furthest off, for the honest part of the report."""
    misses = [
        Miss(c.player_id, _mae([abs(a - m) for a, m in zip(c.actual, c.median)]), c.actual, c.median)
        for c in cases
    ]
    return sorted(misses, key=lambda m: m.mae, reverse=True)[:k]
