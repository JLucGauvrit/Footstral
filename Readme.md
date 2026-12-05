# Footstral

Hackathon « Ahead of Time » Mistral × ClickHouse, Paris, 5 décembre 2026.
Prévoir avec Timestral, prescrire avec Mistral Large, tout stocker dans ClickHouse, tout tracer dans Langfuse.

## Architecture

```
navigateur ──► frontend (nginx:alpine, :8080)
                 ├── /        HTML/CSS statique (frontend/html)
                 └── /api/*   ──► backend (FastAPI + LangChain, :8000 interne)
                                    ├── Mistral API (langchain-mistralai)
                                    ├── ClickHouse Cloud (clickhouse-connect, HTTPS 8443)
                                    └── Langfuse (callback LangChain, une trace par run)
```

| Service | Image | Rôle |
|---|---|---|
| `frontend` | `nginx:alpine` | Sert `frontend/html`, proxifie `/api` vers le backend. Remplaçable par n'importe quel build statique (Vite, etc.) déposé dans `frontend/html`. |
| `backend` | `python:3.12-slim` (build local) | API FastAPI, agent LangChain Mistral, client ClickHouse Cloud, traces Langfuse. |
| `langfuse-*`, `lf-*` | officielles Langfuse | Langfuse self-hosted, **désactivé par défaut** (profil `langfuse-local`). |

## Démarrage

```bash
cp .env.example .env    # puis remplir les clés
docker compose up -d --build
```

- Interface : http://localhost:8080
- `GET /api/health` : le backend répond
- `GET /api/clickhouse/ping` : version de ClickHouse Cloud
- `GET /api/langfuse/ping` : clés Langfuse valides
- `POST /api/agent/run` `{"question": "..."}` : lance l'agent, renvoie la réponse et `trace_url`

## Langfuse : Cloud ou self-hosted

**Par défaut : Langfuse Cloud.** Rien à héberger, et le lien du projet est partageable tel quel avec les juges.
Créer un projet sur https://cloud.langfuse.com, copier les clés dans `.env`.

**Option : self-hosted sur la VM.** Langfuse v3+ exige Postgres, ClickHouse, Redis et un stockage S3 (MinIO),
soit 6 conteneurs et environ 4 Go de RAM. Pour l'activer, décommenter le bloc « Option B » de `.env`
(`COMPOSE_PROFILES=langfuse-local`, secrets `LF_*`). L'organisation, le projet, l'utilisateur admin et les clés
API sont créés au premier démarrage. Interface sur `http://<vm>:3000`.
Les juges devront pouvoir joindre cette URL pour ouvrir les traces.

## Déploiement homelab

`.github/workflows/deploy.yml` tourne sur le runner self-hosted (label `homelab`) à chaque push sur `main` :
`docker compose --env-file /srv/footstral/.env up -d --build`.

Le `.env` vit **sur la VM**, hors du dépôt, car `actions/checkout` efface les fichiers non suivis.
Il est réécrit à chaque déploiement à partir des secrets GitHub (Settings > Secrets and variables > Actions) :
`MISTRAL_API_KEY`, `CLICKHOUSE_HOST`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`,
`LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_HOST`.
Les autres variables prennent leur valeur par défaut de `docker-compose.yml`.

Une seule fois sur la VM, donner le dossier à l'utilisateur du runner (qui n'a pas sudo) :

```bash
sudo mkdir -p /srv/footstral
sudo chown <utilisateur-du-runner>: /srv/footstral && sudo chmod 700 /srv/footstral
sudo usermod -aG docker <utilisateur-du-runner>   # puis redémarrer le service du runner
```

Autre chemin : définir la variable de dépôt `ENV_FILE` (Settings > Secrets and variables > Actions > Variables).

## Secrets

Aucun secret dans le dépôt. `.env` est ignoré par git, seul `.env.example` est versionné.
