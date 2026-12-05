# Contrat front ↔ back

Le front (`frontend/html`) tourne aujourd'hui sur des **données de démo** générées par `js/mock.js`.
Pour le brancher sur les vraies données, le backend expose les routes ci-dessous avec **les mêmes formes d'objets** ; il suffit ensuite de remplacer les appels à `mock.js` dans `js/app.js` par des `fetch`.

Ajouter `?api` à l'URL active déjà l'envoi des décisions du coach (`POST /feedback`).

## Conventions

- `n` : numéro de maillot (entier), identifiant d'affichage. `code` : identifiant anonyme SoccerMon (ex. `A-07C6`).
- `reserve` : % de l'intensité habituelle de la joueuse (100 = son niveau normal). Seuil d'alerte : **60**.
- Toute prévision vient de Timestral et se donne en quantiles `q10 / q50 / q90`.
- Minutes de match entières, de 0 à 95.

## Routes attendues

### `GET /api/squad`
Effectif et forme du matin.
```json
[{
  "n": 12, "code": "A-07C6", "name": "Joueuse 12", "pos": "MC", "starter": true,
  "forme": 44,
  "wellness": { "sleepH": 6, "sleepQ": 3, "soreness": 3, "fatigue": 4, "stress": 4, "acwr": 1.46 },
  "forme_series": {
    "history":  [{ "x": -13, "y": 58.2 }, "…", { "x": 0, "y": 44 }],
    "forecast": [{ "x": 0, "q10": 44, "q50": 44, "q90": 44 }, "…", { "x": 7, "q10": 31, "q50": 40, "q90": 47 }]
  }
}]
```
`forme` vient du questionnaire SoccerMon + charge (ACWR) ; `forecast` = Timestral sur la série de forme, 7 jours.

