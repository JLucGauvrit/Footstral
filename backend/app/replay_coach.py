"""Émission et journalisation d'un avis à partir des données connues au cutoff."""

import json
import os
from contextlib import nullcontext
from datetime import datetime
from time import perf_counter
from uuid import uuid4

from .replay_forecast import CHECKPOINTS, forecast


MODEL = "mistral-large-4-0"
ACTION_NAMES = {
    "continue": "Continuer",
    "check_in": "Demander un retour à la joueuse",
    "prepare_substitute": "Préparer un remplacement",
}


def store(connection, run_id, kind, records):
    rows = [json.dumps({"run_id": run_id, "kind": kind, "sensor_at": str(at),
                        "payload": json.dumps(value, default=str, allow_nan=False)}, ensure_ascii=False)
            for at, value in records]
    if rows:
        connection.query("INSERT INTO replay_records (run_id, kind, sensor_at, payload) FORMAT JSONEachRow\n" + "\n".join(rows))


def local_advice(evidence, prediction):
    latest = evidence["window"]
    high_seconds = latest["hr_high_5m_s"]
    hr, distance = latest["hr_bpm"], latest["distance_m"]
    hr_s = f"{hr:.1f} bpm" if hr is not None else "FC indisponible"
    distance_s = f"{distance:.1f} m" if distance is not None else "distance indisponible"
    check_in = (high_seconds is not None and high_seconds >= 240) or hr is None or distance is None
    action = "check_in" if check_in else "continue"
    ends = {target: {q: values[-1] for q, values in channel.items()} for target, channel in prediction.items()}
    hr_end, distance_end = ends["hr_bpm"], ends["distance_m"]
    return {
        "action": action,
        "signal": f"Dernière tranche : {hr_s} et {distance_s}." + (
            f" FC ≥ 170 bpm pendant {high_seconds}/300 s." if high_seconds is not None else ""
        ),
        "forecast": (f"Dernière tranche à +{evidence['horizon_s'] / 60:g} min : "
                     f"{hr_end['q50']:.1f} bpm (q10–q90 {hr_end['q10']:.1f}–{hr_end['q90']:.1f}) et "
                     f"{distance_end['q50']:.1f} m (q10–q90 {distance_end['q10']:.1f}–{distance_end['q90']:.1f})."),
        "uncertainty": ("Vérifier au prochain arrêt si la joueuse signale une gêne ou si le staff observe "
                        "une difficulté à reprendre l’effort. Ce retour peut motiver de préparer un remplacement."),
        "source": "local_rule",
    }


def parse_advice(text):
    """Objet JSON de la réponse, même entouré de texte ou d'un bloc ```json."""
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("aucun objet JSON dans la réponse")
    try:
        return json.loads(text[start:end + 1])
    except json.JSONDecodeError as error:
        raise ValueError(f"JSON invalide ({error.msg})") from error


def mistral_advice(read_evidence, issue_forecast, callbacks):
    from langchain_core.messages import HumanMessage, SystemMessage, ToolMessage
    from langchain_mistralai import ChatMistralAI

    tools = {"read_evidence": read_evidence, "issue_forecast": issue_forecast}
    assistant = ChatMistralAI(model=MODEL, temperature=0).bind_tools(list(tools.values()))
    messages = [
        SystemMessage(content=(
            "Tu aides un coach pendant un replay d’effort. Appelle read_evidence et issue_forecast. "
            "Rends seulement un objet JSON avec action (continue, check_in ou prepare_substitute), "
            "signal (mesure chiffrée), forecast (dernière tranche, médiane et q10–q90 pour les deux cibles), "
            "uncertainty (ce qui pourrait changer la décision). Écris les trois textes en français et "
            "garde la probabilité de blessure inconnue. Le staff décide du remplacement. "
            "signal, forecast et uncertainty sont des phrases (chaînes de texte), jamais des objets : "
            "les chiffres vont dans le texte. Le JSON doit être valide, sans texte autour."
        )),
        HumanMessage(content="Comment l’effort va-t-il évoluer et quelle action recommandes-tu ?"),
    ]
    called = set()
    for _ in range(6):
        message = assistant.invoke(messages, config={"callbacks": callbacks})
        if not message.tool_calls:
            try:
                output = parse_advice(message.text)
                if called != tools.keys():
                    raise ValueError("appelle d'abord read_evidence et issue_forecast")
                if output.get("action") not in ACTION_NAMES:
                    raise ValueError("action doit valoir continue, check_in ou prepare_substitute")
                if not all(isinstance(output.get(key), str) and output[key] for key in ("signal", "forecast", "uncertainty")):
                    raise ValueError("signal, forecast et uncertainty doivent être des phrases non vides")
            except ValueError as error:  # JSON invalide (nombres à virgule, objet imbriqué…) : Mistral corrige
                messages += [message, HumanMessage(content=(
                    f"Réponse refusée : {error}. Renvoie uniquement l'objet JSON valide, avec des nombres "
                    "à point décimal, et signal, forecast et uncertainty écrits comme des phrases."))]
                continue
            return {key: output[key] for key in ("action", "signal", "forecast", "uncertainty")} | {"source": MODEL}
        messages.append(message)
        for call in message.tool_calls:
            name = call["name"]
            data = tools[name]()
            called.add(name)
            messages.append(ToolMessage(content=json.dumps(data, default=str), tool_call_id=call["id"]))
    raise ValueError("Mistral a dépassé le nombre d'appels prévu pour le replay.")


