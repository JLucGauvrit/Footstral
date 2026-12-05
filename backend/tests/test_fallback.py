import pytest

from app.fallback import InfeasibleError, build
from app.guardrail import check
from tests.helpers import player, squad


def starters(plan):
    return {s.player_id for s in plan.selections if s.role == "start"}


def test_fallback_fills_a_4_3_3_that_the_guardrail_accepts():
    plan = build(squad())

    assert len(starters(plan)) == 11
    assert check(plan, squad()) == []


def test_attackers_and_midfielders_are_picked_by_forecast_median():
    players = [p for p in squad() if p.position not in ("ATT",)]
    for pid, median in [("att1", 0.20), ("att2", 0.55), ("att3", 0.40), ("att4", 0.10)]:
        players.append(player(pid, "ATT", median=median))

    chosen = starters(build(players))

    assert {"att1", "att2", "att3"} <= chosen
    assert "att4" not in chosen


def test_a_red_player_is_never_picked_even_with_the_best_forecast():
    players = [p for p in squad() if p.id != "att1"] + [player("att1", "ATT", level="red", median=0.90)]

    plan = build(players)

    assert "att1" not in starters(plan)
    assert check(plan, players) == []


def test_a_green_player_is_preferred_over_an_orange_one_with_a_better_forecast():
    players = [p for p in squad() if p.position != "ATT"]
    players += [
        player("att1", "ATT", level="orange", median=0.90),
        player("att2", "ATT", median=0.30),
        player("att3", "ATT", median=0.25),
        player("att4", "ATT", median=0.20),
    ]

    chosen = starters(build(players))

    assert chosen >= {"att2", "att3", "att4"}
    assert "att1" not in chosen


def test_an_orange_starter_is_limited_to_his_cap_of_70():
    players = [p for p in squad() if p.position != "ATT"]
    players += [player("att1", "ATT", level="orange", median=0.9)] + [
        player(f"att{i}", "ATT", median=0.3) for i in (2, 3)
    ]  # only 3 attackers, so the orange one must start

    plan = build(players)

    att1 = [s for s in plan.selections if s.player_id == "att1"][0]
    assert (att1.role, att1.minutes) == ("start", 70)


def by_role(plan, role):
    return [s for s in plan.selections if s.role == role]


def test_five_best_remaining_outfield_players_are_substitutes_for_30_minutes():
    plan = build(squad())

    subs = by_role(plan, "sub")

    assert [s.player_id for s in subs] == ["mid4", "att4", "def5", "mid5", "def6"]
    assert {s.minutes for s in subs} == {30}


def test_everyone_else_rests_and_every_squad_member_appears_exactly_once():
    players = squad()
    players = [p for p in players if p.id != "mid5"] + [player("mid5", "MID", level="red")]

    plan = build(players)

    assert sorted(s.player_id for s in plan.selections) == sorted(p.id for p in players)
    assert {s.player_id for s in by_role(plan, "rest")} >= {"gk2", "mid5"}
    assert {s.minutes for s in by_role(plan, "rest")} == {0}


def test_a_squad_that_cannot_fill_a_slot_fails_loudly():
    players = [p for p in squad() if p.position != "GK"]  # no goalkeeper at all

    with pytest.raises(InfeasibleError, match="cannot fill 1 GK slot: 0 available"):
        build(players)
