"""Observations SoccerMon disponibles à l’instant capteur du replay."""

import csv
import json
from collections import defaultdict
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta
from itertools import groupby
from math import isfinite
from statistics import mean, median
from zipfile import ZipFile

from . import db


PLAYER = "TeamA-2d44f941-2f24-4fc2-afa8-611a091f2e93"
HR_HIGH_BPM = 170
SPEED_HIGH_M_S = 5.5
RECOVERY_SPEED_MAX_M_S = 2.0
RECOVERY_SECONDS = 60
SPRINT_MIN_SECONDS = 2
SECOND = timedelta(seconds=1)


@dataclass
class Window:
    end: datetime
    hr_valid_s: int
    gps_valid_s: int
    hr_bpm: float | None
    distance_m: float | None
    hr_change_60s_bpm: float | None
    hr_high_5m_s: int | None
    gps_high_s: int | None


def read_seconds(player, cutoff):
    # The export repeats 10 Hz readings alongside 100 Hz accelerometer samples.
    raw = db.query(
        """
        SELECT time, heart_rate, speed
        FROM soccermon_samples
        WHERE session_date = {session_date:Date}
          AND player_name = {player_name:String}
          AND time < {sensor_time:String}
        ORDER BY time
        """,
        {
            "session_date": cutoff.date(),
            "player_name": player,
            "sensor_time": cutoff.time().isoformat(),
        },
    )
    samples = defaultdict(list)
    for clock, repeats in groupby(raw, key=lambda row: row["time"]):
        readings = list(repeats)
        heart_rates = [row["heart_rate"] for row in readings if row["heart_rate"] and row["heart_rate"] > 0]
        speeds = [
            row["speed"] for row in readings
            if row["speed"] is not None and isfinite(row["speed"]) and row["speed"] >= 0
        ]
        samples[clock[:8]].append((mean(heart_rates) if heart_rates else None, mean(speeds) if speeds else None))

    seconds = {}
    for clock, readings in samples.items():
        at = datetime.fromisoformat(f"{cutoff.date()}T{clock}")
        seconds[at] = tuple(mean(values) if len(values) == 10 and None not in values else None
                            for values in zip(*readings))
    return seconds, len(raw)


