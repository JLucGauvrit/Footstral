from app.risk import Features, assess


def test_rested_healthy_player_is_green_with_full_90_minutes():
    result = assess(Features(load_28d_min=180, matches_last_10d=1, days_since_injury=None))

    assert result.level == "green"
    assert result.cap == 90
    assert result.reasons == []


def test_load_above_300_minutes_in_28_days_makes_player_orange_capped_at_70():
    result = assess(Features(load_28d_min=310, matches_last_10d=1, days_since_injury=None))

    assert result.level == "orange"
    assert result.cap == 70
    assert result.reasons == ["load 310 min in last 28 days (> 300)"]


def test_load_of_exactly_300_minutes_is_still_green():
    result = assess(Features(load_28d_min=300, matches_last_10d=1, days_since_injury=None))

    assert result.level == "green"


def test_three_matches_in_10_days_makes_player_orange():
    result = assess(Features(load_28d_min=200, matches_last_10d=3, days_since_injury=None))

    assert result.level == "orange"
    assert result.cap == 70
    assert result.reasons == ["3 matches in last 10 days (>= 3)"]


def test_two_matches_in_10_days_is_fine():
    result = assess(Features(load_28d_min=200, matches_last_10d=2, days_since_injury=None))

    assert result.level == "green"


def test_injury_20_days_ago_is_red_with_zero_minutes():
    result = assess(Features(load_28d_min=0, matches_last_10d=0, days_since_injury=20))

    assert result.level == "red"
    assert result.cap == 0
    assert result.reasons == ["injured 20 days ago (< 21)"]


def test_injury_21_days_ago_is_orange_not_red():
    result = assess(Features(load_28d_min=0, matches_last_10d=0, days_since_injury=21))

    assert result.level == "orange"
    assert result.cap == 70
    assert result.reasons == ["injured 21 days ago (< 60)"]


def test_injury_60_days_ago_no_longer_counts():
    result = assess(Features(load_28d_min=0, matches_last_10d=0, days_since_injury=60))

    assert result.level == "green"


def test_red_injury_wins_over_orange_load_and_every_reason_is_reported():
    result = assess(Features(load_28d_min=310, matches_last_10d=3, days_since_injury=6))

    assert result.level == "red"
    assert result.cap == 0
    assert result.reasons == [
        "load 310 min in last 28 days (> 300)",
        "3 matches in last 10 days (>= 3)",
        "injured 6 days ago (< 21)",
    ]
