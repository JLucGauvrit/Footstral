import pytest

from app.backtest import Case, score, worst_misses


def case(history, actual, median, q10=None, q90=None, player_id="p1"):
    q10 = q10 if q10 is not None else [m - 0.1 for m in median]
    q90 = q90 if q90 is not None else [m + 0.1 for m in median]
    return Case(player_id, history, actual, q10, median, q90)


def test_mae_is_compared_with_repeating_the_last_known_value():
    # last value is 0.4, so the naive forecast is [0.4, 0.4]: errors 0.1 and 0.4 -> MAE 0.25
    # the model says [0.5, 0.1]: errors 0.0 and 0.1 -> MAE 0.05
    result = score([case(history=[0.2, 0.4], actual=[0.5, 0.0], median=[0.5, 0.1])])

    assert result.mae == pytest.approx(0.05)
    assert result.mae_last_value == pytest.approx(0.25)
    assert result.ratio_vs_last_value == pytest.approx(0.2)


def test_mean_baseline_uses_only_the_last_5_matches():
    # the two old 9.0 values must be ignored: mean of [0.1..0.5] is 0.3, error vs 0.5 is 0.2
    result = score([case(history=[9.0, 9.0, 0.1, 0.2, 0.3, 0.4, 0.5], actual=[0.5], median=[0.5])])

    assert result.mae_mean_last_5 == pytest.approx(0.2)


def test_ratio_is_undefined_not_a_crash_when_the_last_value_baseline_is_perfect():
    result = score([case(history=[0.5], actual=[0.5], median=[0.4])])

    assert result.mae_last_value == 0
    assert result.ratio_vs_last_value is None


def test_coverage_is_the_share_of_actuals_inside_the_q10_q90_band():
    # band [0.1, 0.3] contains 0.2 and 0.3 (edges count) but not 0.5 -> 2 of 3
    result = score([
        case(history=[0.2], actual=[0.2, 0.3, 0.5], median=[0.2, 0.2, 0.2], q10=[0.1] * 3, q90=[0.3] * 3)
    ])

    assert result.coverage == pytest.approx(2 / 3)


def test_scores_pool_every_step_of_every_case_and_count_players_and_origins():
    a1 = case(history=[0.0], actual=[0.2], median=[0.1], player_id="a")  # model error 0.1
    a2 = case(history=[0.0], actual=[0.4], median=[0.1], player_id="a")  # model error 0.3
    b = case(history=[0.0], actual=[0.0], median=[0.2], player_id="b")  # model error 0.2

    result = score([a1, a2, b])

    assert result.mae == pytest.approx(0.2)  # (0.1 + 0.3 + 0.2) / 3
    assert result.n_cases == 3
    assert result.n_players == 2


def test_scoring_nothing_is_an_error_not_a_made_up_number():
    with pytest.raises(ValueError, match="no cases"):
        score([])


def test_worst_misses_lists_the_cases_with_the_largest_model_error_first():
    small = case(history=[0.0], actual=[0.1], median=[0.0], player_id="small")  # error 0.1
    big = case(history=[0.0], actual=[1.0], median=[0.0], player_id="big")  # error 1.0
    mid = case(history=[0.0, 0.0], actual=[0.0, 0.6], median=[0.0, 0.0], player_id="mid")  # mean error 0.3

    misses = worst_misses([small, big, mid], k=2)

    assert [(m.player_id, round(m.mae, 2)) for m in misses] == [("big", 1.0), ("mid", 0.3)]
    assert misses[0].actual == [1.0]
    assert misses[0].median == [0.0]
