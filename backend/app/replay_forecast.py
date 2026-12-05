"""Prévision Timestral sur CPU, appelable depuis ClickHouse embarqué."""

import json
from functools import lru_cache
from time import perf_counter

import numpy as np
import torch
from chdb import func
from chdb.sqltypes import INT64, STRING
from timestral import TimestralForecaster


CHECKPOINTS = {
    "28M": "49b26409ac87b5935539a5d8ffe7f397b720db47",
    "123M": "5a147287addda85f6acd8da3fb8858fe9af7e8f7",
    "209M": "9874d252ab0aae16f7f7c999f98f98d6ad7d8365",
}
TARGETS = ("hr_bpm", "distance_m")
QUANTILES = (("q10", 0.1), ("q50", 0.5), ("q90", 0.9))


@lru_cache(maxsize=1)
def load_checkpoint(checkpoint):
    torch.set_num_threads(4)
    return TimestralForecaster.from_pretrained(
        f"mistralai/Timestral-{checkpoint}", revision=CHECKPOINTS[checkpoint], device="cpu", token=False,
    )


@func([STRING, STRING, INT64], STRING)
def timestral_forecast(checkpoint, context_json, steps):
    series = json.loads(context_json)
    context = np.asarray(list(series.values()), dtype=np.float32)[None, :, :]
    result = load_checkpoint(checkpoint).forecast(context, prediction_length=steps)
    return json.dumps({
        target: {
            key: result.quantile(q)[0, i].clamp_min(0).tolist() for key, q in QUANTILES
        } for i, target in enumerate(series)
    }, allow_nan=False)


def forecast(connection, checkpoint, history, steps):
    context = {target: [getattr(window, target) for window in history] for target in TARGETS}
    return forecast_targets(connection, checkpoint, context, steps)


def forecast_targets(connection, checkpoint, context, steps):
    if not context or not all(any(value is not None for value in channel) for channel in context.values()):
        raise ValueError("Chaque série doit avoir un historique observable.")
    load_checkpoint(checkpoint)
    start = perf_counter()
    result = connection.query(
        "SELECT timestral_forecast({checkpoint:String}, {context:String}, {steps:Int64}) AS quantiles",
        "JSONEachRow", params={"checkpoint": checkpoint, "context": json.dumps(context), "steps": str(steps)},
    )
    return json.loads(json.loads(str(result))["quantiles"]), (perf_counter() - start) * 1000
