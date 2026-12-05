"""Held-out backtest: Timestral vs baselines on the 2025/26 season, rolling origins, MID and ATT only.

Usage: py -3.13 scripts/run_backtest.py mistralai/Timestral-123M [run_id]
Stores every forecast in `forecasts` and the scores in `backtest_results`.
"""

import math
import sys
import time
from datetime import date, datetime
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
import load_data  # noqa: E402  (loads .env and the Windows certificate store)
from app.backtest import Case, score, worst_misses  # noqa: E402
from app.series import prepare  # noqa: E402

ORIGINS = [date(2025, 10, 1), date(2025, 11, 15), date(2026, 1, 1), date(2026, 2, 15), date(2026, 4, 1), date(2026, 5, 1)]
HORIZON = 3
CONTEXT = 150          # most recent matches given to the model
MIN_PLAYED = 30        # matches with a valid rate before the origin
ACTIVE_DAYS = 60       # must have played in the 60 days before the origin
BATCH = 64

model_id = sys.argv[1] if len(sys.argv) > 1 else "mistralai/Timestral-123M"
model_name = model_id.split("/")[-1]
run_id = sys.argv[2] if len(sys.argv) > 2 else f"backtest-{date.today().isoformat()}"

ch = load_data.client()
rows = ch.query(
    "SELECT a.player_id, a.date, a.minutes, a.goals, a.assists, p.name FROM appearances a "
    "JOIN players p USING (player_id) WHERE p.position_group IN ('MID','ATT') ORDER BY a.player_id, a.date"
).result_rows
names = {r[0]: r[5] for r in rows}
all_series = prepare([{"player_id": r[0], "date": r[1], "minutes": r[2], "goals": r[3], "assists": r[4]} for r in rows])
print(f"{len(all_series)} MID/ATT players, {len(rows)} appearances")

# 1) build every (player, origin) job: context before the origin, actuals = the next HORIZON matches
jobs = []
for pid, s in all_series.items():
    for origin in ORIGINS:
        before = [(d, v) for d, v in zip(s.dates, s.values) if d < origin]
        after = [v for d, v in zip(s.dates, s.values) if d >= origin][:HORIZON]
        valid = [v for _, v in before if not math.isnan(v)]
        recent = any((origin - d).days <= ACTIVE_DAYS for d, _ in before)
        if len(valid) < MIN_PLAYED or not recent or len(after) < HORIZON:
            continue
        jobs.append({"pid": pid, "origin": origin, "context": [v for _, v in before][-CONTEXT:], "valid": valid, "actual": after})
print(f"{len(jobs)} forecast jobs over {len(ORIGINS)} origins")

# 2) forecast in batches (left-pad with NaN so every context has the same length)
from timestral import TimestralForecaster  # noqa: E402

t0 = time.time()
forecaster = TimestralForecaster.from_pretrained(model_id)
print(f"loaded {model_name} in {time.time() - t0:.0f}s")
levels = None
t0 = time.time()
for i in range(0, len(jobs), BATCH):
    batch = jobs[i:i + BATCH]
    width = max(len(j["context"]) for j in batch)
    x = np.full((len(batch), width), np.nan, dtype="float32")
    for k, j in enumerate(batch):
        x[k, width - len(j["context"]):] = j["context"]
    f = forecaster.forecast(x, prediction_length=HORIZON)
    q = f.quantiles.numpy()[:, 0]                      # (batch, HORIZON, 21)
    levels = list(f.quantile_levels)
    for k, j in enumerate(batch):
        j["q"] = q[k]
print(f"forecast {len(jobs)} series in {time.time() - t0:.0f}s")
i10, i90 = levels.index(min(levels, key=lambda v: abs(v - 0.1))), levels.index(min(levels, key=lambda v: abs(v - 0.9)))
imed = levels.index(min(levels, key=lambda v: abs(v - 0.5)))

