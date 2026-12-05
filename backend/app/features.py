"""SQL features for a squad at a Cut-off: Load, congestion and injury recency, computed in ClickHouse."""

from datetime import date

from . import db

SQUAD_FEATURES_SQL = """
SELECT
    p.player_id AS player_id,
    p.name AS name,
    p.position_group AS position,
    sumIf(a.minutes, a.date >= {cutoff:Date} - 28 AND a.date < {cutoff:Date}) AS load_28d_min,
    countIf(a.date >= {cutoff:Date} - 10 AND a.date < {cutoff:Date}) AS matches_last_10d,
    sumIf(a.minutes, a.date >= {season_start:Date} AND a.date < {cutoff:Date}) AS season_minutes,
    -- days since the latest injury ended; 0 if it has not ended yet; NULL if never injured
    if(any(i.last_end) IS NULL AND any(i.last_from) IS NULL, NULL,
       if(any(i.last_end) IS NULL OR any(i.last_end) >= {cutoff:Date}, 0,
          dateDiff('day', any(i.last_end), {cutoff:Date}))) AS days_since_injury
FROM appearances AS a
INNER JOIN players AS p ON p.player_id = a.player_id
LEFT JOIN (
    SELECT player_id, max(from_date) AS last_from, argMax(end_date, from_date) AS last_end
    FROM injuries WHERE from_date < {cutoff:Date} GROUP BY player_id
) AS i ON i.player_id = a.player_id
WHERE a.player_id IN (
    SELECT DISTINCT player_id FROM appearances
    WHERE club_id = {club_id:UInt32} AND date >= {cutoff:Date} - 120 AND date < {cutoff:Date}
)
GROUP BY p.player_id, p.name, p.position_group
ORDER BY season_minutes DESC
SETTINGS join_use_nulls = 1
"""


def season_start(cutoff: date) -> date:
    """July 1st of the season the Cut-off falls in."""
    return date(cutoff.year if cutoff.month >= 7 else cutoff.year - 1, 7, 1)


def squad_features(club_id: int, cutoff: date, query=db.query) -> list[dict]:
    """Every player who played for the club in the 120 days before the Cut-off, with his features."""
    return query(
        SQUAD_FEATURES_SQL,
        {"cutoff": cutoff, "club_id": club_id, "season_start": season_start(cutoff)},
    )