def windows(seconds, cutoff, step):
    """Use the reference's half-open bins. A bin becomes available at its end."""
    period = timedelta(seconds=step)
    earliest = min(seconds)
    end = cutoff - ((cutoff - earliest) // period) * period + period
    result = {}

    def values(start, count, field):
        observed = (seconds.get(start + timedelta(seconds=i), (None, None))[field] for i in range(count))
        return [value for value in observed if value is not None]

    while end <= cutoff:
        begin = end - period
        heart_rates = values(begin, step, 0)
        speeds = values(begin, step, 1)
        past_heart_rates = values(begin - timedelta(minutes=1), step, 0)
        five_min_hr = values(end - timedelta(minutes=5), 300, 0)
        hr_bpm = mean(heart_rates) if len(heart_rates) == step else None
        result[end] = Window(
            end, len(heart_rates), len(speeds), hr_bpm,
            sum(speeds) if len(speeds) == step else None,
            hr_bpm - mean(past_heart_rates) if hr_bpm is not None and len(past_heart_rates) == step else None,
            sum(hr >= HR_HIGH_BPM for hr in five_min_hr) if len(five_min_hr) == 300 else None,
            sum(speed >= SPEED_HIGH_M_S for speed in speeds) if len(speeds) == step else None,
        )
        end += period
    return result


def sprint_recoveries(seconds, cutoff):
    begin = min(seconds)
    elapsed = (cutoff - begin) // SECOND
    timeline = (begin + i * SECOND for i in range(elapsed))

    def at_high_speed(at):
        _, speed = seconds.get(at, (None, None))
        return speed is not None and speed >= SPEED_HIGH_M_S

    sprints = 0
    recoveries = []
    for high_speed, points in groupby(timeline, at_high_speed):
        if not high_speed:
            continue
        sprint = list(points)
        if len(sprint) < SPRINT_MIN_SECONDS:
            continue
        sprint_end = sprint[-1] + SECOND
        available_at = sprint_end + RECOVERY_SECONDS * SECOND
        if sprint_end >= cutoff:
            continue
        sprints += 1
        if available_at > cutoff:
            continue
        recovery = [seconds.get(sprint_end + i * SECOND, (None, None)) for i in range(RECOVERY_SECONDS)]
        if any(speed is None or speed > RECOVERY_SPEED_MAX_M_S for _, speed in recovery):
            continue
        sprint_hr = [seconds[at][0] for at in sprint]
        finishing_hr = recovery[-1][0]
        if None in sprint_hr or finishing_hr is None:
            continue
        peak_hr = max(sprint_hr)
        recoveries.append({
            "sprint_start": sprint[0],
            "sprint_end": sprint_end,
            "available_at": available_at,
            "sprint_peak_hr_bpm": peak_hr,
            "recovery_end_hr_bpm": finishing_hr,
            "hr_drop_bpm": peak_hr - finishing_hr,
        })
    return {"sprints_ended": sprints, "recovery_count": len(recoveries),
            "latest": recoveries[-1] if recoveries else None}


def comparable_hr(computed, cutoff, step):
    period = timedelta(seconds=step)
    output = {"comparable_count": 0, "usual_hr_bpm": None, "excess_hr_bpm": None}
    effort = computed.get(cutoff - period)
    current_hr = computed[cutoff].hr_bpm
    if effort is None or effort.distance_m is None or current_hr is None:
        return output

    tolerance_m = max(5.0, effort.distance_m * 0.2)
    comparable = []
    past = cutoff - 2 * period
    while past - period in computed:
        past_effort, past_hr = computed[past - period], computed[past].hr_bpm
        if (past_effort.distance_m is not None and past_hr is not None
                and abs(past_effort.distance_m - effort.distance_m) <= tolerance_m
                and abs(past_effort.gps_high_s - effort.gps_high_s) <= 2):
            comparable.append(past_hr)
        past -= 2 * period

    output["comparable_count"] = len(comparable)
    if len(comparable) >= 3:
        output["usual_hr_bpm"] = median(comparable)
        output["excess_hr_bpm"] = current_hr - output["usual_hr_bpm"]
    return output


def subjective_history(path, player, cutoff):
    session_file = "subjective/training-load/session.json"
    fatigue_file = "subjective/wellness/fatigue.csv"
    with ZipFile(path) as archive:
        sessions = json.loads(archive.read(session_file)).get(player)
        fatigue = csv.DictReader(archive.read(fatigue_file).decode("utf-8-sig").splitlines())
        if sessions is None or player not in fatigue.fieldnames:
            return {"source": str(path), "missing": "pseudonyme absent des tables subjectives"}
        fatigue_rows = [{"date": row["Fatigue Data"], "fatigue": float(row[player])}
                        for row in fatigue if row[player]]

    day = cutoff.date()

    def previous(rows, days):
        return [{**row, "date": date.isoformat()} for row in rows
                if day - timedelta(days=days) <= (date := datetime.strptime(row["date"], "%d.%m.%Y").date()) < day]

    return {
        "source": str(path),
        "fields": {"sessions": session_file, "fatigue": fatigue_file},
        "duration_unit": "minutes",
        "availability": "calendar date only; replay date excluded",
        "same_day_excluded": {"sessions": sum(row["date"] == day.strftime("%d.%m.%Y") for row in sessions),
                              "fatigue": sum(row["date"] == day.strftime("%d.%m.%Y") for row in fatigue_rows)},
        "7d": {"sessions": previous(sessions, 7), "fatigue": previous(fatigue_rows, 7)},
        "28d": {"sessions": previous(sessions, 28), "fatigue": previous(fatigue_rows, 28)},
    }


def prepare_replay(player, cutoff, step, horizon, subjective=None):
    if cutoff.tzinfo is not None or cutoff.microsecond:
        raise ValueError("Utiliser l'horloge capteur à la seconde, sans fuseau.")
    if step <= 0 or horizon <= 0 or horizon % step:
        raise ValueError("L'horizon doit être un multiple positif du pas.")
    if (cutoff + timedelta(seconds=horizon)).date() != cutoff.date():
        raise ValueError("Le replay doit rester dans la date de l'extrait capteur.")
    seconds, raw_rows = read_seconds(player, cutoff)
    if not seconds or cutoff - min(seconds) < timedelta(seconds=step):
        raise ValueError("Aucune fenêtre de temps écoulé pour cette joueuse à cet instant.")
    known = windows(seconds, cutoff, step)
    if max(seconds) < cutoff - step * SECOND:
        raise ValueError("Aucune observation capteur dans la dernière tranche.")
    evidence = {
        "player_id": player,
        "clock": "sensor",
        "raw_source": "clickhouse:soccermon_samples",
        "raw_rows_before_cutoff": raw_rows,
        "step_s": step,
        "horizon_s": horizon,
        "window": asdict(known[cutoff]),
        "sprint_recovery": sprint_recoveries(seconds, cutoff),
        "comparable_hr": comparable_hr(known, cutoff, step),
        "subjective": subjective_history(subjective, player, cutoff) if subjective else None,
    }
    return seconds, known, evidence
