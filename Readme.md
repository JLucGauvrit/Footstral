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

---

# Load Guard : l'agent d'avant-match (piste Open)

Avant un match, le staff veut savoir **qui démarre, qui entre vers la 60e minute, qui se repose**, et pour combien de minutes.
Load Guard prévoit la production offensive de chaque joueur (buts + passes par 90 minutes) avec Timestral, applique des plafonds de minutes selon la charge et les blessures, puis propose une composition **que le staff approuve ou rejette**. Rien ne s'exécute sans approbation, et l'exécution est simulée.

**Ce que ça ne fait pas :** prédire les blessures, ni prouver que la rotation les évite. Les seuils de risque (charge, matchs enchaînés, blessure récente) sont des règles de bon sens à régler avec un staff, pas un modèle appris.

## Comment ça marche

```
question du coach
  └─ orchestrateur (Mistral Large 4) : planifie les étapes
       ├─ agent données   : SQL dans ClickHouse (charge 28 j, matchs sur 10 j, jours depuis la blessure)
       ├─ règles de risque : vert / orange / rouge, plafonds de minutes (code, sans LLM)
       ├─ agent prévision : Timestral (buts + passes /90, 21 quantiles), prévisions stockées dans ClickHouse
       ├─ rédacteur (Large 4) : propose la composition 4-3-3
       ├─ garde-fou (code) : formation, plafonds, rouges au repos ; sinon plan de secours par règles
       ├─ critique (code + petit modèle) : fourchettes larges, titulaires à risque, conflits
       ├─ rédacteur : message au coach, chaque prévision avec sa fourchette q10 à q90
       └─ juge (petit modèle) : les chiffres du message viennent-ils des données ?
  └─ plan "en attente" -> le staff approuve ou rejette -> action_log (ClickHouse)
```

Les LLM ne calculent aucun chiffre : ils citent ceux du SQL, des règles et de Timestral.
Chaque run produit **une trace Langfuse** (appels LLM, étape SQL, étape Timestral) avec 5 scores : `caps_respected` (plafonds respectés), `grounded_numbers` (chiffres fondés, juge LLM), `mae_ratio_vs_last_value` et `ranking_corr` (backtest), `cost_usd` (coût du run, calculé depuis les tokens et les tarifs Mistral).

## Données

