# PRD : Load Guard (agent d'avant-match)
Hackathon Ahead of Time (Mistral x ClickHouse), 5 déc. 2026. Track : Open (idée perso).
**Deadline : 16:00 (slides) / 17:00 (pack). Traiter 16:00 comme réelle et faire confirmer.**
Rendu : repo + vidéo de démo + lien projet Langfuse. Enregistrer l'équipe avant 12:30.

## 1. Objectif
Aider le coach à choisir pour le prochain match : qui démarre, qui entre à la 60e, qui se repose, avec un plafond de minutes.
Forecast : performance par 90 min de chaque joueur (Timestral, médiane + q10/q90).
Prescription : composition + minutes, justifiée avec l'incertitude. Le staff approuve avant toute exécution (simulée).
On ne prétend PAS prédire la blessure ni prouver que la rotation l'évite.

## 2. Règles obligatoires (checklist)
| Règle du pack | État du squelette `prematch.zip` | À faire |
|---|---|---|
| Prévisions par Timestral (autres modèles = baseline seulement) | Code prêt, non testé avec les vrais poids | Lancer avec 123M puis 209M, vérifier les shapes |
| Mistral Large 4 décide quoi faire de la prévision | 1 appel dans `agent.py` | Vérifier le nom du modèle |
| Tout dans ClickHouse (données brutes, chaque prévision avec date et taille du modèle, chaque sortie d'agent) | Schéma écrit, AUCUNE écriture codée | Coder les inserts `matches`, `forecasts`, `action_log` |
| Tout dans Langfuse (si un agent tourne, il y a une trace) | Instrumenté, non testé | Tester avec les clés, vérifier dans l'UI |
| 1 backtest sur fenêtre jamais vue | `backtest.py` fait (MAE vs baselines, couverture) | Lancer sur les vraies données, afficher dans l'UI |
| Rien n'agit sans approbation humaine | Aucune UI, pas d'approbation | UI avec Approuver/Rejeter qui écrit dans `action_log` |
| Dire ce qui est nouveau | Rien | Section "Fait pendant l'event" dans le README |

## 3. Barème (100 pts) et ce qu'il faut pour chaque ligne
1. **Qualité prévision et prescription (25)** : backtest sur données non vues, comparé à "dernière valeur" ; montrer aussi les cas où le modèle se trompe. Un holdout est noté au jugement : prévoir de pouvoir relancer le pipeline vite sur de nouvelles données.
2. **Multi-agent (25)** : GAP. Le squelette n'a qu'un agent. Ajouter des rôles clairs : orchestrateur Large 4, agent données (SQL), agent prévision (Timestral), critique (vérifie les bandes larges et les conflits avant action), rédacteur (compose le plan). Un humain valide.
3. **Observabilité et évaluation (20)** : une trace par run, au moins 1 évaluation notée (déjà : ratio MAE vs naïf ; ajouter un score LLM-as-judge ou "plan respecte les plafonds"), et le **coût par run** (GAP : calculer depuis les tokens).
4. **ClickHouse à grande échelle (15)** : GAP. Faire les features (charge 28 j, repos, etc.) en SQL, pas en pandas ; beaucoup de séries (centaines de joueurs) ; prévisions stockées pour réutilisation.
5. **Décision et impact (15)** : phrase finale au coach avec la fourchette à côté, jamais un chiffre seul.

## 4. Données
Table `matches` : player_id, player_name, position, date, minutes, perf_per90, injured. Calendrier des matchs. Au moins 2 à 3 saisons, plusieurs centaines de joueurs.
Pistes non vérifiées : dataset Zenodo congestion/blessures Premier League 2012 à 2025 ; `transfermarkt-datasets` (apparitions, sans blessures). Décision de bascule vers la Track 1 (M5, préchargée) si rien n'est chargé à 11:40 (déjà dépassé : décider maintenant).
Timestral ne prend que des nombres ordonnés (pas de dates). La série par joueur ne garde que les matchs joués.
Limites : performance sans minutes jouées = NaN, pas 0.

## 5. Architecture
ClickHouse (matches, calendar, forecasts, action_log) -> agent données (SQL features) -> agent prévision (Timestral, par lot) -> règles de risque (code) -> critique -> Large 4 compose le plan -> guardrail (formation, plafonds, pas de rouge) -> UI -> approbation -> `action_log` (exécution simulée).
Règles de risque (`risk.py`) : charge 28 j > 300 min, 3+ matchs sur 10 jours, blessure < 60 j (rouge si < 21 j). Plafonds : vert 90, orange 70, rouge 0 ; remplaçant "from 60" max 30. Seuils à régler.
Le LLM ne calcule aucun chiffre : il cite ceux des outils.

## 6. Critères d'acceptation
- Un run complet produit : prévisions stockées (date + modèle), plan validé, trace Langfuse avec coût, score d'évaluation.
- Backtest affiché : MAE Timestral vs baseline, couverture q10-q90, nombre de joueurs et d'origines.
- Rejeter un plan écrit "rejected" dans `action_log` ; rien ne s'exécute sans "approved".
- Le plan viole une règle (minutes, formation) -> la guardrail le rejette et le fallback prend le relais.

## 7. Démo (3 à 5 min)
1. Question du coach : "composition pour dimanche ?"
2. Plan de l'orchestrateur et agents appelés.
3. SQL et appel Timestral qui ont produit les chiffres.
4. Décision avec fourchette : "A démarre (0,55 xG/90, q10 0,40, q90 0,70) ; B entre à la 60e, plafond 30 min (charge 310 min, blessé il y a 6 semaines)."
5. Trace Langfuse de ce run (latence, coût). 6. Bouton Approuver, puis Rejeter sur un autre plan.
Honnêteté : dire où le modèle se trompe et que l'effet sur les blessures n'est pas prouvé.

## 8. Planning (jusqu'à 16:00)
12:08-12:30 enregistrer l'équipe, dataset trouvé, Timestral téléchargé.
12:30-13:30 données dans ClickHouse, features en SQL, vrai run Timestral, backtest.
13:30-14:30 rôles d'agents, Langfuse (traces, score, coût).
14:30-15:15 UI + approbation + écriture `action_log`.
15:15-15:45 gel, vidéo de démo, README.
15:45-16:00 soumission (repo, vidéo, lien Langfuse).

## 9. Risques
Pas de données à temps (basculer Track 1) ; Timestral/Hugging Face lent (123M d'abord) ; guardrail trop stricte qui force toujours le fallback ; deadline 16:00 vs 17:00 ; effet blessure non prouvable (ne pas le prétendre) ; module "blessure en direct" d'un coéquipier : séparé, mêmes tables et même projet Langfuse si possible, sinon hors périmètre du pitch.
