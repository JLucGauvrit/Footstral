"""Prévision SoccerMon à la demande sur l’horloge du capteur."""

import logging
import os
from datetime import datetime, timedelta
from pathlib import Path
from threading import Lock
from typing import Literal

from clickhouse_connect.driver.exceptions import ClickHouseError
from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field


router = APIRouter(prefix="/api/replay", tags=["SoccerMon"])
logger = logging.getLogger(__name__)
database_lock = Lock()
repository = Path(__file__).resolve().parents[2]
STEP_S = 30
HORIZON_S = 300
Checkpoint = Literal["28M", "123M", "209M"]


class ForecastRequest(BaseModel):
    sensor_as_of: datetime
    player_id: str | None = None
    checkpoint: Checkpoint = "28M"


class MetricaHistoryRequest(BaseModel):
    slot: int = Field(ge=0)
    as_of_s: int = Field(ge=0)


class MetricaForecastRequest(MetricaHistoryRequest):
    checkpoint: Checkpoint = "28M"


@router.get("/bounds")
def replay_bounds(player_id: str | None = None, session_date: str = "2020-07-11"):
    """Première et dernière seconde disponibles pour synchroniser le replay cardio sur le match."""
    try:
        from . import db
        from .replay_data import PLAYER
    except ModuleNotFoundError as error:
        raise HTTPException(503, "Données SoccerMon indisponibles.") from error

    target_player = PLAYER if player_id is None else player_id
    try:
        rows = db.query(
            """
            SELECT min(time) AS min_time, max(time) AS max_time
            FROM soccermon_samples
            WHERE session_date = {session_date:Date}
              AND player_name = {player_name:String}
            """,
            {"session_date": session_date, "player_name": target_player},
        )
    except (ClickHouseError, RuntimeError) as error:
        logger.exception("Lecture des bornes SoccerMon impossible")
        raise HTTPException(503, "Bornes SoccerMon indisponibles.") from error
    row = rows[0] if rows else {}
    min_t, max_t = str(row.get("min_time") or "")[:8], str(row.get("max_time") or "")[:8]
    if not min_t or not max_t or min_t > max_t:
        raise HTTPException(404, "Aucune observation SoccerMon pour cette session.")
    return {"session_date": session_date, "player_id": target_player, "min_time": min_t, "max_time": max_t}


@router.post("/forecast")
def replay_forecast(request: ForecastRequest, response: Response):
    try:
        from chdb.session import Session

        from .replay_coach import issue_decision
        from .replay_data import PLAYER, prepare_replay
        from .replay_forecast import CHECKPOINTS, TARGETS
    except ModuleNotFoundError as error:
        logger.exception("Dépendance du replay SoccerMon absente")
        raise HTTPException(503, "Installer les dépendances de requirements-replay.txt.") from error

    cutoff = request.sensor_as_of
    player_id = PLAYER if request.player_id is None else request.player_id
    subjective_setting = os.getenv("FOOTSTRAL_SUBJECTIVE_ZIP")
    subjective = Path(subjective_setting) if subjective_setting else None
    database = Path(os.getenv("FOOTSTRAL_REPLAY_DB", repository / ".tmp/codex/replay-api/clickhouse"))
    try:
        _, known, evidence = prepare_replay(player_id, cutoff, STEP_S, HORIZON_S, subjective)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    except (ClickHouseError, RuntimeError) as error:
        logger.exception("Lecture de la table SoccerMon impossible")
        raise HTTPException(503, "Données SoccerMon indisponibles. Vérifier ClickHouse et la table soccermon_samples.") from error
    except OSError as error:
        logger.exception("Lecture des données SoccerMon impossible")
        raise HTTPException(503, "Données SoccerMon indisponibles.") from error

    history = list(known.values())
    steps = HORIZON_S // STEP_S
    checkpoint = request.checkpoint
    try:
        database.parent.mkdir(parents=True, exist_ok=True)
        with database_lock, Session(str(database)) as connection:
            run_id, (quantiles, latency), advice = issue_decision(connection, evidence, history, steps, checkpoint)
    except Exception as error:
        logger.exception("Émission de la prévision SoccerMon impossible")
        raise HTTPException(503, "Prévision indisponible. Vérifier le checkpoint Timestral et le stockage ClickHouse.") from error

    response.headers["Cache-Control"] = "no-store"
    period = timedelta(seconds=STEP_S)
    series = {
        target: {
            "history": [
                {"x": (window.end - cutoff).total_seconds(), "y": getattr(window, target), "window_end": window.end}
                for window in history[-20:]
            ],
            "forecast": [
                {"x": step * STEP_S, "window_end": cutoff + step * period,
                 **{q: values[step - 1] for q, values in quantiles[target].items()}}
                for step in range(1, steps + 1)
            ],
        } for target in TARGETS
    }
    return {
        "run_id": run_id, "player_id": player_id, "sensor_as_of": cutoff,
        "checkpoint": checkpoint, "checkpoint_revision": CHECKPOINTS[checkpoint], "latency_ms": latency,
        "step_s": STEP_S, "horizon_s": HORIZON_S, "window": evidence["window"],
        "series": series, "coach_advice": advice,
        "outcomes": {
            "match_id": None,
            "match_minute": None,
            "injury_substitution_within_5m": None,
            "injury_onset_within_5m": None,
            "injury_substitution_probability": None,
            "injury_onset_probability": None,
            "substitution_missing": "correspondance club/dépositaire, fixture FIKS et débuts de mi-temps sur l'horloge capteur",
            "onset_missing": "correspondance vérifiée avec le match et début de blessure documenté",
            "probability_missing": "événements appariés et calibration sur des matchs réservés",
        },
    }