### `GET /api/match/{match_id}/state?minute=55`
État de chaque joueuse sur le terrain à la minute donnée.
```json
{
  "minute": 55,
  "score": { "home": 1, "away": 1 },
  "players": [{
    "n": 12, "entered": 0, "played": 55,
    "position": { "x": 47.3, "y": 21.8 },
    "reserve": 62.1, "slope": -0.62, "hr": 171,
    "eta": { "early": 2, "mid": 4, "late": 9 },
    "status": "out"
  }]
}
```
- `position` en mètres sur un terrain 105 × 68 (x = longueur, vers le but adverse).
- `eta` = minutes avant de passer sous le seuil selon q10 / q50 / q90 (`null` si pas dans l'horizon de 20 min, `0` si déjà dessous).
- `status` : `ok`, `watch` (sous 70 % ou seuil prévu dans les 20 min), `out` (seuil prévu dans les 10 min, ou déjà franchi).

### `GET /api/match/{match_id}/players/{n}/series?metric=reserve|hr&minute=55`
```json
{
  "history":  [{ "x": 0, "y": 88.1 }, "…", { "x": 55, "y": 62.1 }],
  "forecast": [{ "x": 55, "q10": 62.1, "q50": 62.1, "q90": 62.1 }, "…", { "x": 75, "q10": 41, "q50": 49, "q90": 56 }]
}
```

### `GET /api/match/{match_id}/recommendations?minute=55`
Sortie de l'agent (orchestrateur Mistral Large 4). Une entrée par changement conseillé, la plus urgente d'abord.
```json
[{
  "id": "12-55", "minute": 55,
  "out": { "n": 12 }, "in": { "n": 15 },
  "reserve": 62, "eta": { "early": 2, "mid": 4, "late": 9 },
  "detail": "Réserve 62 %, tendance -6,2 pts sur 10 min. Joueuse 15 est la plus fraîche du banc à ce poste (forme 73).",
  "reason": "… texte complet …",
  "trace_url": "https://cloud.langfuse.com/project/…/traces/…",
  "trace": {
    "id": "…", "latency": "4.1", "cost": "0.012",
    "steps": [{ "agent": "Agent données", "model": "ClickHouse", "text": "…", "code": "SELECT …" }]
  }
}]
```
`trace.steps` alimente la fenêtre « Pourquoi ? » ; `trace_url` y ajoute le lien Langfuse.

### `POST /api/recommendations/{id}/feedback`  ← déjà appelé par le front (avec `?api`)
```json
{ "decision": "accept" | "snooze", "player": 12, "replacement": 15, "minute": 55 }
```
À enregistrer comme **score Langfuse** sur la trace de la recommandation (ex. `coach_agreement` = 1 si `accept`, 0 sinon) et dans ClickHouse. Ça donne l'évaluation « accord coach / IA ».

### Déjà existantes (bandeau d'état)
`GET /api/health`, `GET /api/clickhouse/ping`, `GET /api/langfuse/ping`.

### `POST /api/replay/forecast`

L’onglet Cardio SoccerMon sélectionne l’heure capteur pour les mesures de la joueuse norvégienne de l’équipe A, sur l’enregistrement du 11 juillet 2020.

```json
{ "sensor_as_of": "2020-07-11T12:32:30" }
```

Le graphique affiche `series.hr_bpm.history` et `series.hr_bpm.forecast`. L’historique vient du parquet capteur SoccerMon, à raison d’une FC moyenne par tranche de 30 secondes. Le modèle renvoie dix tranches de prévision, avec `q10`, `q50`, `q90`. Un rapport de performance existe le même jour pour le même pseudonyme. Le cutoff reste sur l’horloge capteur. Le backend se configure avec `FOOTSTRAL_SENSOR_FILE`.

## Positions sur le terrain (vrai match rejoué)
Le terrain rejoue un vrai match : **Metrica Sports, données d'exemple, match 2** (anonymisé, libre d'usage en citant la source, https://github.com/metrica-sports/sample-data).
`frontend/tools/build_match.py` le convertit en `frontend/html/data/match.bin` + `match.json` (5 images/s, notre équipe attaque toujours vers x = 105, durée 94 min, score final 3-2 avec les vrais buts).
Les 11 pistes de « Home » sont attribuées aux postes de notre 4-3-3 ; une remplaçante reprend la piste du poste de la joueuse qu'elle remplace.
Quand le backend fournira `position` dans `/state`, il suffira de remplacer `homePosition` / `awayPositions` / `ballAt` de `js/mock.js`.

## Avant-match : composition proposée
Écran `#/avant-match`. Le calcul tourne aujourd'hui dans `js/mock.js` (`proposeXI`) ; le backend pourra le reprendre tel quel.
- Valeur d'une joueuse à un poste = aptitude au poste (1 au poste naturel, 0,75 à 0,9 sur un poste voisin) × (½ niveau habituel + ½ forme du matin) − risque de blessure (charge aiguë/chronique au-dessus de 1,3, fatigue ≥ 4, courbatures ≥ 4). +2 à la joueuse déjà alignée, pour ne pas changer pour un gain marginal.
- Affectation optimale des 11 postes du 4-3-3 sur les 18 joueuses (méthode hongroise).

### `GET /api/lineup/proposal` (à faire)
```json
{ "proposed": [1, 2, 4, 5, 3, 6, 8, 10, 17, 9, 11], "current": [1, 2, 4, 5, 3, 6, 8, 12, 7, 9, 11],
  "index": { "current": 75, "proposed": 80 },
  "changes": [{ "slot": 7, "pos": "MC", "out": 12, "in": 10, "gain": 24, "why": ["forme basse (44)", "charge aiguë/chronique élevée (1,46)"] }] }
```
Les listes suivent l'ordre des postes : GB, DD, DC, DC, DG, MDC, MC, MC, AD, BU, AG.

### `POST /api/lineup/feedback`  ← déjà appelé par le front (avec `?api`)
```json
{ "decision": "accept" | "keep", "proposed": [ … ], "current": [ … ] }
```
À enregistrer comme score Langfuse (`lineup_agreement` = 1 si `accept`, 0 sinon), comme `coach_agreement` pour les changements en match.
