from app.guardrail import check
from tests.helpers import squad, valid_plan, with_risk, with_selection


def test_two_goalkeepers_starting_breaks_the_4_3_3():
    plan = with_selection(valid_plan(), "gk2", role="start", minutes=90)

    violations = check(plan, squad())

    assert "formation: 2 GK starters, expected 1" in violations


def test_a_valid_plan_has_no_violations():
    assert check(valid_plan(), squad()) == []


def test_a_player_cannot_play_more_minutes_than_his_cap():
    orange_squad = with_risk(squad(), "mid1", "orange")

    violations = check(valid_plan(), orange_squad)  # mid1 starts 90 minutes

    assert violations == ["cap: MID1 plays 90 min, cap is 70"]


def test_a_red_player_cannot_start_or_come_on():
    red_squad = with_risk(squad(), "att1", "red")

    violations = check(valid_plan(), red_squad)  # att1 starts

    assert "red: ATT1 is red and must rest" in violations


def test_a_red_player_who_rests_is_fine():
    red_squad = with_risk(squad(), "att4", "red")  # att4 is a sub in valid_plan
    plan = with_selection(valid_plan(), "att4", role="rest", minutes=0)

    assert check(plan, red_squad) == []


def test_a_substitute_is_capped_at_30_minutes():
    plan = with_selection(valid_plan(), "mid4", minutes=45)  # mid4 is a sub

    assert check(plan, squad()) == ["sub: MID4 comes on for 45 min, substitutes are capped at 30"]


def test_no_more_than_five_substitutes():
    plan = valid_plan()
    for pid in ["def6", "mid5"]:  # a 4th and 5th sub is fine, 6th is not
        plan = with_selection(plan, pid, role="sub", minutes=20)
    plan = with_selection(plan, "gk2", role="sub", minutes=20)

    assert check(plan, squad()) == ["subs: 6 substitutes, maximum is 5"]


def test_a_player_must_appear_once_and_be_in_the_squad():
    plan = valid_plan()
    plan.selections.append(plan.selections[0])  # gk1 twice

    assert check(plan, squad()) == ["plan: GK1 appears 2 times"]


def test_an_unknown_player_is_rejected_instead_of_crashing():
    plan = valid_plan()
    plan.selections.append(type(plan.selections[0])("ghost", "rest", 0))

    assert check(plan, squad()) == ["plan: unknown player ghost"]
