"""Critic checks, in code so they can be trusted: what the human should look at before approving."""

WIDE_RANGE = 1.5   # q90 - q10, in goals+assists per 90
NEAR_ZERO = 0.1    # a starting attacker or midfielder forecast below this is flagged


def flags(lineup: list[dict]) -> list[str]:
    out = []
    starters = [p for p in lineup if p["role"] == "start"]

    for p in starters:
        fc = p["forecast"]
        if fc and fc["q90"] - fc["q10"] > WIDE_RANGE:
            out.append(f"{p['name']} : fourchette très large ({fc['q10']} à {fc['q90']}) pour une prévision de {fc['point']}")
        if fc and fc["point"] < NEAR_ZERO:
            out.append(f"{p['name']} : prévision proche de zéro ({fc['point']}) pour un titulaire")
        if p["risk"] == "orange":
            out.append(f"{p['name']} : titulaire à risque orange (plafond {p['minute_cap']} min)")

    for r in lineup:
        if r["role"] != "rest" or r["risk"] != "red" or not r["forecast"]:
            continue
        weaker = [s for s in starters if s["position"] == r["position"] and s["forecast"] and s["forecast"]["point"] < r["forecast"]["point"]]
        if weaker:
            worst = min(weaker, key=lambda s: s["forecast"]["point"])
            out.append(
                f"{r['name']} est au repos (risque rouge) alors que sa prévision ({r['forecast']['point']}) "
                f"dépasse celle du titulaire {worst['name']} ({worst['forecast']['point']})"
            )
    return out
