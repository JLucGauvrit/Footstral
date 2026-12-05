# Load Guard : contrat d'API (pour le front)

Toutes les routes sont sous `/api` (nginx les envoie au backend). JSON partout. Un run d'agent dure **1 à 2 minutes** (le premier run charge aussi Timestral) : afficher un état "en cours".

La page `frontend/html/loadguard.html` est un exemple complet qui utilise toutes ces routes.

## `POST /api/loadguard/run`

Lance les agents et enregistre un plan **en attente**. Rien n'est exécuté.

Corps (tous les champs ont une valeur par défaut) :

```json
{ "question": "Composition pour le prochain match ?", "club_id": 931, "club_name": "Fulham", "cutoff": "2026-05-24" }
```

`cutoff` = la date traitée comme « maintenant » : seuls les matchs avant elle sont connus.

Réponse `200` :

```json
{
  "plan_id": "d936d9d6-...",
  "state": "pending",
  "trace_url": "https://cloud.langfuse.com/project/.../traces/...",
  "cost_usd": 0.03343,
  "seconds": 118.6,
  "scores": { "caps_respected": 1.0, "grounded_numbers": 1.0, "mae_ratio_vs_last_value": 0.67, "ranking_corr": 0.22 },
  "storage_errors": [],
  "llm_calls": [{ "agent": "orchestrator", "model": "mistral-large-latest", "in": 161, "out": 1550, "usd": 0.0 }],
  "plan": {
    "message": "texte pour le coach (français), chaque prévision est suivie de sa fourchette",
    "used_fallback": false,
    "guardrail_violations": [],
    "timestral_model": "Timestral-123M",
    "critic": { "verdict": "caution", "summary": "...", "flags": ["Wilson : fourchette très large (0.0 à 2.31) ..."] },
    "lineup": [
      {
        "player_id": "123", "name": "Harry Wilson", "position": "ATT",
        "role": "start", "minutes": 90, "minute_cap": 90,
        "risk": "green", "risk_reasons": [],
        "forecast": { "point": 0.76, "q10": 0.0, "q90": 2.31 }
      }
    ]
  }
}
```

- `role` : `start`, `sub` (entre en cours de match, 30 min max) ou `rest`.
- `position` : `GK`, `DEF`, `MID`, `ATT`. `forecast` vaut `null` pour GK et DEF (règles seules).
- `risk` : `green` (plafond 90), `orange` (70), `red` (0, au repos). `risk_reasons` explique pourquoi.
- `forecast.point` est une **valeur attendue** (buts + passes par 90 min). Elle peut être au-dessus de `q90` : toujours afficher `q10` et `q90` à côté, jamais le chiffre seul.
- Erreur `422` : pas assez de joueurs trouvés pour ce club avant cette date.

## `GET /api/plans/{plan_id}`

```json
{ "id": "d936d9d6-...", "state": "pending", "plan": { "...": "même contenu que plan ci-dessus" } }
```
`state` : `pending`, `approved` ou `rejected`. `404` si le plan n'existe pas.

## `POST /api/plans/{plan_id}/approve` et `/reject`

Corps : `{ "decided_by": "coach", "comment": "facultatif" }`

Réponse : le plan avec son nouvel `state`. L'approbation écrit `approved` puis `executed_simulated` dans `action_log` (l'exécution est simulée). Le rejet n'écrit que `rejected`.

**Une décision est définitive** : une 2e décision sur le même plan renvoie `409` et ne change rien.

## `GET /api/backtest`

Dernier backtest sur la saison 2025/26 (données jamais vues par le modèle), un objet par modèle et type de prévision :

```json
[{ "model": "Timestral-123M", "point_forecast": "median", "mae": 0.374, "mae_last_value": 0.556,
   "mae_mean_last_5": 0.530, "ratio_vs_last": 0.67, "coverage_q10_q90": 0.89, "spearman": 0.12,
   "n_cases": 4636, "n_players": 935, "n_origins": 6, "made_at": "..." }]
```

`point_forecast` : `median` (erreur sur un match typique) ou `mean_of_quantiles` (valeur attendue, utilisée pour classer les joueurs).
