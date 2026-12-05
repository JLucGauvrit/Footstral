"""Load Guard pipeline.

orchestrator (Large) -> data agent (SQL) -> risk rules (code) -> forecast agent (Timestral)
  -> drafter (Large) -> guardrail (code, falls back to a rule-based plan) -> critic (Small)
  -> drafter message (Large) -> judge (Small) -> plan saved as `pending` for a human.

The LLMs never compute a number: every figure they cite comes from SQL, the rules or Timestral.
"""

import json
import logging
import os
import re
import time
import uuid
from datetime import date, datetime, timezone

import numpy as np

from . import db, features as features_mod, observability
from .critic import flags as critic_flags
from .fallback import build as fallback_build
from .guardrail import check
from .plan import FORMATION, MAX_SUBS, Plan, Player, Selection
from .risk import SUB_CAP, Features, assess
from .series import prepare

log = logging.getLogger(__name__)

LARGE = os.getenv("MISTRAL_MODEL", "mistral-large-latest")
SMALL = os.getenv("MISTRAL_SMALL_MODEL", "mistral-small-latest")
TIMESTRAL = os.getenv("TIMESTRAL_MODEL", "Timestral-123M")
HORIZON = 3
CONTEXT = 150

STORAGE_ERRORS: list[str] = []  # reset at the start of each run

# USD per million tokens (input, output): docs.mistral.ai/inference/pricing
PRICES = {"large": (0.7, 2.1), "small": (0.15, 0.6)}


LLM_ATTEMPTS = 3


class LLMError(RuntimeError):
    """A Mistral call kept failing after retries."""


class Meter:
    """Counts tokens and turns them into dollars, per run."""

    def __init__(self):
        self.calls: list[dict] = []

    def add(self, agent: str, model: str, tokens_in: int, tokens_out: int) -> None:
        kind = "large" if "large" in model else "small"
        usd = (tokens_in * PRICES[kind][0] + tokens_out * PRICES[kind][1]) / 1_000_000
        self.calls.append({"agent": agent, "model": model, "in": tokens_in, "out": tokens_out, "usd": usd})

    @property
    def usd(self) -> float:
        return sum(c["usd"] for c in self.calls)


def reply_text(content) -> str:
    """Mistral may answer with a string or a list of blocks (text, thinking...). Keep the text, drop code fences."""
    if isinstance(content, list):
        content = "".join(
            b if isinstance(b, str) else b.get("text", "") for b in content if isinstance(b, str) or b.get("type") == "text"
        )
    content = content.strip()
    if content.startswith("```"):
        content = content.split(chr(10), 1)[1].rsplit("```", 1)[0]
    return content


def ask(agent: str, model: str, system: str, user: str, meter: Meter, callbacks: list) -> dict:
    """One LLM call that must answer in JSON."""
    from langchain_mistralai import ChatMistralAI

    # Large 4 is a reasoning model: long thinking makes calls slow (and the network cuts very long ones), so keep it short
    effort = os.getenv("REASONING_EFFORT_LARGE", "low") if "large" in model else "none"
    llm = ChatMistralAI(model=model, temperature=0.1, model_kwargs={"reasoning_effort": effort}).bind(
        response_format={"type": "json_object"}
    )
    last: Exception | None = None
    for attempt in range(LLM_ATTEMPTS):  # the API sometimes answers 5xx, or the model returns broken JSON
        try:
            msg = llm.invoke([("system", system), ("human", user)], config={"callbacks": callbacks, "run_name": agent})
            usage = getattr(msg, "usage_metadata", None) or {}
            meter.add(agent, model, usage.get("input_tokens", 0), usage.get("output_tokens", 0))
            return json.loads(reply_text(msg.content))
        except Exception as exc:  # noqa: BLE001
            last = exc
            log.warning("%s: attempt %d/%d failed: %s", agent, attempt + 1, LLM_ATTEMPTS, str(exc)[:160])
            time.sleep(2 * (attempt + 1))
    raise LLMError(f"{agent}: the Mistral API failed {LLM_ATTEMPTS} times ({str(last)[:160]})")


# --------------------------------------------------------------------------- forecast agent
_forecaster = None


def forecaster():
    global _forecaster
    if _forecaster is None:
        from timestral import TimestralForecaster

        _forecaster = TimestralForecaster.from_pretrained(f"mistralai/{TIMESTRAL}")
    return _forecaster


