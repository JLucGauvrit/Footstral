<div align="center">

# ⚽ Footstral

**Forecast player fatigue from live tracking data and turn it into a coaching decision before fatigue becomes injury.**

[![Deploy](https://github.com/JLucGauvrit/Footstral/actions/workflows/deploy.yml/badge.svg)](https://github.com/JLucGauvrit/Footstral/actions/workflows/deploy.yml)
![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-LangChain-009688?logo=fastapi&logoColor=white)
![Mistral](https://img.shields.io/badge/Mistral-Large%20%2B%20Timestral-FA520F)
![ClickHouse](https://img.shields.io/badge/ClickHouse-Cloud-FFCC01?logo=clickhouse&logoColor=black)
![Langfuse](https://img.shields.io/badge/Langfuse-traced-0A0A0A)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

*Built in one day at the **Ahead of Time** hackathon by Mistral × ClickHouse, Paris, December 5, 2026.*

</div>

---

## 🎬 Demo

https://github.com/JLucGauvrit/Footstral/raw/main/footstral_demo.mp4

> If the player doesn't load, [▶ watch the demo here](footstral_demo.mp4).

## 💡 What it does

| | Step | How |
|---|---|---|
| 📈 | **Forecast** | **Timestral** (28M / 123M / 209M) predicts each player's heart rate and running distance over the next minutes, with q10 / q50 / q90 uncertainty bands. |
| 🧠 | **Prescribe** | A **Mistral Large** agent reads the evidence and the forecast through tool calls and returns one decision: *continue*, *check in*, or *prepare a substitute*. |
| 🗄️ | **Store** | Raw sensor data, forecasts, decisions and the staff's approvals all live in **ClickHouse Cloud**. |
| 🔍 | **Trace** | Every agent run is one **Langfuse** trace, with scores (grounded numbers, caps respected, cost). |

Two agents share this stack:

- **Live coach** (in-match): watches a replayed real match (Metrica Sports tracking, SoccerMon wearables) and flags players whose output is dropping.
- **Load Guard** (pre-match): proposes who starts, who comes on around the 60th minute and who rests, then waits for staff approval.

## 🧩 How the agents work

```mermaid
flowchart LR
    CH[("🗄️ ClickHouse Cloud<br/>sensor samples · match history<br/>load · injuries")]

    subgraph LIVE["⚡ Live coach · in-match"]
        direction TB
        A1["Mistral Large<br/>tool-calling agent"]
        T1["read_evidence"]
        T2["issue_forecast<br/>→ Timestral"]
        A1 --> T1 & T2
    end

    subgraph LG["🛡️ Load Guard · pre-match"]
        direction TB
        O["Orchestrator<br/>Mistral Large"]
        D["Data agent · SQL"]
        R["Risk rules · code"]
        F["Forecast agent<br/>Timestral"]
        W["Writer<br/>Mistral Large"]
        G["Guardrail + critic<br/>code + small model"]
        J["Judge · small model<br/>numbers grounded?"]
        O --> D --> R --> F --> W --> G --> J
    end

    CH -- "evidence" --> T1
    CH -- "28-day load, injuries" --> D
    T1 & T2 --> V1["continue / check_in /<br/>prepare_substitute"]
    J --> P["Line-up plan<br/>⏳ pending"]
    P --> S{"👤 Staff<br/>approve / reject"}

    V1 -- "forecasts + decision" --> CH
    F -- "quantile forecasts" --> CH
    S -- "action_log" --> CH

    LIVE -.->|1 trace per run| LF["🔍 Langfuse"]
    LG -.->|1 trace per run + 5 scores| LF
    V1 --> UI["🖥️ Coach dashboard"]
    P --> UI
```

**Design rule:** the LLMs never compute numbers. They quote what comes from ClickHouse SQL, the risk rules and Timestral, and a judge checks it. Without a Mistral key, a deterministic rule answers instead, so the pipeline always responds.

## 🏗️ Architecture

```
browser ──► frontend  (nginx, :8080)
              ├── /        static dashboard (pitch replay, forecast charts, Load Guard)
              └── /api/*  ──► backend  (FastAPI + LangChain)
                               ├── Timestral    time-series forecasts (q10/q50/q90)
                               ├── Mistral API  agents
                               ├── ClickHouse   data + forecasts + decisions (HTTPS 8443)
                               └── Langfuse     one trace per agent run
bench (Gradio, :7860) ──► /api/agent/run        agent benchmark + LLM judge
```

## 🚀 Quick start

```bash
cp .env.example .env            # add MISTRAL_API_KEY, CLICKHOUSE_*, LANGFUSE_*
docker compose up -d --build
```

| URL | |
|---|---|
| http://localhost:8080 | Coach dashboard (live match) |
| http://localhost:8080/loadguard.html | Load Guard (pre-match) |
| http://localhost:7860 | Agent benchmark (Gradio) |
| `GET /api/health` · `/api/clickhouse/ping` · `/api/langfuse/ping` | Smoke checks |

## 📊 Results (held-out 2025/26 season)

Load Guard forecasts goals + assists per 90 minutes. Backtest: 4,636 cases, 935 players, 6 origin dates, Timestral only sees the past.

| Forecast | MAE ↓ | vs. "last match" ↓ | q10–q90 coverage | Ranking (Spearman) ↑ |
|---|---|---|---|---|
| Timestral-123M, median | **0.374** | **0.67** | 0.89 | 0.157 |
| Timestral-123M, expected value | 0.592 | 1.06 | 0.89 | **0.216** |
| "Last match" baseline | 0.556 | 1.00 | – | 0.102 |
| "Average of last 5" baseline | 0.530 | 0.95 | – | 0.144 |

Honest reading: the median beats the baselines, partly because the right answer is often 0. The expected value ranks players better, so the selection uses it. The ranking signal is still weak and goals remain hard to anticipate.

## 🔄 CI/CD

Every push to `main` triggers [`deploy.yml`](.github/workflows/deploy.yml) on a self-hosted runner (`homelab`). It rebuilds `.env` from GitHub secrets and runs `docker compose up -d --build`. No secret is committed. The backend has **56 unit tests** (`cd backend && python -m pytest tests`).

<details>
<summary><b>📚 Technical details</b> (data, API, benchmark, deployment, limitations)</summary>

### Data

| Source | Used for |
|---|---|
| [Metrica Sports](https://github.com/metrica-sports/sample-data) `Sample_Game_2` | Live pitch replay and distance forecasts |
| SoccerMon (elite women's team, July 11, 2020) | Heart rate + speed, table `soccermon_samples` in ClickHouse |
| [Transfermarkt](https://github.com/dcaribou/transfermarkt-datasets) + [injuries](https://github.com/salimt/football-datasets) | Load Guard: 2,623 players, 440,949 appearances, 31,007 injuries (top 5 leagues, 2018–2026) |
| [IDSSE](https://figshare.com/articles/dataset/An_integrated_dataset_of_spatiotemporal_and_event_data_in_elite_soccer/28196177) | Prior-match index and backtest of the live forecaster |

### Main API routes

| Route | Description |
|---|---|
| `POST /api/replay/forecast` `{"sensor_as_of": "2020-07-11T12:32:30"}` | SoccerMon forecast + coach advice (`checkpoint`: `28M`, `123M`, `209M`) |
| `POST /api/replay/metrica/forecast` `{"slot": 7, "as_of_s": 3000}` | Distance forecast for a position in the replayed match |
| `POST /api/agent/run` `{"question": "..."}` | General agent, returns `answer` and `trace_url` |

The front-end contract is in [frontend/API.md](frontend/API.md) and [CONTRACT.md](CONTRACT.md).

### Backend modules (`backend/app/`)

| Module | Role |
|---|---|
| `replay_data.py`, `metrica.py` | Load sensor and tracking data into 30-second windows |
| `replay_forecast.py` | Timestral inference |
| `replay_coach.py` | Live coach agent, fallback rule, ClickHouse writes, Langfuse trace |
| `pipeline.py` | Load Guard multi-agent pipeline |
| `risk.py`, `guardrail.py`, `critic.py`, `fallback.py` | Rules, checks and fallback plan (pure code, tested) |
| `db.py`, `observability.py` | ClickHouse and Langfuse clients |

### Agent benchmark

The Gradio app replays a question set (N repetitions, M concurrent calls) against `/api/agent/run` and reports success rate, p50/p95 latency, keyword coverage and a 0–10 Mistral judge score. Datasets live in `bench/datasets/` (CSV or JSONL). Set `BENCH_PASSWORD` on shared deployments.

### Running without Docker

```bash
FOOTSTRAL_FRONTEND_ORIGIN=http://localhost:8080 \
uv run --no-project --python 3.13 --with-requirements backend/requirements-replay.txt \
  uvicorn app.main:app --app-dir backend --env-file .env --host 127.0.0.1 --port 8000
```

Load Guard data: `python scripts/load_data.py`, then `python scripts/run_backtest.py mistralai/Timestral-123M`. If port 8443 is blocked, set `CLICKHOUSE_PORT=443`.

### Deployment

The runner rewrites `/srv/footstral/.env` (override with the `ENV_FILE` repository variable) from the secrets `MISTRAL_API_KEY`, `CLICKHOUSE_HOST`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_HOST`. Langfuse Cloud is the default. A self-hosted Langfuse stack is available with `COMPOSE_PROFILES=langfuse-local`.

### Known limitations

- "Now" is simulated: the demo treats May 24, 2026 as the day before the match.
- Risk thresholds (300 min over 28 days, 3 matches in 10 days, 60 days after injury) are starting values, not a learned model. Footstral does not predict injuries.
- The critic flags cases; it does not replace a medical staff. The staff always makes the final call.

</details>

## 👥 Contributors

<table>
  <tr>
    <td align="center"><a href="https://github.com/JLucGauvrit"><img src="https://github.com/JLucGauvrit.png?size=100" width="80" alt=""/><br/><sub><b>JLucGauvrit</b></sub></a></td>
    <td align="center"><a href="https://github.com/CBUM05-dev"><img src="https://github.com/CBUM05-dev.png?size=100" width="80" alt=""/><br/><sub><b>Nizar</b></sub></a></td>
    <td align="center"><a href="https://github.com/momgui"><img src="https://github.com/momgui.png?size=100" width="80" alt=""/><br/><sub><b>Guillaume Mombellet</b></sub></a></td>
    <td align="center"><a href="https://github.com/art-test-stack"><img src="https://github.com/art-test-stack.png?size=100" width="80" alt=""/><br/><sub><b>Arthur Testard</b></sub></a></td>
  </tr>
</table>

<div align="center">
<sub>Powered by <b>Mistral AI</b> · <b>ClickHouse</b> · <b>Langfuse</b> — data from Metrica Sports, SoccerMon, Transfermarkt and IDSSE.</sub>
</div>
