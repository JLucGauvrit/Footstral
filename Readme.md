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

## Prévisions SoccerMon en local

Depuis la racine de Footstral, utiliser le parquet brut de la séance du 11 juillet 2020. Dans le dossier de travail du replay, il se trouve à côté du dépôt Footstral. Si le fichier est ailleurs, adapter `FOOTSTRAL_SENSOR_FILE`.

```bash
FOOTSTRAL_SENSOR_FILE="$PWD/../SoccerMon_TeamA_2020-07-11.parquet" \
FOOTSTRAL_FRONTEND_ORIGIN=http://localhost:8080 \
uv run --no-project --python 3.13 --with-requirements backend/requirements-replay.txt \
  uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000
```

Le backend charge les poids du checkpoint Timestral-28M épinglé à la première demande. La prévision fonctionne sans clés Mistral ou Langfuse. Si les clés sont configurées, l’agent Mistral Large 4 peut produire l’avis et Langfuse peut le tracer. Les observations et les prévisions sont conservées dans ClickHouse embarqué sous `.tmp/codex/replay-api/clickhouse`. Les variables `FOOTSTRAL_REPLAY_DB` et `FOOTSTRAL_SUBJECTIVE_ZIP` permettent de définir le dossier ClickHouse et de fournir l’archive subjective SoccerMon.

```bash
curl -sS -X POST http://127.0.0.1:8000/api/replay/forecast \
  -H 'Content-Type: application/json' \
  --data '{"sensor_as_of":"2020-07-11T12:32:30"}'
```

`sensor_as_of` est l’heure locale du capteur, à la seconde, sans suffixe de fuseau. `player_id` est facultatif pour la joueuse de l’extrait fourni. Chaque appel recalcule une prévision à partir des observations disponibles à son cutoff. Le front peut utiliser le même POST pour le bouton manuel et le rafraîchissement automatique.

- `series.hr_bpm` et `series.distance_m` contiennent `history` et dix points `forecast` avec `q10`, `q50` et `q90`. `x` est en secondes relatives au cutoff et `window_end` donne l’heure capteur de fin de tranche. Les valeurs sont en bpm et en mètres par tranche de 30 secondes.
- `run_id`, `sensor_as_of`, `checkpoint` et `coach_advice` identifient le calcul et l’avis. Les deux probabilités de blessure et la minute de match restent `null` pour cette séance.
- En local, si le front et le backend sont servis sur deux origines, utiliser `http://127.0.0.1:8000` comme base API dans le front et définir `FOOTSTRAL_FRONTEND_ORIGIN` avec son origine exacte. Le proxy `/api` existant reste utilisable quand les deux services partagent une origine.

### Direct sur le suivi Metrica

Pour activer `POST /api/replay/metrica/forecast`, pointer `FOOTSTRAL_METRICA_DATA_DIR` vers `frontend/html/data` du front lancé. L’API utilise les mêmes fichiers `match.json` et `match.bin` que le terrain.

```bash
curl -sS -X POST http://127.0.0.1:8000/api/replay/metrica/forecast \
  -H 'Content-Type: application/json' --data '{"slot":7,"as_of_s":3000}'
```

`slot` est l’indice de poste Metrica à partir de zéro. `as_of_s` est l’instant du replay en secondes. Timestral-28M prévoit dix tranches de distance en mètres. L’historique repart après la mi-temps ou le remplacement réel au poste et la route répond `422` tant qu’il manque quatre tranches valides dans le segment courant. `player_id` identifie le titulaire Metrica quand il est connu. Les entrants sont suivis par poste, le binaire du front ne publiant pas leurs identifiants.

### Index des matchs précédents sur IDSSE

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
