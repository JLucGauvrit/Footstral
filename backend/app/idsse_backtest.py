"""Comparer l'apport d'un profil joueur issu des matchs IDSSE antérieurs."""

import argparse
import json
from collections import defaultdict
from pathlib import Path
from statistics import median

import numpy as np
from chdb.session import Session

from .replay_forecast import load_checkpoint


STEP_S = 30
HORIZON_S = 300
STEPS = HORIZON_S // STEP_S


def load_windows(connection, target):
    result = connection.query("""
        SELECT player_id, match_id, period, end_s, distance_m
        FROM idsse_distance_30s FINAL
        WHERE distance_m IS NOT NULL AND (
            match_id = {target:String}
            OR match_end_at <= (SELECT min(kickoff_at) FROM idsse_distance_30s WHERE match_id = {target:String})
        )
    """, "JSONEachRow", params={"target": target})
    current, previous = defaultdict(dict), defaultdict(lambda: defaultdict(list))
    for line in str(result).splitlines():
        row = json.loads(line)
        key = (row["period"], row["end_s"])
        player, metres = row["player_id"], row["distance_m"]
        if row["match_id"] == target:
            current[player][key] = metres
        else:
            previous[player][key].append(metres)
    return current, previous


def predictions(model, context, profile=None):
    known = None if profile is None else np.asarray(profile, dtype=np.float32)[None, None, :]
    result = model.forecast(np.asarray(context, dtype=np.float32), prediction_length=STEPS, known_covariates=known)
    return [result.quantile(q).flatten().clamp_min(0).numpy() for q in (0.1, 0.5, 0.9)]


def evaluate(connection, fixture):
    current, previous = load_windows(connection, fixture)
    model = load_checkpoint("28M")
    benchmark = []
    for player in sorted(current.keys() & previous.keys()):
        windows, past_samples = current[player], previous[player]
        typical = {key: median(distances) for key, distances in past_samples.items()}
        first_end = max((end for period, end in windows if period == 1), default=0)
        first_half = [(1, end) for end in range(STEP_S, first_end + 1, STEP_S)]
        for period in (1, 2):
            for cutoff in range(900, 2401, HORIZON_S):
                future = [(period, t) for t in range(cutoff + STEP_S, cutoff + HORIZON_S + 1, STEP_S)]
                if not all(key in windows and key in typical for key in future):
                    continue
                context = [(period, t) for t in range(STEP_S, cutoff + 1, STEP_S)]
                observed = [windows.get(key) for key in context]
                if observed[-1] is None or sum(value is not None for value in observed) < 20:
                    continue
                full_context = [*first_half, None, *context] if period == 2 and first_half else context
                full_values = [windows.get(key) for key in full_context]
                profile = [typical.get(key) for key in [*full_context, *future]]

                forecasts = {
                    "mi_temps": predictions(model, observed),
                    "match": predictions(model, full_values),
                    "match_et_profil": predictions(model, full_values, profile),
                }
                realized = np.array([windows[key] for key in future])
                for method, (low, center, high) in forecasts.items():
                    benchmark.append({
                        "player_id": player, "period": period, "cutoff_s": cutoff, "method": method,
                        "prior_matches_min": min(len(past_samples[key]) for key in future),
                        "mae_30s_m": float(np.abs(center - realized).mean()),
                        "error_5min_m": abs(float(center.sum() - realized.sum())),
                        "interval_hits": int(((realized >= low) & (realized <= high)).sum()),
                        "forecast_span_m": float(np.ptp(center)), "observed_span_m": float(np.ptp(realized)),
                        "forecast_m": center.tolist(), "q10_m": low.tolist(), "q90_m": high.tolist(),
                        "observed_m": realized.tolist(),
                    })
    if not benchmark:
        raise ValueError(f"Aucun cas commun avec historique antérieur pour {fixture}.")
    return benchmark


def summary(rows):
    groups = defaultdict(list)
    for row in rows:
        groups[row["method"]].append(row)
    return [
        {
            "method": method, "cases": len(cases), "players": len({row["player_id"] for row in cases}),
            "cases_with_two_prior_matches": sum(row["prior_matches_min"] >= 2 for row in cases),
            "mae_30s_m": float(np.mean([row["mae_30s_m"] for row in cases])),
            "mae_5min_m": float(np.mean([row["error_5min_m"] for row in cases])),
            "interval_coverage": sum(row["interval_hits"] for row in cases) / (len(cases) * STEPS),
            "median_forecast_span_m": median(row["forecast_span_m"] for row in cases),
            "median_observed_span_m": median(row["observed_span_m"] for row in cases),
        }
        for method, cases in groups.items()
    ]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Évaluer le contexte joueur sur un match IDSSE réservé.")
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--match", default="DFL-MAT-J03WPY")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    with Session(str(args.database)) as connection:
        rows = evaluate(connection, args.match)
    result = {"target_match": args.match, "summary": summary(rows)}
    if args.output is not None:
        args.output.write_text(json.dumps(result | {"replays": rows}, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))
