"""Smoke test: forecast one real player's next 3 matches with Timestral, series read from ClickHouse."""

import sys
import time
from datetime import date
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
import load_data  # noqa: E402  (loads .env and the Windows certificate store)
from app.series import prepare  # noqa: E402

MODEL = sys.argv[1] if len(sys.argv) > 1 else "mistralai/Timestral-123M"
CUTOFF = date(2026, 5, 24)

ch = load_data.client()
rows = ch.query(
    "SELECT player_id, date, minutes, goals, assists FROM appearances "
    "WHERE player_id = (SELECT player_id FROM players WHERE name = 'Harry Wilson' LIMIT 1) ORDER BY date"
).result_rows
series = prepare(
    [{"player_id": r[0], "date": r[1], "minutes": r[2], "goals": r[3], "assists": r[4]} for r in rows],
    before=CUTOFF,
)
s = next(iter(series.values()))
print(f"series: {len(s.values)} matches, {int(np.isnan(s.values).sum())} NaN, last 5: {np.round(s.values[-5:], 2)}")

from timestral import TimestralForecaster  # noqa: E402

t = time.time()
forecaster = TimestralForecaster.from_pretrained(MODEL)
print(f"loaded {MODEL} in {time.time() - t:.0f}s")
t = time.time()
f = forecaster.forecast(np.array(s.values, dtype="float32"), prediction_length=3)
print(f"forecast in {time.time() - t:.2f}s, quantiles shape {f.quantiles.shape}, levels {len(f.quantile_levels)}")
print("q10   ", np.round(np.asarray(f.quantile(0.1)).ravel(), 3))
print("median", np.round(np.asarray(f.median).ravel(), 3))
print("q90   ", np.round(np.asarray(f.quantile(0.9)).ravel(), 3))
