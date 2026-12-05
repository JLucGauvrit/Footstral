import copy
import json
import os
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from . import db, observability
from .agent import get_chain
from .replay_api import router as replay_router
from .plan_store import ClickHousePlanStore, InMemoryStore
from .plans_api import create_router


@asynccontextmanager
async def lifespan(_app):
    yield
    observability.flush()


app = FastAPI(title="Footstral API", lifespan=lifespan)
app.include_router(replay_router)
if frontend_origin := os.getenv("FOOTSTRAL_FRONTEND_ORIGIN"):
    app.add_middleware(
        CORSMiddleware, allow_origins=[frontend_origin], allow_methods=["GET", "POST"], allow_headers=["Content-Type"],
    )

# Plans and human approval live in ClickHouse when it is configured, in memory otherwise.
plan_store = ClickHousePlanStore(db.get_client()) if os.getenv("CLICKHOUSE_HOST") else InMemoryStore()
app.include_router(create_router(plan_store))


class AgentRequest(BaseModel):
    question: str
    session_id: Optional[str] = None


class AgentResponse(BaseModel):
    answer: str
    trace_url: Optional[str] = None


@app.get("/api/health")
def health():
    return {"status": "ok", "langfuse": observability.ENABLED}


@app.get("/api/clickhouse/ping")
def clickhouse_ping():
    try:
        rows = db.query("SELECT version() AS version")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=503, detail=f"ClickHouse injoignable : {exc}")
    return rows[0]


@app.get("/api/langfuse/ping")
def langfuse_ping():
    if not observability.ENABLED:
        raise HTTPException(status_code=503, detail="Clés Langfuse absentes")
    try:
        ok = observability.check()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=503, detail=f"Langfuse injoignable : {exc}")
    if not ok:
        raise HTTPException(status_code=503, detail="Clés Langfuse refusées")
    return {"status": "ok"}


@app.post("/api/agent/run", response_model=AgentResponse)
def agent_run(req: AgentRequest):
    with observability.agent_run("agent-run", input=req.model_dump(), session_id=req.session_id) as run:
        try:
            answer = get_chain().invoke({"question": req.question}, config={"callbacks": run.callbacks})
        except Exception as exc:  # noqa: BLE001
            run.set_output({"error": str(exc)})
            observability.flush()
            raise HTTPException(status_code=502, detail=f"Échec de l'appel Mistral : {exc}")
        run.set_output(answer)
    observability.flush()
    return AgentResponse(answer=answer, trace_url=run.trace_url)



class LoadGuardRequest(BaseModel):
    question: str = "Composition pour le prochain match ?"
    club_id: int = 931  # Fulham
    club_name: str = "Fulham"
    cutoff: date = date(2026, 5, 24)  # the simulated "now": only earlier matches are known
    force: bool = False


_LG_CACHE_PATH = Path(os.getenv("LOADGUARD_CACHE_PATH", "/tmp/footstral_loadguard_cache.json"))


def _load_lg_cache() -> tuple[dict[str, dict], str | None]:
    try:
        raw = json.loads(_LG_CACHE_PATH.read_text(encoding="utf-8"))
        entries = raw.get("entries") if isinstance(raw, dict) else None
        latest = raw.get("latest") if isinstance(raw, dict) else None
        if isinstance(entries, dict):
            return entries, latest if isinstance(latest, str) else None
    except Exception:  # noqa: BLE001
        pass
    return {}, None


_lg_cache, _lg_latest_key = _load_lg_cache()


def _save_lg_cache() -> None:
    try:
        _LG_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        _LG_CACHE_PATH.write_text(
            json.dumps({"latest": _lg_latest_key, "entries": _lg_cache}, ensure_ascii=False),
            encoding="utf-8",
        )
    except Exception:  # noqa: BLE001
        pass


def _lg_key(req: LoadGuardRequest) -> str:
    return f"{req.club_id}:{req.cutoff}:{req.question.strip().lower()}"


def _cached_run(entry: dict, fresh_plan: bool = True) -> dict:
    out = copy.deepcopy(entry)
    if fresh_plan or plan_store.get(out.get("plan_id", "")) is None:
        record = plan_store.create(out["plan"])
        out["plan_id"] = record["id"]
        out["state"] = record["state"]
    else:
        record = plan_store.get(out["plan_id"])
        out["state"] = record["state"]
    out["cached"] = True
    return out


@app.post("/api/loadguard/run")
def loadguard_run(req: LoadGuardRequest):
    """Run the Load Guard agents (or return cached response) and save the plan as `pending`."""
    global _lg_latest_key
    key = _lg_key(req)
    if not req.force and key in _lg_cache:
        _lg_latest_key = key
        return _cached_run(_lg_cache[key], fresh_plan=True)

    from . import pipeline  # imported here so the API starts even where Timestral is not installed

    try:
        res = pipeline.run(req.question, req.club_id, req.cutoff, plan_store, club_name=req.club_name)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except pipeline.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    _lg_cache[key] = copy.deepcopy(res)
    _lg_latest_key = key
    _save_lg_cache()
    return res


@app.get("/api/loadguard/latest")
def loadguard_latest():
    """Return the most recent cached Load Guard result if available, so presentations load instantly."""
    if not _lg_latest_key or _lg_latest_key not in _lg_cache:
        return {"available": False}
    return {"available": True, "result": _cached_run(_lg_cache[_lg_latest_key], fresh_plan=False)}


@app.get("/api/backtest")
def backtest_results():
    """Latest held-out backtest per model and point forecast (written by scripts/run_backtest.py)."""
    return db.query(
        "SELECT model, point_forecast, mae, mae_last_value, mae_mean_last_5, ratio_vs_last, coverage_q10_q90, spearman, "
        "n_cases, n_players, n_origins, made_at FROM backtest_results ORDER BY made_at DESC LIMIT 1 BY model, point_forecast"
    )
