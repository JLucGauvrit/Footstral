import os
from contextlib import asynccontextmanager
from datetime import date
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


@app.post("/api/loadguard/run")
def loadguard_run(req: LoadGuardRequest):
    """Run the Load Guard agents and save the proposed plan as `pending` for a human."""
    from . import pipeline  # imported here so the API starts even where Timestral is not installed

    try:
        return pipeline.run(req.question, req.club_id, req.cutoff, plan_store, club_name=req.club_name)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except pipeline.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.get("/api/backtest")
def backtest_results():
    """Latest held-out backtest per model and point forecast (written by scripts/run_backtest.py)."""
    return db.query(
        "SELECT model, point_forecast, mae, mae_last_value, mae_mean_last_5, ratio_vs_last, coverage_q10_q90, spearman, "
        "n_cases, n_players, n_origins, made_at FROM backtest_results ORDER BY made_at DESC LIMIT 1 BY model, point_forecast"
    )
