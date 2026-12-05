import math
from datetime import date

import pytest

from app.series import prepare


def row(player_id="p1", day=1, minutes=90, goals=0, assists=0):
    return {"player_id": player_id, "date": date(2026, 1, day), "minutes": minutes, "goals": goals, "assists": assists}


def test_contribution_rate_is_goals_plus_assists_per_90_minutes():
    # 1 goal + 1 assist in 60 minutes = 2 contributions * 90 / 60 = 3.0 per 90
    series = prepare([row(minutes=60, goals=1, assists=1), row(day=8, minutes=90, goals=1)])

    assert series["p1"].values == [pytest.approx(3.0), pytest.approx(1.0)]


def test_matches_come_out_in_date_order_whatever_the_input_order():
    series = prepare([row(day=15, goals=3), row(day=1, goals=1), row(day=8, goals=2)])

    assert series["p1"].dates == [date(2026, 1, 1), date(2026, 1, 8), date(2026, 1, 15)]
    assert series["p1"].values == [1.0, 2.0, 3.0]


def test_an_appearance_under_20_minutes_is_missing_not_a_huge_rate():
    # 1 goal in 5 minutes would be 18 per 90: that is noise, so NaN
    series = prepare([row(day=1, minutes=5, goals=1), row(day=8, minutes=19, goals=1)])

    assert all(math.isnan(v) for v in series["p1"].values)


def test_exactly_20_minutes_counts():
    series = prepare([row(minutes=20, goals=1)])

    assert series["p1"].values == [pytest.approx(4.5)]


@pytest.mark.parametrize("minutes", [0, None])
def test_no_minutes_played_is_nan_not_zero(minutes):
    series = prepare([row(minutes=minutes, goals=0)])

    assert math.isnan(series["p1"].values[0])


def test_cutoff_keeps_only_matches_strictly_before_it_so_nothing_leaks():
    rows = [row(day=1, goals=1), row(day=8, goals=2), row(day=15, goals=3)]

    series = prepare(rows, before=date(2026, 1, 8))  # the match on the 8th is the fixture itself

    assert series["p1"].dates == [date(2026, 1, 1)]


def test_a_player_with_no_match_before_the_cutoff_has_no_series():
    rows = [row(player_id="new", day=20, goals=1), row(player_id="old", day=1, goals=1)]

    assert set(prepare(rows, before=date(2026, 1, 10))) == {"old"}
