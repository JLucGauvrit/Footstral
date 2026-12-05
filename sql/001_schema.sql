-- Load Guard schema. Source data tables are reloaded by scripts/load_data.py;
-- forecasts, plans, action_log and agent_outputs are written by the agents and never truncated.

CREATE TABLE IF NOT EXISTS appearances (
    player_id      UInt32,
    game_id        UInt32,
    club_id        UInt32,
    date           Date,
    competition_id LowCardinality(String),
    season         UInt16,
    minutes        UInt16,
    goals          UInt8,
    assists        UInt8,
    yellow_cards   UInt8,
    red_cards      UInt8
) ENGINE = MergeTree ORDER BY (player_id, date);

CREATE TABLE IF NOT EXISTS games (
    game_id        UInt32,
    competition_id LowCardinality(String),
    season         UInt16,
    date           Date,
    home_club_id   UInt32,
    away_club_id   UInt32,
    home_club_name String,
    away_club_name String
) ENGINE = MergeTree ORDER BY (date, game_id);

CREATE TABLE IF NOT EXISTS players (
    player_id      UInt32,
    name           String,
    position       LowCardinality(String),  -- raw Transfermarkt position
    position_group LowCardinality(String),  -- GK, DEF, MID, ATT or UNK
    current_club_id Nullable(UInt32)
) ENGINE = MergeTree ORDER BY player_id;

CREATE TABLE IF NOT EXISTS clubs (
    club_id UInt32,
    name    String,
    domestic_competition_id LowCardinality(String)
) ENGINE = MergeTree ORDER BY club_id;

CREATE TABLE IF NOT EXISTS injuries (
    player_id     UInt32,
    season_name   String,
    injury_reason String,
    from_date     Nullable(Date),
    end_date      Nullable(Date),
    days_missed   Nullable(Float32),
    games_missed  Nullable(Float32)
) ENGINE = MergeTree ORDER BY player_id;

-- Every Timestral forecast: when it was made and which model size made it.
CREATE TABLE IF NOT EXISTS forecasts (
    run_id      String,
    made_at     DateTime DEFAULT now(),
    model       LowCardinality(String),      -- e.g. Timestral-123M
    player_id   UInt32,
    origin_date Date,                        -- the Cut-off: only earlier matches were used
    step        UInt8,                       -- 1 = next match
    q10         Float32,
    median      Float32,
    q90         Float32,
    mean        Float32 DEFAULT 0            -- mean of the 21 quantiles
) ENGINE = MergeTree ORDER BY (model, origin_date, player_id, step);

CREATE TABLE IF NOT EXISTS plans (
    id         String,
    run_id     String,
    created_at DateTime64(3) DEFAULT now64(3),
    state      LowCardinality(String),       -- pending, approved or rejected
    plan       String                        -- JSON
) ENGINE = ReplacingMergeTree(created_at) ORDER BY id;

CREATE TABLE IF NOT EXISTS action_log (
    plan_id    String,
    action     LowCardinality(String),       -- approved, rejected, executed_simulated
    decided_by String,
    comment    String,
    at         DateTime64(3) DEFAULT now64(3)
) ENGINE = MergeTree ORDER BY (plan_id, at);

CREATE TABLE IF NOT EXISTS agent_outputs (
    run_id     String,
    agent      LowCardinality(String),
    output     String,
    trace_id   String,
    created_at DateTime64(3) DEFAULT now64(3)
) ENGINE = MergeTree ORDER BY (run_id, created_at);

-- One row per (run, model, point forecast): the held-out backtest numbers shown in the UI.
CREATE TABLE IF NOT EXISTS backtest_results (
    run_id           String,
    made_at          DateTime DEFAULT now(),
    model            LowCardinality(String),
    point_forecast   LowCardinality(String),  -- median or mean_of_quantiles
    mae              Float64,
    mae_last_value   Float64,
    mae_mean_last_5  Float64,
    ratio_vs_last    Nullable(Float64),
    coverage_q10_q90 Float64,
    n_cases          UInt32,
    n_players        UInt32,
    n_origins        UInt8,
    spearman         Nullable(Float64)       -- ranking quality vs the actual next-match rate
) ENGINE = MergeTree ORDER BY (run_id, model, point_forecast);