# 3) store every forecast (when it was made and by which model size)
now = datetime.now()
ch.command("ALTER TABLE forecasts DELETE WHERE run_id = {r:String} AND model = {m:String}", parameters={"r": run_id, "m": model_name})
ch.command("ALTER TABLE backtest_results DELETE WHERE run_id = {r:String} AND model = {m:String}", parameters={"r": run_id, "m": model_name})
store = [[run_id, now, model_name, j["pid"], j["origin"], step + 1, float(j["q"][step][i10]), float(j["q"][step][imed]), float(j["q"][step][i90]), float(j["q"][step].mean())]
         for j in jobs for step in range(HORIZON)]
ch.insert("forecasts", store, column_names=["run_id", "made_at", "model", "player_id", "origin_date", "step", "q10", "median", "q90", "mean"])
print(f"stored {len(store)} forecast rows")

# 4) score two point forecasts against the same actuals and baselines
def cases(point):
    out = []
    for j in jobs:
        keep = [s for s in range(HORIZON) if not math.isnan(j["actual"][s])]
        if not keep:
            continue
        pf = j["q"].mean(axis=1) if point == "mean_of_quantiles" else j["q"][:, imed]
        out.append(Case(str(j["pid"]), j["valid"], [float(j["actual"][s]) for s in keep],
                        [float(j["q"][s][i10]) for s in keep], [float(pf[s]) for s in keep], [float(j["q"][s][i90]) for s in keep]))
    return out

# ranking quality is computed first so it is stored with the other scores
import pandas as pd  # noqa: E402

recs = []
for j in jobs:
    if math.isnan(j["actual"][0]):
        continue
    recs.append({"origin": j["origin"], "actual": j["actual"][0], "median": j["q"][0][imed], "mean_of_quantiles": j["q"][0].mean(),
                 "last_value": j["valid"][-1], "mean_last_5": float(np.mean(j["valid"][-5:]))})
df = pd.DataFrame(recs)
RANK = {col: float(np.nanmean([g[col].corr(g['actual'], method='spearman') for _, g in df.groupby('origin')]))
        for col in ['median', 'mean_of_quantiles', 'last_value', 'mean_last_5']}

print(f"\n{'point forecast':<18}{'MAE':>8}{'last value':>12}{'mean last 5':>13}{'ratio':>8}{'q10-q90':>9}{'cases':>7}{'players':>9}")
for point in ["median", "mean_of_quantiles"]:
    cs = cases(point)
    sc = score(cs)
    ratio = f"{sc.ratio_vs_last_value:.2f}" if sc.ratio_vs_last_value is not None else "n/a"
    print(f"{point:<18}{sc.mae:8.3f}{sc.mae_last_value:12.3f}{sc.mae_mean_last_5:13.3f}{ratio:>8}{sc.coverage:9.2f}{sc.n_cases:7d}{sc.n_players:9d}")
    ch.insert("backtest_results", [[run_id, now, model_name, point, sc.mae, sc.mae_last_value, sc.mae_mean_last_5,
                                    sc.ratio_vs_last_value, sc.coverage, sc.n_cases, sc.n_players, len(ORIGINS), RANK[point]]],
              column_names=["run_id", "made_at", "model", "point_forecast", "mae", "mae_last_value", "mae_mean_last_5",
                            "ratio_vs_last", "coverage_q10_q90", "n_cases", "n_players", "n_origins", "spearman"])
print("\nworst misses (mean_of_quantiles):")
for m in worst_misses(cases("mean_of_quantiles"), k=5):
    print(f"  {names[int(m.player_id)][:24]:<24} actual {np.round(m.actual, 2)} forecast {np.round(m.median, 2)} (MAE {m.mae:.2f})")

print("\nranking quality (Spearman vs actual next-match rate, mean over origins; higher is better):")
for col in ["median", "mean_of_quantiles", "last_value", "mean_last_5"]:
    per_origin = [g[col].corr(g["actual"], method="spearman") for _, g in df.groupby("origin")]
    print(f"  {col:<18}{np.nanmean(per_origin):7.3f}")