def forecast_agent(player_ids: list[int], cutoff: date) -> dict[int, dict]:
    """Timestral forecast of the next match for each player: q10, point (mean of the 21 quantiles), q90."""
    if not player_ids:
        return {}
    rows = db.query(
        "SELECT player_id, date, minutes, goals, assists FROM appearances "
        "WHERE player_id IN {ids:Array(UInt32)} AND date < {cutoff:Date} ORDER BY player_id, date",
        {"ids": player_ids, "cutoff": cutoff},
    )
    series = prepare(rows, before=cutoff)
    ids = [pid for pid in player_ids if pid in series]
    width = max(min(len(series[pid].values), CONTEXT) for pid in ids)
    x = np.full((len(ids), width), np.nan, dtype="float32")
    for k, pid in enumerate(ids):
        ctx = series[pid].values[-CONTEXT:]
        x[k, width - len(ctx):] = ctx
    f = forecaster().forecast(x, prediction_length=HORIZON)
    q = f.quantiles.numpy()[:, 0]  # (players, steps, 21)
    levels = list(f.quantile_levels)
    near = lambda target: levels.index(min(levels, key=lambda v: abs(v - target)))  # noqa: E731
    i10, i90 = near(0.1), near(0.9)
    out = {}
    for k, pid in enumerate(ids):
        out[pid] = {
            "q10": float(q[k][0][i10]), "point": float(q[k][0].mean()), "q90": float(q[k][0][i90]),
            "steps": [{"step": s + 1, "q10": float(q[k][s][i10]), "median": float(q[k][s][near(0.5)]),
                       "q90": float(q[k][s][i90]), "mean": float(q[k][s].mean())} for s in range(HORIZON)],
        }
    return out


# --------------------------------------------------------------------------- helpers
def build_players(feats: list[dict], forecasts: dict[int, dict]) -> list[Player]:
    players = []
    for f in feats:
        fc = forecasts.get(f["player_id"])
        risk = assess(Features(f["load_28d_min"], f["matches_last_10d"], f["days_since_injury"]))
        players.append(Player(
            id=str(f["player_id"]), name=f["name"], position=f["position"], risk=risk,
            season_minutes=int(f["season_minutes"]),
            forecast_median=fc["point"] if fc else None,
            forecast_q10=fc["q10"] if fc else None, forecast_q90=fc["q90"] if fc else None,
        ))
    return players


def table(players: list[Player]) -> list[dict]:
    """What the LLMs are allowed to see and cite."""
    return [{
        "player_id": p.id, "name": p.name, "position": p.position, "risk": p.risk.level,
        "minute_cap": p.risk.cap, "risk_reasons": p.risk.reasons, "season_minutes": p.season_minutes,
        "forecast_goals_assists_per90": None if p.forecast_median is None else round(p.forecast_median, 2),
        "forecast_range_q10_q90": None if p.forecast_q10 is None else [round(p.forecast_q10, 2), round(p.forecast_q90, 2)],
    } for p in players]


def parse_plan(raw: dict, players: list[Player]) -> Plan | None:
    try:
        sel = [Selection(str(s["player_id"]), s["role"], int(s["minutes"])) for s in raw["selections"]]
    except (KeyError, TypeError, ValueError):
        return None
    listed = {s.player_id for s in sel}
    sel += [Selection(p.id, "rest", 0) for p in players if p.id not in listed]  # anyone the LLM forgot rests
    return Plan([s for s in sel if s.role in ("start", "sub", "rest")])


def plan_view(plan: Plan, players: list[Player]) -> list[dict]:
    by_id = {p.id: p for p in players}
    order = {"start": 0, "sub": 1, "rest": 2}
    out = []
    for s in sorted(plan.selections, key=lambda s: (order[s.role], by_id[s.player_id].position)):
        p = by_id[s.player_id]
        out.append({
            "player_id": p.id, "name": p.name, "position": p.position, "role": s.role, "minutes": s.minutes,
            "risk": p.risk.level, "minute_cap": p.risk.cap, "risk_reasons": p.risk.reasons,
            "forecast": None if p.forecast_median is None else
            {"point": round(p.forecast_median, 2), "q10": round(p.forecast_q10, 2), "q90": round(p.forecast_q90, 2)},
        })
    return out


def latest_backtest() -> dict:
    """The held-out numbers for the model in use: error of the median vs 'last value', ranking quality of the mean."""
    try:
        rows = db.query(
            "SELECT point_forecast, ratio_vs_last, spearman FROM backtest_results WHERE model = {m:String} "
            "ORDER BY made_at DESC LIMIT 1 BY point_forecast", {"m": TIMESTRAL})
        by = {r["point_forecast"]: r for r in rows}
        return {
            "mae_ratio_median": by.get("median", {}).get("ratio_vs_last"),
            "ranking_corr_mean": by.get("mean_of_quantiles", {}).get("spearman"),
        }
    except Exception:  # noqa: BLE001
        return {"mae_ratio_median": None, "ranking_corr_mean": None}


# --------------------------------------------------------------------------- the run
RULES = (
    "Formation 4-3-3: exactly 1 GK, 4 DEF, 3 MID, 3 ATT start. At most 5 substitutes, each at most "
    f"{SUB_CAP} minutes. Nobody plays more than minute_cap. A player with risk=red must have role rest and 0 minutes. "
    "Every player of the table appears exactly once. Roles: start, sub, rest."
)


