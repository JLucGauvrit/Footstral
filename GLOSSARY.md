# Load Guard

A pre-match agent that forecasts each player's output with uncertainty, then proposes who starts, who comes on late and who rests, within minute caps. A human approves every plan.

## Language

**Squad**:
The set of players of one club (the demo uses Fulham) from whom the coach picks for a **Fixture**.
_Avoid_: Team, roster

**Fixture**:
The next match the coach is preparing for. In the demo it is a real past match picked by the **Cut-off**.
_Avoid_: Game, next game

**Cut-off**:
The date treated as "now". Data before it is known history, and matches after it form the **Held-out window**.
_Avoid_: Today, current date

**Held-out window**:
The matches after the **Cut-off** that Timestral never saw, used for the **Backtest**.
_Avoid_: Test set, holdout

**Contribution rate**:
A player's goals plus assists per 90 minutes in one played match. It is the performance measure that gets forecast, and it is not xG.
_Avoid_: Performance, rating, xG

**Forecast**:
Timestral's prediction of a player's **Contribution rate** for the next matches, as a median with a q10 to q90 range.
_Avoid_: Prediction, projection

**Load**:
The minutes a player has played in the last 28 days, computed in SQL.
_Avoid_: Fatigue, workload

**Risk level**:
Green, orange or red, assigned to a player from **Load**, fixture congestion and injury recency by fixed rules in code.
_Avoid_: Risk score, status

**Minute cap**:
The maximum minutes a player may play, set by their **Risk level**: green 90, orange 70, red 0, and 30 for a late substitute.
_Avoid_: Limit, quota

**Plan**:
The proposed lineup for a **Fixture**: starters, late substitutes and rested players, each with minutes, **Forecast** range and a reason.
_Avoid_: Recommendation, lineup

**Slot**:
One place in the fixed 4-3-3 formation (1 goalkeeper, 4 defenders, 3 midfielders, 3 attackers) that only a player of the matching position may fill, whether as starter or substitute.
_Avoid_: Role, spot

**Guardrail**:
The check that rejects a **Plan** which breaks a **Minute cap**, the formation or the red-player rule, so that the fallback plan is used instead.
_Avoid_: Validator, filter

**Critic**:
The agent that flags wide **Forecast** ranges and conflicts before a **Plan** goes to the human.
_Avoid_: Reviewer

**Approval**:
The staff's decision, approved or rejected, on a **Plan**, written to the action log. Nothing is executed without it, and execution is simulated.
_Avoid_: Sign-off, confirmation

**Backtest**:
Comparing Timestral's **Forecast** against actual results in the **Held-out window**, measured against the baselines "last value" and "mean of last 5 matches".
_Avoid_: Validation, evaluation