Transfermarkt, via deux jeux publics : [dcaribou/transfermarkt-datasets](https://github.com/dcaribou/transfermarkt-datasets) (matchs, minutes, buts, passes) et [salimt/football-datasets](https://github.com/salimt/football-datasets) (blessures).
Périmètre : 5 grands championnats, saisons 2018/19 à 2025/26, joueurs avec au moins 60 matchs de championnat : **2 623 joueurs, 440 949 apparitions (toutes compétitions), 31 007 blessures**, dans ClickHouse Cloud.
Il n'y a **pas de xG** dans ces données : la mesure est buts + passes par 90 minutes. Une apparition de moins de 20 minutes compte comme manquante (NaN), jamais comme 0.

## Backtest (données jamais vues)

Saison 2025/26, 6 dates d'origine (1er oct., 15 nov., 1er janv., 15 fév., 1er avril, 1er mai). À chaque date, Timestral ne voit que le passé et prévoit les 3 matchs suivants de chaque attaquant et milieu actif.
Comparaison avec « même valeur que le dernier match » et « moyenne des 5 derniers ».

4 636 cas, 935 joueurs, 6 origines. MAE = erreur absolue moyenne (plus bas = mieux). Le « ratio » compare à « dernier match » (sous 1 = meilleur). Le Spearman mesure si l'ordre prévu des joueurs colle à l'ordre réel (plus haut = mieux).

| Prévision | MAE | Dernier match | Moy. 5 derniers | Ratio | Couverture q10-q90 | Spearman |
|---|---|---|---|---|---|---|
| Timestral-123M, médiane | 0,374 | 0,556 | 0,530 | **0,67** | 0,89 | 0,157 |
| Timestral-123M, valeur attendue | 0,592 | 0,556 | 0,530 | 1,06 | 0,89 | **0,216** |
| Timestral-209M, médiane | 0,372 | 0,556 | 0,530 | **0,67** | 0,87 | 0,122 |
| Timestral-209M, valeur attendue | 0,603 | 0,556 | 0,530 | 1,09 | 0,87 | **0,218** |
| base « dernier match » | 0,556 | | | | | 0,102 |
| base « moyenne des 5 derniers » | 0,530 | | | | | 0,144 |

Lecture honnête :
- La **médiane** de Timestral se trompe nettement moins qu'un « dernier match » sur un match typique, mais surtout parce que la bonne réponse est souvent 0.
- La **valeur attendue** (moyenne des quantiles) a une erreur plus grande, mais elle **classe mieux** les joueurs : c'est elle qui sert à choisir. Le signal de classement reste faible.
- La fourchette q10 à q90 contient environ 87 à 89 % des résultats réels (idéal : 80 %), donc légèrement trop large.
- Le plus gros ratage : des joueurs qui marquent beaucoup en peu de minutes (ex. un 10,6 par 90 pour un joueur prévu à 1,2). Les buts sont rares et le modèle ne peut pas les anticiper.
- Le modèle 209M n'apporte presque rien de plus que le 123M.

## Lancer le projet

```bash
cp .env.example .env     # puis remplir les clés (Mistral, ClickHouse, Langfuse)
python scripts/check_connections.py   # vérifie les trois services
python scripts/load_data.py           # tables ClickHouse + chargement (CSV dans data/, non versionnés)
python scripts/run_backtest.py mistralai/Timestral-123M
docker compose up -d --build          # page : http://localhost:8080/loadguard.html
cd backend && python -m pytest tests  # 56 tests
```

Si le port 8443 de ClickHouse est bloqué par votre réseau, mettre `CLICKHOUSE_PORT=443`.
Le contrat d'API pour le front est dans [CONTRACT.md](CONTRACT.md).

## Fait pendant l'event (5 décembre 2026)

**Existait déjà dans le dépôt** (équipe, avant cette branche) : squelette Docker Compose, backend FastAPI minimal avec LangChain + Mistral, client ClickHouse, branchement Langfuse, front statique nginx, déploiement homelab.

**Construit pendant l'event pour Load Guard :**
- schéma ClickHouse et chargeur de données (`sql/`, `scripts/load_data.py`) ;
- règles de risque, garde-fou, plan de secours, contrôles du critique, séries par joueur, calcul du backtest (`backend/app/`, 56 tests écrits avant le code) ;
- agents et pipeline (`pipeline.py`), appels Timestral, calculs SQL, stockage des plans et du journal d'actions dans ClickHouse, API d'approbation ;
- backtest sur 2025/26 (`scripts/run_backtest.py`) et page de résultats (`frontend/html/loadguard.html`).

Ce code a été écrit avec l'assistance de Claude Code (un assistant d'IA) ; les choix de conception ont été discutés et validés avec l'équipe.
Les jeux de données, Timestral, Mistral Large 4, ClickHouse et Langfuse viennent d'ailleurs.

## Limites connues

- « Maintenant » est **simulé** : les données s'arrêtent en juin 2026, donc la démo traite le 24 mai 2026 (Fulham-Newcastle) comme le jour avant le match.
- Les blessures viennent d'un fichier Transfermarkt séparé ; une blessure sans date de fin est comptée comme encore en cours.
- Le critique « code » signale des cas, il ne remplace pas un staff médical.
- Le build Docker du backend (torch CPU + Timestral) n'a pas pu être testé sur la machine de développement ; il tourne en local avec Python.
- Aucune évaluation par un expert football : les seuils (300 min sur 28 jours, 3 matchs sur 10 jours, 60 jours après blessure) sont des valeurs de départ.
