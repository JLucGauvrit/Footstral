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
- [Index des matchs précédents sur IDSSE](#index-des-matchs-précédents-sur-idsse)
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

Forecasting runs without any external service. Mistral and Langfuse keys are optional. When they are set, Mistral Large writes the coaching advice and Langfuse traces it. Locally, data is stored in an **embedded ClickHouse** instance under `.tmp/codex/replay-api/clickhouse`.

From the repository root, point `FOOTSTRAL_SENSOR_FILE` at the raw SoccerMon parquet file for the July 11, 2020 session:

```bash
FOOTSTRAL_SENSOR_FILE="$PWD/../SoccerMon_TeamA_2020-07-11.parquet" \
FOOTSTRAL_FRONTEND_ORIGIN=http://localhost:8080 \
uv run --no-project --python 3.13 --with-requirements backend/requirements-replay.txt \
  uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000
```

| Variable | Purpose |
|---|---|
| `FOOTSTRAL_SENSOR_FILE` | Path to the SoccerMon sensor parquet file |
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

## Index des matchs précédents sur IDSSE

Le pilote IDSSE utilise le `PersonId` de la feuille officielle pour relier chaque piste au joueur. Pour chaque match, placer dans `--data` les trois XML de la publication, nommés `J03WOH.xml`, `J03WOH-events.xml` et `J03WOH-tracking.xml`, et ainsi de suite. [Publication IDSSE et fichiers](https://figshare.com/articles/dataset/An_integrated_dataset_of_spatiotemporal_and_event_data_in_elite_soccer/28196177)

```bash
PYTHONPATH=backend uv run --no-project --python 3.13 --with-requirements backend/requirements-replay.txt \
  python -m app.idsse_index --data .tmp/codex/prior-matches \
  --database .tmp/codex/prior-matches/clickhouse J03WOH J03WOY J03WPY
```

L’index ClickHouse ordonne les tranches par joueur, date de rencontre, match, période et temps de jeu. La distance est la somme des déplacements entre positions consécutives du tracking 25 Hz. Elle reste inconnue sous 99 % de couverture. Les débuts et fins de période bornent le calcul. La requête `prior_fixtures` sélectionne les rencontres terminées avant le coup d’envoi du match courant et les observations dont la tranche est terminée au cutoff. Les horodatages servent de disponibilité simulée du replay.

```bash
PYTHONPATH=backend uv run --no-project --python 3.13 --with-requirements backend/requirements-replay.txt \
  python -m app.idsse_backtest --database .tmp/codex/prior-matches/clickhouse \
  --match DFL-MAT-J03WPY --output .tmp/codex/prior-matches/backtest.json
```

Le test compare, sur les mêmes départs espacés de cinq minutes, Timestral-28M avec la mi-temps courante, le match courant, et le match enrichi par le profil médian du même joueur sur les rencontres précédentes. Le profil est aligné par période et tranche de 30 secondes. Le score rapporte le nombre de cas et de joueurs, l’erreur absolue par tranche et sur le total, la couverture q10–q90 et l’amplitude des médianes. Les observations du match réservé qui suivent le cutoff servent au score.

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
