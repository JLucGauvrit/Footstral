# Footstral

**Forecast player load from live tracking data, and turn it into a coaching decision before fatigue becomes injury.**

Footstral was built for the *Ahead of Time* hackathon (Mistral × ClickHouse, Paris, December 5, 2026). It combines three steps:

- **Forecast** with **Timestral**, a time-series foundation model. It predicts a player's heart rate and running distance over the next five minutes, with uncertainty bands (q10 / q50 / q90).
- **Prescribe** with **Mistral Large**, an agent that reads the evidence and the forecast through tool calls and returns one structured recommendation: *continue*, *check in with the player*, or *prepare a substitute*.
- **Store and trace** everything. Observations, forecasts and decisions live in **ClickHouse**, and every agent run is traced end to end in **Langfuse**.

---

## Table of contents

- [How it works](#how-it-works)
- [Architecture](#architecture)
- [Quick start (Docker)](#quick-start-docker)
- [Running the forecasting API locally](#running-the-forecasting-api-locally)
- [API reference](#api-reference)
- [Prior-match index from IDSSE](#prior-match-index-from-idsse)
- [Agent benchmark](#agent-benchmark)
- [Observability with Langfuse](#observability-with-langfuse)
- [Deployment](#deployment)
- [Configuration and secrets](#configuration-and-secrets)

---

## How it works

1. **Ingest.** Raw sensor or tracking data is resampled into 30-second windows: heart rate in bpm, distance covered in metres. Two sources are supported:
   - **SoccerMon**: wearable data from an elite women's team, using the July 11, 2020 session.
   - **Metrica Sports**: open match tracking data, replayed in the browser on a live pitch view.
2. **Forecast.** At any cutoff, Timestral uses the observations available up to that point to forecast the next ten windows. Choose 28M, 123M or 209M in Direct for the next cardio and distance forecasts. The backend loads the selected pinned checkpoint on demand.
3. **Decide.** The Mistral agent calls its tools to read the evidence and request the forecast. It then returns a structured verdict (`action`, `signal`, `forecast`, `uncertainty`), which is validated against a strict schema. If no Mistral key is configured, a deterministic local rule produces the advice, so the pipeline always answers.
4. **Persist and trace.** Each run gets a `run_id`. Its inputs, forecast and advice are written to ClickHouse, and the full LLM interaction is recorded as a Langfuse trace.

## Architecture

```
browser ──► frontend (nginx:alpine, :8080)
              ├── /        static HTML / CSS / JS (frontend/html)
              └── /api/*   ──► backend (FastAPI + LangChain, internal :8000)
                                 ├── Timestral          (time-series forecasting)
                                 ├── Mistral API        (langchain-mistralai)
                                 ├── ClickHouse         (Cloud over HTTPS :8443, or embedded locally)
                                 └── Langfuse           (LangChain callback, one trace per run)
```

| Service | Image | Role |
|---|---|---|
| `frontend` | `nginx:alpine` | Serves the static app in `frontend/html` (pitch replay, forecast charts, player cards) and proxies `/api` to the backend. Any static build (Vite, etc.) can be dropped into `frontend/html`. |
| `backend` | `python:3.12-slim` (local build) | FastAPI service: forecasting, Mistral agent, ClickHouse client and Langfuse tracing. |
| `bench` | `python:3.12-slim` (local build) | Gradio app for benchmarking the agent (see [Agent benchmark](#agent-benchmark)). |
| `langfuse-*`, `lf-*` | official Langfuse images | Optional self-hosted Langfuse stack, **disabled by default** (`langfuse-local` profile). |

**Backend modules** (`backend/app/`)

| Module | Responsibility |
|---|---|
| `main.py` | FastAPI app, routes and CORS |
| `replay_data.py` | Loads SoccerMon sensor data and resamples it into 30-second windows |
| `metrica.py` | Reads the Metrica match files shared with the frontend and tracks each position across substitutions |
| `replay_forecast.py` | Timestral inference and quantile forecasts |
| `replay_coach.py` | Mistral tool-calling agent, local fallback rule, ClickHouse persistence and Langfuse tracing |
| `replay_api.py` | Replay forecast endpoints |
| `agent.py` | General-purpose LangChain agent behind `/api/agent/run` |
| `db.py`, `observability.py` | ClickHouse and Langfuse clients |

## Quick start (Docker)

```bash
cp .env.example .env          # then fill in your keys
docker compose up -d --build
```

| URL | Description |
|---|---|
| http://localhost:8080 | Web interface |
| http://localhost:7860 | Agent benchmark (Gradio) |
| `GET /api/health` | Backend liveness check |
| `GET /api/clickhouse/ping` | ClickHouse Cloud version |
| `GET /api/langfuse/ping` | Checks that the Langfuse keys are valid |
| `POST /api/agent/run` `{"question": "..."}` | Runs the agent and returns its answer with a `trace_url` |

## Running the forecasting API locally

SoccerMon reads raw measurements from `soccermon_samples` in the configured ClickHouse database, both locally and in production. The table stores `session_date`, `player_name`, `time`, `heart_rate` and `speed`. Import the raw session with its sensor times and repeated readings intact. The replay stores its forecasts and decisions in an **embedded ClickHouse** instance under `.tmp/codex/replay-api/clickhouse` by default. Mistral and Langfuse keys are optional.

Set the `CLICKHOUSE_*` connection variables in `.env`, then run this command from the repository root.

```bash
FOOTSTRAL_FRONTEND_ORIGIN=http://localhost:8080 \
uv run --no-project --python 3.13 --with-requirements backend/requirements-replay.txt \
  uvicorn app.main:app --app-dir backend --env-file .env --host 127.0.0.1 --port 8000
```

| Variable | Purpose |
|---|---|
| `CLICKHOUSE_DATABASE` | Database containing `soccermon_samples` (defaults to `default`) |
| `FOOTSTRAL_FRONTEND_ORIGIN` | Exact origin of the frontend, allowed through CORS when the frontend and the API run on different origins |
| `FOOTSTRAL_REPLAY_DB` | Directory of the embedded ClickHouse database |
| `FOOTSTRAL_SUBJECTIVE_ZIP` | SoccerMon subjective-data archive |
| `FOOTSTRAL_METRICA_DATA_DIR` | Directory holding `match.json` and `match.bin`, usually `frontend/html/data`. Enables the Metrica endpoint |

When the frontend and the API are served from different origins, set the frontend's API base URL to `http://127.0.0.1:8000`. When both share an origin, the existing `/api` proxy works as is.

## API reference

### `POST /api/replay/forecast`: SoccerMon

```bash
curl -sS -X POST http://127.0.0.1:8000/api/replay/forecast \
  -H 'Content-Type: application/json' \
  --data '{"sensor_as_of":"2020-07-11T12:32:30"}'
```

| Field | Description |
|---|---|
| `sensor_as_of` | Cutoff in the sensor's local time, to the second, with no timezone suffix |
| `player_id` | Optional for the player in the bundled extract |
| `checkpoint` | `28M` (default), `123M` or `209M` |

Each call computes a new forecast from the data available at the cutoff. The frontend uses the same endpoint for the manual refresh button and for auto-refresh.

**Response**

- `series.hr_bpm` and `series.distance_m` each contain a `history` and ten `forecast` points with `q10`, `q50` and `q90`. `x` is the offset in seconds from the cutoff, and `window_end` is the sensor time at which the window ends. Units are bpm and metres per 30-second window.
- `run_id`, `sensor_as_of`, `checkpoint` and `coach_advice` identify the computation and the recommendation.
- The two injury probabilities and the match minute are `null` for this session.

### `POST /api/replay/metrica/forecast`: live match tracking

Requires `FOOTSTRAL_METRICA_DATA_DIR`. The endpoint reads the same `match.json` and `match.bin` files as the pitch view, so the forecast always matches what is on screen.

```bash
curl -sS -X POST http://127.0.0.1:8000/api/replay/metrica/forecast \
  -H 'Content-Type: application/json' --data '{"slot":7,"as_of_s":3000}'
```

| Field | Description |
|---|---|
| `slot` | Zero-based Metrica position index |
| `as_of_s` | Replay time in seconds |
| `checkpoint` | `28M` (default), `123M` or `209M` |

- The selected Timestral model forecasts ten windows of distance covered, in metres.
- History restarts at half-time and whenever a real substitution happens at that position. The endpoint returns `422` until the current segment has four valid windows.
- `player_id` identifies the Metrica starter when known. Substitutes are tracked by position, because the frontend binary does not include their identifiers.

## Prior-match index from IDSSE

The IDSSE loader uses the `PersonId` from the official match sheet to link each track to its player. For each match, put the three XML files of the release in `--data`, named `J03WOH.xml`, `J03WOH-events.xml` and `J03WOH-tracking.xml`, and so on. [IDSSE release and files](https://figshare.com/articles/dataset/An_integrated_dataset_of_spatiotemporal_and_event_data_in_elite_soccer/28196177)

```bash
PYTHONPATH=backend uv run --no-project --python 3.13 --with-requirements backend/requirements-replay.txt \
  python -m app.idsse_index --data .tmp/codex/prior-matches \
  --database .tmp/codex/prior-matches/clickhouse J03WOH J03WOY J03WPY
```

The ClickHouse index orders windows by player, fixture date, match, period and game time. Distance is the sum of displacements between consecutive positions of the 25 Hz tracking. It stays unknown below 99% coverage, and period starts and ends bound the computation. The `prior_fixtures` query selects fixtures that ended before the current match's kick-off, and observations whose window has ended at the cutoff. Timestamps act as the replay's simulated availability.

```bash
PYTHONPATH=backend uv run --no-project --python 3.13 --with-requirements backend/requirements-replay.txt \
  python -m app.idsse_backtest --database .tmp/codex/prior-matches/clickhouse \
  --match DFL-MAT-J03WPY --output .tmp/codex/prior-matches/backtest.json
```

On the same start points, spaced five minutes apart, the test compares Timestral-28M fed with the current half, with the current match, and with the current match enriched by the same player's median profile over prior fixtures. The profile is aligned by period and 30-second window. The score reports the number of cases and players, the absolute error per window and in total, q10–q90 coverage, and the spread of the medians. Observations from the held-out match after the cutoff are used for scoring.

## Agent benchmark

A Gradio app at http://localhost:7860 (`BENCH_PORT`) calls `POST /api/agent/run` just like the frontend does.

- **Single question**: answer, latency and a link to the Langfuse trace.
- **Benchmark**: replays a question set (N repetitions, M concurrent calls) and reports success rate, mean / p50 / p95 latency, expected-keyword coverage, and a 0–10 score from a Mistral LLM judge when `MISTRAL_API_KEY` is set. Results can be exported to CSV.
- All traces from one run share a Langfuse session, `bench-<date>-<id>`, shown at the top of the results.

Datasets live in `bench/datasets/`. They are mounted read-only, so edits need no rebuild. Accepted formats are CSV and JSONL, with these columns:

| Column | Required | Description |
|---|---|---|
| `question` | yes | Prompt sent to the agent |
| `attendu` | no | Reference answer, used by the judge |
| `mots_cles` | no | Keyword groups separated by `;`, with alternatives separated by `\|`, e.g. `remplac;12\|douze` |

> Set `BENCH_PASSWORD` on any shared deployment. Every run uses Mistral credits.

## Observability with Langfuse

**Default: Langfuse Cloud.** There is nothing to host, and the project link can be shared directly with reviewers. Create a project at https://cloud.langfuse.com and copy its keys into `.env`.

**Optional: self-hosted.** Langfuse v3+ needs Postgres, ClickHouse, Redis and S3-compatible storage (MinIO): six containers and about 4 GB of RAM. To enable it, uncomment the *Option B* block in `.env` (`COMPOSE_PROFILES=langfuse-local` and the `LF_*` secrets). The organization, project, admin user and API keys are created on first start. The UI is served at `http://<host>:3000`, and that URL must be reachable by anyone who needs to open the traces.

## Deployment

`.github/workflows/deploy.yml` runs on a self-hosted GitHub Actions runner (label `homelab`) on every push to `main`:

```bash
docker compose --env-file /srv/footstral/.env up -d --build
```

The `.env` file lives **on the host, outside the repository**, because `actions/checkout` removes untracked files. It is regenerated on every deployment from these GitHub repository secrets: `MISTRAL_API_KEY`, `CLICKHOUSE_HOST`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_HOST`. All other variables use the defaults in `docker-compose.yml`.

One-time host setup, which gives the runner user (who has no sudo) ownership of the directory:

```bash
sudo mkdir -p /srv/footstral
sudo chown <runner-user>: /srv/footstral && sudo chmod 700 /srv/footstral
sudo usermod -aG docker <runner-user>   # then restart the runner service
```

To use a different path, set the `ENV_FILE` repository variable.

## Configuration and secrets

No secret is committed to this repository. `.env` is git-ignored, and only `.env.example` is versioned. See `.env.example` for the full list of settings: frontend and bench ports, Mistral model, ClickHouse connection, and Langfuse mode.

---

# Load Guard: the pre-match agent (Open track)

Before a match, the staff wants to know **who starts, who comes on around the 60th minute, and who rests**, and for how many minutes.
Load Guard forecasts each player's attacking output (goals + assists per 90 minutes) with Timestral, applies minute caps based on workload and injuries, then proposes a line-up **that the staff approves or rejects**. Nothing runs without approval, and execution is simulated.

**What it does not do:** predict injuries, or prove that rotation prevents them. The risk thresholds (workload, congested fixtures, recent injury) are common-sense rules to be tuned with a staff, not a learned model.

## How it works

```
coach question
  └─ orchestrator (Mistral Large 4): plans the steps
       ├─ data agent      : SQL in ClickHouse (28-day load, matches in 10 days, days since injury)
       ├─ risk rules      : green / orange / red, minute caps (code, no LLM)
       ├─ forecast agent  : Timestral (goals + assists /90, 21 quantiles), forecasts stored in ClickHouse
       ├─ writer (Large 4): proposes the 4-3-3 line-up
       ├─ guardrail (code): formation, caps, reds rested; otherwise a rule-based fallback plan
       ├─ critic (code + small model): wide ranges, at-risk starters, conflicts
       ├─ writer          : message to the coach, each forecast with its q10 to q90 range
       └─ judge (small model): do the numbers in the message come from the data?
  └─ "pending" plan -> the staff approves or rejects -> action_log (ClickHouse)
```

The LLMs compute no numbers: they quote those from SQL, the rules and Timestral.
Each run produces **one Langfuse trace** (LLM calls, SQL step, Timestral step) with 5 scores: `caps_respected` (caps respected), `grounded_numbers` (numbers grounded in data, LLM judge), `mae_ratio_vs_last_value` and `ranking_corr` (backtest), `cost_usd` (run cost, computed from tokens and Mistral pricing).

## Data

Transfermarkt, through two public datasets: [dcaribou/transfermarkt-datasets](https://github.com/dcaribou/transfermarkt-datasets) (matches, minutes, goals, assists) and [salimt/football-datasets](https://github.com/salimt/football-datasets) (injuries).
Scope: the top 5 leagues, seasons 2018/19 to 2025/26, players with at least 60 league matches: **2,623 players, 440,949 appearances (all competitions), 31,007 injuries**, in ClickHouse Cloud.
There is **no xG** in this data: the measure is goals + assists per 90 minutes. An appearance shorter than 20 minutes counts as missing (NaN), never as 0.

## Backtest (unseen data)

Season 2025/26, 6 origin dates (Oct 1, Nov 15, Jan 1, Feb 15, Apr 1, May 1). At each date, Timestral only sees the past and forecasts the next 3 matches of every active forward and midfielder.
Compared with "same value as the last match" and "average of the last 5".

4,636 cases, 935 players, 6 origins. MAE = mean absolute error (lower is better). The "ratio" compares with "last match" (below 1 = better). Spearman measures whether the forecast ranking of players matches the actual ranking (higher is better).

| Forecast | MAE | Last match | Avg. last 5 | Ratio | q10-q90 coverage | Spearman |
|---|---|---|---|---|---|---|
| Timestral-123M, median | 0.374 | 0.556 | 0.530 | **0.67** | 0.89 | 0.157 |
| Timestral-123M, expected value | 0.592 | 0.556 | 0.530 | 1.06 | 0.89 | **0.216** |
| Timestral-209M, median | 0.372 | 0.556 | 0.530 | **0.67** | 0.87 | 0.122 |
| Timestral-209M, expected value | 0.603 | 0.556 | 0.530 | 1.09 | 0.87 | **0.218** |
| "last match" baseline | 0.556 | | | | | 0.102 |
| "average of last 5" baseline | 0.530 | | | | | 0.144 |

An honest reading:
- Timestral's **median** is clearly less wrong than "last match" on a typical match, but mostly because the right answer is often 0.
- The **expected value** (mean of the quantiles) has a larger error, but it **ranks players better**: that is what the selection uses. The ranking signal remains weak.
- The q10 to q90 range contains about 87 to 89% of actual outcomes (ideal: 80%), so it is slightly too wide.
- The biggest misses: players who score a lot in few minutes (e.g. 10.6 per 90 for a player forecast at 1.2). Goals are rare and the model cannot anticipate them.
- The 209M model adds almost nothing over the 123M.

## Running the project

```bash
cp .env.example .env     # then fill in the keys (Mistral, ClickHouse, Langfuse)
python scripts/check_connections.py   # checks the three services
python scripts/load_data.py           # ClickHouse tables + loading (CSVs in data/, not versioned)
python scripts/run_backtest.py mistralai/Timestral-123M
docker compose up -d --build          # page: http://localhost:8080/loadguard.html
cd backend && python -m pytest tests  # 56 tests
```

If ClickHouse port 8443 is blocked by your network, set `CLICKHOUSE_PORT=443`.
The API contract for the frontend is in [CONTRACT.md](CONTRACT.md).

## Built during the event (December 5, 2026)

**Already in the repository** (team, before this branch): Docker Compose skeleton, minimal FastAPI backend with LangChain + Mistral, ClickHouse client, Langfuse wiring, static nginx frontend, homelab deployment.

**Built during the event for Load Guard:**
- ClickHouse schema and data loader (`sql/`, `scripts/load_data.py`);
- risk rules, guardrail, fallback plan, critic checks, per-player series, backtest computation (`backend/app/`, 56 tests written before the code);
- agents and pipeline (`pipeline.py`), Timestral calls, SQL computations, storage of plans and the action log in ClickHouse, approval API;
- backtest on 2025/26 (`scripts/run_backtest.py`) and results page (`frontend/html/loadguard.html`).

This code was written with the help of Claude Code (an AI assistant); design choices were discussed and approved with the team.
The datasets, Timestral, Mistral Large 4, ClickHouse and Langfuse come from elsewhere.

## Known limitations

- "Now" is **simulated**: the data stops in June 2026, so the demo treats May 24, 2026 (Fulham vs Newcastle) as the day before the match.
- Injuries come from a separate Transfermarkt file; an injury with no end date is counted as still ongoing.
- The "code" critic flags cases; it does not replace a medical staff.
- The backend Docker build (CPU torch + Timestral) could not be tested on the development machine; it runs locally with Python.
- No evaluation by a football expert: the thresholds (300 min over 28 days, 3 matches in 10 days, 60 days after injury) are starting values.