def run(question: str, club_id: int, cutoff: date, store, club_name: str = "") -> dict:
    run_id = uuid.uuid4().hex[:12]
    STORAGE_ERRORS.clear()
    meter = Meter()
    t0 = time.time()
    outputs: list[tuple[str, dict]] = []  # (agent, output) saved to ClickHouse `agent_outputs`

    with observability.agent_run("load-guard", input={"question": question, "club_id": club_id, "cutoff": str(cutoff)}) as lf:
        cb = lf.callbacks

        # orchestrator: plans the work (Large)
        orch = ask("orchestrator", LARGE,
                   "You are the orchestrator of Load Guard, a pre-match assistant for a football coach. Agents you can "
                   "delegate to: data_agent (SQL: workload and injuries), forecast_agent (Timestral: goals+assists per 90 "
                   "for the next match), critic (checks wide ranges), drafter (writes the plan). A human approves the plan. "
                   'Answer JSON: {"steps": [{"agent": str, "task": str}], "focus": str}.',
                   f"Question from the coach: {question}\nClub: {club_name or club_id}. Reference date: {cutoff}.", meter, cb)
        outputs.append(("orchestrator", orch))

        # data agent: SQL features (no LLM, one SQL tool)
        with observability.step("data_agent.sql.squad_features", {"club_id": club_id, "cutoff": str(cutoff)}) as st:
            feats = features_mod.squad_features(club_id, cutoff)
            st["output"] = {"players": len(feats)}
        if len(feats) < 16:
            raise ValueError(f"only {len(feats)} players found for club {club_id} before {cutoff}")
        outputs.append(("data_agent", {"players": len(feats), "sql": "features.SQUAD_FEATURES_SQL"}))

        # forecast agent: Timestral for attackers and midfielders (no LLM)
        fc_ids = [f["player_id"] for f in feats if f["position"] in ("MID", "ATT")]
        with observability.step("forecast_agent.timestral", {"model": TIMESTRAL, "players": len(fc_ids), "horizon": HORIZON}) as st:
            forecasts = forecast_agent(fc_ids, cutoff)
            st["output"] = {str(k): {"q10": round(v["q10"], 3), "point": round(v["point"], 3), "q90": round(v["q90"], 3)}
                            for k, v in forecasts.items()}
        outputs.append(("forecast_agent", {"model": TIMESTRAL, "forecasts": len(forecasts)}))
        _save_forecasts(forecasts, run_id, cutoff)

        players = build_players(feats, forecasts)
        facts = table(players)

        # drafter proposes a lineup (Large); the guardrail checks it in code
        draft = ask("drafter_plan", LARGE,
                    "You are the drafter of Load Guard. Choose the lineup for the next match from the table. Prefer, in each "
                    "position, healthy players with the higher forecast and a narrow range; respect every rule. " + RULES +
                    ' Answer JSON: {"selections": [{"player_id": str, "role": "start|sub|rest", "minutes": int}]}.',
                    json.dumps(facts, ensure_ascii=False), meter, cb)
        outputs.append(("drafter_plan", draft))
        plan = parse_plan(draft, players)
        violations = ["unreadable plan"] if plan is None else check(plan, players)
        used_fallback = bool(violations)
        if used_fallback:
            plan = fallback_build(players)
        caps_ok = not used_fallback
        outputs.append(("guardrail", {"violations": violations, "used_fallback": used_fallback}))
        view = plan_view(plan, players)

        # critic (Small): flags what the human should look at
        # the checks are computed in code (trustworthy); the small model only summarises them for the staff
        checks = critic_flags(view)
        critic = ask("critic", SMALL,
                     "You are the critic of Load Guard. You receive the checks computed on the final lineup. Write 'summary': "
                     "at most 2 sentences in French telling the staff what to look at first. Use only these checks and their "
                     "numbers, add nothing, and never mention check numbers. If there are no checks, say there is nothing to flag. "
                     'Answer JSON: {"verdict": "ok|caution", "summary": str}.',
                     json.dumps({"checks": checks}, ensure_ascii=False), meter, cb)
        critic["flags"] = checks
        # the model sometimes refers to "check #1": meaningless to a coach, so remove it
        critic["summary"] = re.sub(r"\s*\(?\bchecks?\s*#?\d+\)?", "", str(critic.get("summary", "")), flags=re.I).strip()
        outputs.append(("critic", critic))

        # drafter writes the sentence for the coach (Large)
        msg = ask("drafter_message", LARGE,
                  "Write a short summary for the coach in French: 3 to 4 sentences, no list of every player (the screen already "
                  "shows the full lineup). Give the 2 or 3 decisions that matter most: the attackers or midfielders who start with "
                  "their forecast, who rests and why (injury, load), who is limited. End with the main uncertainty. "
                  "A forecast is an 'expected value' of goals plus assists per 90 minutes; it can sit "
                  "above the q10-q90 range because rare big games pull it up, so call it 'valeur attendue'. Every forecast number "
                  "must be followed by its q10-q90 range, never alone. "
                  "Use only numbers present in the data. Do not claim that rotating prevents injuries. "
                  "For each substitute, state the minutes of the plan (the 'minutes' field, at most 30), never his cap. "
                  + ("The lineup comes from the rule-based fallback because the first proposal broke a rule; say it briefly. " if used_fallback else "")
                  + 'Answer JSON: {"message": str}.',
                  json.dumps({"lineup": view, "critic_flags": critic.get("flags", [])}, ensure_ascii=False), meter, cb)
        message = msg["message"]
        outputs.append(("drafter_message", msg))

        # judge (Small): is every number grounded in the data?
        judge = ask("judge", SMALL,
                    "You grade a message strictly. Check that every number in the message appears in the data given (rounding "
                    "to 2 decimals allowed), that no forecast appears without its range, and that the minutes the message gives "
                    "each player match the 'minutes' field of the lineup (a substitute never plays more than his 'minutes'). "
                    "Subtract 0.25 for each mistake found. "
                    'Answer JSON: {"score": float between 0 and 1, "reason": str}.',
                    json.dumps({"data": view, "message": message}, ensure_ascii=False), meter, cb)
        grounded = float(judge.get("score", 0))
        outputs.append(("judge", judge))

        # evaluations and cost on the trace
        lf.score("caps_respected", 1.0 if caps_ok else 0.0, "; ".join(violations)[:500] or None)
        lf.score("grounded_numbers", grounded, str(judge.get("reason", ""))[:500])
        bt = latest_backtest()
        if bt["mae_ratio_median"] is not None:
            lf.score("mae_ratio_vs_last_value", bt["mae_ratio_median"], f"{TIMESTRAL} median, 2025/26 held-out, lower is better")
        if bt["ranking_corr_mean"] is not None:
            lf.score("ranking_corr", bt["ranking_corr_mean"], f"{TIMESTRAL} expected value vs actual, Spearman, higher is better")
        lf.score("cost_usd", meter.usd, "tokens x Mistral list price")

        result_plan = {
            "run_id": run_id, "question": question, "club_id": club_id, "club": club_name, "cutoff": str(cutoff),
            "message": message, "lineup": view, "critic": critic, "orchestrator": orch,
            "used_fallback": used_fallback, "guardrail_violations": violations,
            "timestral_model": TIMESTRAL,
        }
        record = store.create(result_plan)
        _save_outputs(run_id, outputs, lf.trace_id or "")
        result = {
            "plan_id": record["id"], "state": record["state"], "plan": result_plan,
            "cost_usd": round(meter.usd, 5), "storage_errors": list(STORAGE_ERRORS), "llm_calls": meter.calls, "seconds": round(time.time() - t0, 1),
            "scores": {"caps_respected": 1.0 if caps_ok else 0.0, "grounded_numbers": grounded,
                       "mae_ratio_vs_last_value": bt["mae_ratio_median"], "ranking_corr": bt["ranking_corr_mean"]},
        }
        lf.set_output({"plan_id": record["id"], "cost_usd": result["cost_usd"], "scores": result["scores"]})
    observability.flush()
    result["trace_url"] = lf.trace_url
    return result


