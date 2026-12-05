"""Run the whole Load Guard pipeline once on real data and print the result (live test, uses Mistral credits)."""
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
import load_data  # noqa: E402,F401  (loads .env and the Windows certificate store)
from app import db, pipeline  # noqa: E402
from app.plan_store import ClickHousePlanStore  # noqa: E402

store = ClickHousePlanStore(db.get_client())
r = pipeline.run("Composition pour le prochain match ?", 931, date(2026, 5, 24), store, club_name="Fulham")
p = r["plan"]
print("plan_id", r["plan_id"], r["state"], "| seconds", r["seconds"], "| cost $", r["cost_usd"], "| fallback", p["used_fallback"])
print("scores", r["scores"])
print("storage_errors", r["storage_errors"])
print("trace", r["trace_url"])
print("violations", p["guardrail_violations"])
print("\nMESSAGE:", p["message"])
print("\nLINEUP")
for l in p["lineup"]:
    fc = l["forecast"]
    f = f'{fc["point"]} ({fc["q10"]}-{fc["q90"]})' if fc else "-"
    print(f'  {l["role"]:<5} {l["position"]:<3} {l["name"][:22]:<22} {l["minutes"]:>2}/{l["minute_cap"]:<2} {l["risk"]:<6} {f}')
print("\nCRITIC", p["critic"])
print("LLM calls", [(c["agent"], c["model"], c["in"], c["out"]) for c in r["llm_calls"]])
