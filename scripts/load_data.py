"""Load the Transfermarkt CSVs in data/ into ClickHouse (re-runnable).

Scope: top-5 leagues, seasons 2018/19 to 2025/26, players with >= 60 league appearances.
Every competition is kept for those players, because Load must count cups and Europe too.
Source tables are emptied and reloaded; forecasts, plans, action_log and agent_outputs are never touched.
"""

import os
import sys
from pathlib import Path

import pandas as pd
from dotenv import load_dotenv

try:
    import truststore

    truststore.inject_into_ssl()
except ImportError:
    pass

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")
DATA = ROOT / "data"

TOP5 = ["GB1", "ES1", "IT1", "FR1", "L1"]
FIRST_SEASON, LAST_SEASON = 2018, 2025  # season = start year, so 2018 is 2018/19
MIN_LEAGUE_APPEARANCES = 60
POSITION_GROUP = {"Goalkeeper": "GK", "Defender": "DEF", "Midfield": "MID", "Attack": "ATT"}
SOURCE_TABLES = ["appearances", "games", "players", "clubs", "injuries"]


def client():
    import clickhouse_connect

    host = os.environ["CLICKHOUSE_HOST"].removeprefix("https://").removeprefix("http://").rstrip("/")
    return clickhouse_connect.get_client(
        host=host,
        port=int(os.getenv("CLICKHOUSE_PORT", "8443")),
        username=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", ""),
        secure=os.getenv("CLICKHOUSE_SECURE", "true").lower() == "true",
        database=os.getenv("CLICKHOUSE_DATABASE", "default"),
    )


def insert(ch, table: str, df: pd.DataFrame) -> int:
    rows = df.astype(object).where(df.notna(), None).values.tolist()
    ch.insert(table, rows, column_names=list(df.columns))
    return len(rows)


def to_date(series: pd.Series) -> pd.Series:
    return pd.to_datetime(series, errors="coerce").dt.date.where(series.notna(), None)


def main() -> None:
    ch = client()

    for statement in (ROOT / "sql" / "001_schema.sql").read_text(encoding="utf-8").split(";"):
        if statement.strip() and not all(l.strip().startswith("--") or not l.strip() for l in statement.splitlines()):
            ch.command(statement)
    for table in SOURCE_TABLES:
        ch.command(f"TRUNCATE TABLE {table}")

    games = pd.read_csv(DATA / "games.csv.gz")
    app = pd.read_csv(DATA / "appearances.csv.gz").merge(
        games[["game_id", "season"]], on="game_id", how="left"
    )

    league = app[app.competition_id.isin(TOP5) & app.season.between(FIRST_SEASON, LAST_SEASON)]
    counts = league.groupby("player_id").size()
    selected = set(counts[counts >= MIN_LEAGUE_APPEARANCES].index)

    kept = app[app.player_id.isin(selected) & (app.date >= f"{FIRST_SEASON}-07-01")].copy()
    kept["date"] = to_date(kept["date"])
    out = kept.rename(columns={"player_club_id": "club_id", "minutes_played": "minutes", "yellow_cards": "yellow_cards"})
    out = out[["player_id", "game_id", "club_id", "date", "competition_id", "season",
               "minutes", "goals", "assists", "yellow_cards", "red_cards"]].fillna(0)
    n_app = insert(ch, "appearances", out)

    wanted = set(kept.game_id) | set(
        games[games.competition_id.isin(TOP5) & games.season.between(FIRST_SEASON, LAST_SEASON)].game_id
    )
    g = games[games.game_id.isin(wanted)][
        ["game_id", "competition_id", "season", "date", "home_club_id", "away_club_id",
         "home_club_name", "away_club_name"]].copy()
    g["date"] = to_date(g["date"])
    g[["home_club_name", "away_club_name"]] = g[["home_club_name", "away_club_name"]].fillna("")
    n_games = insert(ch, "games", g)

    p = pd.read_csv(DATA / "players.csv.gz", usecols=["player_id", "name", "position", "current_club_id"])
    p = p[p.player_id.isin(selected)].copy()
    p["position"] = p["position"].fillna("Missing")
    p["position_group"] = p["position"].map(POSITION_GROUP).fillna("UNK")
    n_players = insert(ch, "players", p[["player_id", "name", "position", "position_group", "current_club_id"]])

    c = pd.read_csv(DATA / "clubs.csv.gz", usecols=["club_id", "name", "domestic_competition_id"])
    c["domestic_competition_id"] = c["domestic_competition_id"].fillna("")
    n_clubs = insert(ch, "clubs", c)

    inj = pd.read_csv(DATA / "player_injuries.csv")
    inj = inj[inj.player_id.isin(selected)].copy()
    inj["from_date"], inj["end_date"] = to_date(inj["from_date"]), to_date(inj["end_date"])
    inj["injury_reason"] = inj["injury_reason"].fillna("unknown")
    n_inj = insert(ch, "injuries", inj[["player_id", "season_name", "injury_reason", "from_date",
                                        "end_date", "days_missed", "games_missed"]])

    print(f"appearances {n_app}, games {n_games}, players {n_players}, clubs {n_clubs}, injuries {n_inj}")


if __name__ == "__main__":
    try:
        main()
    except KeyError as exc:
        sys.exit(f"missing setting in .env: {exc}")