def issue_decision(connection, evidence, history, steps, checkpoint):
    run_id = str(uuid4())
    cutoff = evidence["window"]["end"]
    step = evidence["step_s"]
    connection.query("""
        CREATE TABLE IF NOT EXISTS replay_records (
            run_id UUID, kind LowCardinality(String), sensor_at String, payload String,
            recorded_at DateTime64(3, 'UTC') DEFAULT now64(3)
        ) ENGINE = MergeTree ORDER BY (run_id, kind, sensor_at)
    """)
    store(connection, run_id, "evidence", [(cutoff, evidence)])
    store(connection, run_id, "history", [(window.end, vars(window)) for window in history])
    issued = None
    timing = {}

    def read_evidence():
        """Lire les observations disponibles dans ClickHouse au cutoff de la demande."""
        start = perf_counter()
        result = connection.query(
            "SELECT payload FROM replay_records WHERE run_id = {run_id:UUID} AND kind = 'evidence' "
            "AND sensor_at <= {cutoff:String}", "JSONEachRow", params={"run_id": run_id, "cutoff": str(cutoff)},
        )
        timing["evidence_sql_ms"] = (perf_counter() - start) * 1000
        return json.loads(json.loads(str(result))["payload"])

    def issue_forecast():
        """Appeler Timestral depuis SQL pour prévoir FC moyenne et distance, avec q10, q50 et q90."""
        nonlocal issued
        if issued is None:
            issued = forecast(connection, checkpoint, history, steps)
        timing["timestral_sql_ms"] = issued[1]
        return {"checkpoint": checkpoint, "step_s": step, "quantiles": issued[0]}

    trace_url = None
    trace_status = "missing_credentials"
    mistral_status = "missing_credentials"
    observation = nullcontext()
    observability = None
    if os.getenv("LANGFUSE_PUBLIC_KEY") and os.getenv("LANGFUSE_SECRET_KEY"):
        try:
            from . import observability

            if observability.check():
                observation = observability.agent_run("soccermon-replay", input={"run_id": run_id, "cutoff": str(cutoff)})
                trace_status = "configured"
            else:
                trace_status = "authentication_failed"
        except Exception as error:
            trace_status = type(error).__name__

    with observation as trace:
        advice = None
        if os.getenv("MISTRAL_API_KEY"):
            start = perf_counter()
            try:
                advice = mistral_advice(read_evidence, issue_forecast, trace.callbacks if trace else [])
                mistral_status = "executed"
            except Exception as error:
                mistral_status = type(error).__name__
            timing["mistral_ms"] = (perf_counter() - start) * 1000
        if advice is None:
            advice = local_advice(read_evidence(), issue_forecast()["quantiles"])
        if trace:
            trace.set_output({"timing": timing, "advice_source": advice["source"], "action": advice["action"]})
            trace_url = trace.trace_url
    if trace_status == "configured":
        try:
            observability.flush()
            trace_status = "sent"
        except Exception as error:
            trace_status = type(error).__name__

    predictions, latency = issued
    issued_at = datetime.now().astimezone().isoformat()
    store(connection, run_id, "forecast", [(cutoff, {"issued_at": issued_at, "checkpoint": checkpoint,
                                                      "revision": CHECKPOINTS[checkpoint], "quantiles": predictions,
                                                      "step_s": step, "latency_ms": latency})])
    advice.update(action_label=ACTION_NAMES[advice["action"]], issued_at=issued_at, trace_url=trace_url,
                  injury_substitution_probability=None, injury_onset_probability=None,
                  mistral_status=mistral_status, langfuse_status=trace_status)
    store(connection, run_id, "advice", [(cutoff, advice)])
    return run_id, issued, advice
