from app.critic import flags


def row(name, position="ATT", role="start", risk="green", point=0.5, q10=0.0, q90=1.0, minutes=90, cap=90):
    fc = None if point is None else {"point": point, "q10": q10, "q90": q90}
    return {"name": name, "position": position, "role": role, "risk": risk, "minutes": minutes, "minute_cap": cap, "forecast": fc}


def test_a_healthy_lineup_with_reasonable_forecasts_has_no_flags():
    assert flags([row("A"), row("B", position="DEF", point=None)]) == []


def test_a_wide_forecast_range_on_a_starter_is_flagged_with_its_numbers():
    result = flags([row("Wilson", point=0.76, q10=0.0, q90=2.31)])

    assert result == ["Wilson : fourchette très large (0.0 à 2.31) pour une prévision de 0.76"]


def test_a_wide_range_on_a_player_who_rests_is_not_flagged():
    assert flags([row("Iwobi", role="rest", risk="red", minutes=0, cap=0, point=0.35, q10=0.0, q90=3.0)]) == []


def test_an_orange_starter_is_flagged_but_an_orange_sub_is_not():
    result = flags([row("Bassey", position="DEF", risk="orange", point=None, cap=70), row("Tete", position="DEF", role="sub", risk="orange", point=None, minutes=30, cap=70)])

    assert result == ["Bassey : titulaire à risque orange (plafond 70 min)"]


def test_a_forecast_near_zero_on_a_starting_attacker_is_flagged_but_0_43_is_not():
    assert flags([row("Low", point=0.04, q90=0.2)]) == ["Low : prévision proche de zéro (0.04) pour un titulaire"]
    assert flags([row("Fine", point=0.43, q90=1.2)]) == []


def test_a_rested_red_player_with_a_better_forecast_than_a_starter_is_a_conflict_to_show():
    lineup = [
        row("Muniz", point=0.43, q90=1.3),
        row("Jimenez", role="rest", risk="red", minutes=0, cap=0, point=0.90, q90=1.5),
    ]

    assert flags(lineup) == ["Jimenez est au repos (risque rouge) alors que sa prévision (0.9) dépasse celle du titulaire Muniz (0.43)"]
