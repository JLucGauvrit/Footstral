"""Index local des distances IDSSE par joueur, match et période."""

import argparse
import json
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from math import hypot, isfinite
from pathlib import Path
from xml.etree import ElementTree as ET

from chdb.session import Session


STEP = timedelta(seconds=30)
FRAME = timedelta(milliseconds=40)
FRAME_COUNT = STEP // FRAME
MIN_COVERAGE = 0.99
PERIODS = {"firstHalf": 1, "secondHalf": 2}


def ch_time(at):
    if at.utcoffset() is None:
        raise ValueError("Horodatage IDSSE sans fuseau.")
    return at.astimezone(timezone.utc).replace(tzinfo=None).isoformat(sep=" ", timespec="milliseconds")


def fixture_clock(lineup_path, events_path):
    lineup = ET.parse(lineup_path)
    general = lineup.find(".//General")
    match_id = general.attrib["MatchId"]
    kickoff = datetime.fromisoformat(general.attrib["KickoffTime"])
    player_ids = {row.attrib["PersonId"] for row in lineup.iter("Player")}
    starts, ends = {1: kickoff}, {}
    for event in ET.parse(events_path).iter("Event"):
        if event.get("MatchId") != match_id:
            raise ValueError(f"Match incohérent dans {events_path}")
        for item in event:
            period = PERIODS.get(item.get("GameSection"))
            if period is None:
                continue
            if item.tag == "KickOff" and period == 2:
                starts[period] = datetime.fromisoformat(event.attrib["EventTime"])
            if item.tag == "FinalWhistle":
                ends[period] = datetime.fromisoformat(event.attrib["EventTime"])
    if set(starts) != {1, 2} or set(ends) != {1, 2} or not starts[1] < ends[1] < starts[2] < ends[2]:
        raise ValueError(f"Périodes non alignées pour {match_id}")
    return match_id, player_ids, starts, ends


def tracking_windows(tracking_path, match_id, player_ids, starts, ends):
    distances = defaultdict(float)
    counts = defaultdict(int)
    frame_set = None
    previous = None
    for action, element in ET.iterparse(tracking_path, events=("start", "end")):
        if action == "start" and element.tag == "FrameSet":
            if element.get("MatchId") != match_id:
                raise ValueError(f"Match incohérent dans {tracking_path}")
            frame_set = element
            period = PERIODS.get(element.get("GameSection"))
            player_id = element.get("PersonId")
            eligible = period is not None and player_id in player_ids
            previous = None
        if action != "end" or element.tag != "Frame":
            continue
        if eligible:
            at = datetime.fromisoformat(element.attrib["T"])
            n = int(element.attrib["N"])
            x, y = float(element.attrib["X"]), float(element.attrib["Y"])
            if starts[period] <= at <= ends[period] and isfinite(x) and isfinite(y):
                if previous is not None:
                    last_at, last_n, last_x, last_y = previous
                    if at - last_at == FRAME and n == last_n + 1:
                        step_number = ((at - starts[period] - timedelta(microseconds=1)) // STEP) + 1
                        key = (player_id, period, step_number)
                        distances[key] += hypot(x - last_x, y - last_y)
                        counts[key] += 1
                previous = at, n, x, y
            else:
                previous = None
        frame_set.remove(element)

    for key, count in counts.items():
        player_id, period, step_number = key
        end = starts[period] + step_number * STEP
        if end <= ends[period]:
            yield {
                "match_id": match_id, "player_id": player_id, "kickoff_at": ch_time(starts[1]),
                "match_end_at": ch_time(ends[2]),
                "window_end_at": ch_time(end), "period": period, "end_s": int(step_number * STEP.total_seconds()),
                "distance_m": distances[key] if count / FRAME_COUNT >= MIN_COVERAGE else None,
                "frame_count": count, "tracking_file": tracking_path.name,
            }


def build_index(connection, directory, fixtures):
    connection.query("""
        CREATE TABLE IF NOT EXISTS idsse_distance_30s (
            player_id String, match_id String, kickoff_at DateTime64(3, 'UTC'), match_end_at DateTime64(3, 'UTC'),
            period UInt8, end_s UInt32, window_end_at DateTime64(3, 'UTC'),
            distance_m Nullable(Float64), frame_count UInt16, tracking_file String
        ) ENGINE = ReplacingMergeTree ORDER BY (player_id, kickoff_at, match_id, period, end_s)
    """)
    for fixture in fixtures:
        files = [directory / f"{fixture}{suffix}.xml" for suffix in ("", "-events", "-tracking")]
        match_id, players, starts, ends = fixture_clock(*files[:2])
        if match_id != f"DFL-MAT-{fixture}":
            raise ValueError(f"Identifiant IDSSE inattendu pour {fixture}")
        rows = [json.dumps(row, allow_nan=False) for row in tracking_windows(files[2], match_id, players, starts, ends)]
        if not rows:
            raise ValueError(f"Aucune tranche de tracking pour {match_id}")
        connection.query("INSERT INTO idsse_distance_30s FORMAT JSONEachRow\n" + "\n".join(rows))
        print(f"{match_id}  {len(rows)} tranches importées", flush=True)


def prior_fixtures(connection, player_id, current_match_id, as_of):
    result = connection.query("""
        SELECT match_id, kickoff_at, count(distance_m) AS valid_windows,
               sum(distance_m) AS tracked_distance_m
        FROM idsse_distance_30s FINAL
        WHERE player_id = {player_id:String} AND window_end_at <= {as_of:DateTime64(3)}
          AND match_end_at <= (SELECT min(kickoff_at) FROM idsse_distance_30s WHERE match_id = {current_match_id:String})
        GROUP BY match_id, kickoff_at HAVING valid_windows > 0 ORDER BY kickoff_at
    """, "JSONEachRow", params={"player_id": player_id, "current_match_id": current_match_id, "as_of": ch_time(as_of)})
    return [json.loads(row) for row in str(result).splitlines()]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Indexer les distances du tracking public IDSSE dans ClickHouse.")
    parser.add_argument("--data", type=Path, required=True, help="Dossier des feuilles, événements et positions IDSSE.")
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("fixtures", nargs="+")
    args = parser.parse_args()
    args.database.parent.mkdir(parents=True, exist_ok=True)
    with Session(str(args.database)) as connection:
        build_index(connection, args.data, args.fixtures)