def _metrica_tracking():
    data_dir = os.getenv("FOOTSTRAL_METRICA_DATA_DIR")
    if not data_dir:
        raise HTTPException(503, "Configurer FOOTSTRAL_METRICA_DATA_DIR avec les données du terrain de Direct.")
    try:
        from .metrica import load_tracking

        return load_tracking(Path(data_dir).resolve())
    except Exception as error:
        logger.exception("Chargement du tracking Metrica impossible")
        raise HTTPException(503, "Tracking Metrica indisponible ou illisible.") from error


@router.get("/metrica/match")
def metrica_match():
    """Métadonnées du match Metrica : postes, mi-temps, remplacements réels."""
    metadata, _ = _metrica_tracking()
    from .metrica import MIN_WINDOWS

    keys = ("source", "fps", "duration", "secondHalf", "slots", "slotPlayers", "realSubs", "goals")
    return {key: metadata.get(key) for key in keys} | {
        "step_s": STEP_S, "horizon_s": HORIZON_S, "min_windows": MIN_WINDOWS,
    }


@router.post("/metrica/history")
def metrica_history(request: MetricaHistoryRequest):
    """Distance observée par tranche jusqu'à `as_of_s`, sans prévision.

    Sert de vérité terrain au backtest : l'historique à `t + horizon` contient
    les tranches réellement parcourues que la prévision émise à `t` visait."""
    metadata, frames = _metrica_tracking()
    from .metrica import distance_history

    try:
        history, stint_start, context_start = distance_history(metadata, frames, request.slot, request.as_of_s)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    return {
        "slot": request.slot, "as_of_s": request.as_of_s,
        "stint_start_s": stint_start, "context_start_s": context_start,
        "step_s": STEP_S, "series": {"distance_m": {"history": history}},
    }


@router.post("/metrica/forecast")
def metrica_forecast(request: MetricaForecastRequest, response: Response):
    data_dir = os.getenv("FOOTSTRAL_METRICA_DATA_DIR")
    if not data_dir:
        raise HTTPException(503, "Configurer FOOTSTRAL_METRICA_DATA_DIR avec les données du terrain de Direct.")
    try:
        from chdb.session import Session

        from .metrica import distance_history, load_tracking
        from .replay_forecast import CHECKPOINTS, forecast_targets

        metadata, frames = load_tracking(Path(data_dir).resolve())
    except Exception as error:
        logger.exception("Chargement du tracking Metrica impossible")
        raise HTTPException(503, "Tracking Metrica indisponible ou illisible.") from error

    try:
        history, stint_start, context_start = distance_history(metadata, frames, request.slot, request.as_of_s)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error

    steps = HORIZON_S // STEP_S
    checkpoint = request.checkpoint
    try:
        with database_lock, Session() as connection:
            quantiles, latency = forecast_targets(connection, checkpoint, {"distance_m": [row["y"] for row in history]}, steps)
    except Exception as error:
        logger.exception("Prévision Metrica indisponible")
        raise HTTPException(503, "Prévision Metrica indisponible. Vérifier le checkpoint Timestral.") from error

    forecast = [
        {"x": step * STEP_S, "end_s": request.as_of_s + step * STEP_S,
         **{q: values[step - 1] for q, values in quantiles["distance_m"].items()}}
        for step in range(1, steps + 1)
    ]
    response.headers["Cache-Control"] = "no-store"
    return {
        "source": metadata["source"], "slot": request.slot, "position": metadata["slots"][request.slot],
        "player_id": None if stint_start else metadata["slotPlayers"][request.slot],
        "as_of_s": request.as_of_s, "stint_start_s": stint_start, "context_start_s": context_start,
        "checkpoint": checkpoint, "checkpoint_revision": CHECKPOINTS[checkpoint], "latency_ms": latency,
        "step_s": STEP_S, "horizon_s": HORIZON_S,
        "series": {"distance_m": {"history": history[-10:], "forecast": forecast}},
    }
