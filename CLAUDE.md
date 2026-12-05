# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Footstral is a hackathon project (Mistral × ClickHouse, "Ahead of Time", Paris, 2026-12-05): a coach dashboard that forecasts each player's fatigue during a match (Timestral, quantiles q10/q50/q90), has a Mistral Large agent recommend substitutions, stores data in ClickHouse Cloud, and traces every agent run in Langfuse.

The front end (`frontend/`) is in English: UI text, comments, `API.md`. The backend, README and commit messages are in French. Match the language of the area you are editing. Position codes (`GB`, `DC`, `MDC`…) stay French because they are data keys shared with `data/match.json`, `build_match.py` and `bench/`; the UI shows `POS_SHORT` (GK, CB, DM…) from `mock.js`.

## Commands

```bash
cp .env.example .env              # fill in the keys; MISTRAL_API_KEY is required (compose fails without it)
docker compose up -d --build      # UI on http://localhost:8080, backend only reachable through /api
docker compose logs -f backend
```

- `frontend/html` is bind-mounted read-only into nginx, so front-end edits show up on reload. Backend changes need `--build`.
- Backend without Docker (from `backend/`): `pip install -r requirements.txt && uvicorn app.main:app --reload --port 8000`, with the `.env` variables exported.
- Regenerate the replayed match data: `python3 frontend/tools/build_match.py <Metrica CSV dir> frontend/html/data` (needs numpy and pandas; source is Metrica Sports `Sample_Game_2`).
- Smoke checks: `GET /api/health`, `/api/clickhouse/ping`, `/api/langfuse/ping`; `POST /api/agent/run {"question": "..."}` returns `answer` and `trace_url`.

There are no tests, linters, or JS build step. The front end is plain ES modules loaded by `index.html`.

## Architecture

```
browser → frontend (nginx:alpine, :8080)
            ├── /       static files from frontend/html
            └── /api/*  → backend:8000 (FastAPI + LangChain)
                            ├── Mistral API (langchain-mistralai)
                            ├── ClickHouse Cloud (clickhouse-connect, HTTPS 8443)
                            └── Langfuse (LangChain callback, one trace per run)
```

nginx proxies `/api` on the same origin, so there is no CORS. `proxy_read_timeout` is 300s and buffering is off, so streaming responses will work.

### Backend (`backend/app/`)

- `main.py`: FastAPI routes. Today it only has the health/ping routes and `/api/agent/run`.
- `agent.py`: a placeholder LCEL chain (`prompt | ChatMistralAI | StrOutputParser`), meant to be replaced by the real agent (ClickHouse tools, Timestral forecasts via SQL, Mistral Large prescriptions).
- `db.py`: cached ClickHouse client. `query(sql, parameters)` returns a list of dicts. It strips any `https://`, port or path from `CLICKHOUSE_HOST`.
- `observability.py`: Langfuse wrapper. Tracing is turned off automatically when the keys are missing, and the backend keeps working. Pattern for any new agent call:
  ```python
  with observability.agent_run("name", input=..., session_id=...) as run:
      out = chain.invoke(..., config={"callbacks": run.callbacks})
      run.set_output(out)
  observability.flush()
  return {..., "trace_url": run.trace_url}
  ```
  `trace_url` swallows Langfuse errors on purpose. A request must never fail because Langfuse is unreachable.

### Frontend (`frontend/html/`)

- `js/app.js` (entry point, about 650 lines) renders everything: score banner, substitution cards, pitch, event timeline and the "Details" trace modal. Hash routes: `#/match`, `#/prematch`, `#/squad`, `#/player/{n}` (the old French routes are still accepted as aliases).
- **All match and player data currently comes from `js/mock.js`** (simulated reserve, heart rate, forecasts, recommendations, traces). `frontend/API.md` is the agreed front ↔ back contract: the backend must expose the routes listed there with **the same object shapes**, and `app.js` then swaps `mock.js` calls for `fetch`. Read API.md before adding backend routes or changing mock data shapes.
- `js/api.js`: real backend calls. Adding `?api` to the URL sets `LIVE_API`, which turns on `POST /api/recommendations/{id}/feedback`. That feedback should become a Langfuse score (`coach_agreement`) plus a ClickHouse row.
- `js/match.js` replays a real tracked match: it loads `data/match.bin` (Int16 LE, 5 frames/s, decimetres on a 105 × 68 pitch, `-32768` = absent) and `data/match.json` (metadata). It interpolates positions per second and falls back to simulated positions when the files fail to load. `mock.js` (`homePosition`, `awayPositions`, `ballAt`) wraps it, and `pitch.js` consumes those.
- Our team always attacks towards x = 105. Home tracks map to the 4-3-3 slots in `SLOTS` in `build_match.py`, which must stay in the same order as `STARTERS` in `mock.js`. A substitute takes over the track of the player they replace.

Domain conventions (from API.md): `n` = shirt number (display id), `code` = anonymous SoccerMon id; `reserve` = % of the player's usual intensity, alert threshold **60**; forecast horizon is 20 minutes; `status` is `ok` / `watch` / `out`.

## Deployment

Every push to `main` triggers `.github/workflows/deploy.yml` on a self-hosted runner (label `homelab`). It rewrites `.env` on the VM (default `/srv/footstral/.env`, can be overridden with the repo variable `ENV_FILE`) from GitHub secrets, then runs `docker compose --env-file ... up -d --build --remove-orphans`. A new required env var must be added in three places: `.env.example`, `docker-compose.yml` (backend `environment:`) and the workflow's `.env` heredoc plus GitHub secrets.

Langfuse Cloud is the default. A self-hosted Langfuse stack (`langfuse-*`, `lf-*` services, about 4 GB of RAM) is only started with `COMPOSE_PROFILES=langfuse-local`. Its variables use the `LF_` prefix so they don't collide with the ClickHouse Cloud settings.