# --------------------------------------------------------------------------- persistence
def _save_forecasts(forecasts: dict[int, dict], run_id: str, cutoff: date) -> None:
    rows = [[run_id, datetime.now(timezone.utc).replace(tzinfo=None), TIMESTRAL, pid, cutoff, s["step"], s["q10"], s["median"], s["q90"], s["mean"]]
            for pid, f in forecasts.items() for s in f["steps"]]
    try:
        db.get_client().insert("forecasts", rows, column_names=["run_id", "made_at", "model", "player_id", "origin_date", "step", "q10", "median", "q90", "mean"])
    except Exception as exc:  # noqa: BLE001  (a storage hiccup must not lose the plan, but must be seen)
        log.error("could not store forecasts in ClickHouse: %s", exc)
        STORAGE_ERRORS.append(f"forecasts: {exc}")


def _save_outputs(run_id: str, outputs: list[tuple[str, dict]], trace_id: str) -> None:
    try:
        db.get_client().insert("agent_outputs", [[run_id, a, json.dumps(o, ensure_ascii=False), trace_id] for a, o in outputs],
                               column_names=["run_id", "agent", "output", "trace_id"])
    except Exception as exc:  # noqa: BLE001
        log.error("could not store agent outputs in ClickHouse: %s", exc)
        STORAGE_ERRORS.append(f"agent_outputs: {exc}")
