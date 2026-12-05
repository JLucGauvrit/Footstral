"""Construit le match rejoué par le front à partir d'un vrai match suivi par Metrica Sports.

Source : https://github.com/metrica-sports/sample-data (Sample_Game_2, données anonymisées,
libres d'usage en citant Metrica Sports). Positions des 22 joueurs et de la balle à 25 images/s.

Sortie (frontend/html/data/) :
  match.bin  : Int16 little-endian, 5 images/s, image par image :
               11 postes de notre équipe, 14 colonnes adverses, la balle ; (x, y) en décimètres
               sur un terrain 105 × 68, notre équipe attaquant vers x = 105. -32768 = absent.
  match.json : métadonnées (cadence, nombre d'images, buts, changements réels, source).

Usage : python3 build_match.py <dossier des CSV Metrica> <dossier de sortie>
"""
import json
import sys
from itertools import permutations
from pathlib import Path

import numpy as np
import pandas as pd

SRC = Path(sys.argv[1] if len(sys.argv) > 1 else "../../../data/metrica")
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else "../html/data")
GAME = "Sample_Game_2"
STEP = 5                      # 25 i/s -> 5 i/s
L, W = 105.0, 68.0
MISSING = -32768

# Postes de notre 4-3-3, dans l'ordre de STARTERS de js/mock.js (x vers le but adverse, y vers le bas).
SLOTS = [("GB", 6, 34), ("DD", 24, 58), ("DC", 19, 42), ("DC", 19, 26), ("DG", 24, 10), ("MDC", 36, 34),
         ("MC", 47, 47), ("MC", 47, 21), ("AD", 66, 56), ("BU", 72, 34), ("AG", 66, 12)]


def read_tracking(side):
    path = SRC / f"{GAME}_RawTrackingData_{side}_Team.csv"
    raw = pd.read_csv(path, skiprows=2)
    cols = list(raw.columns)
    names = []
    for i, c in enumerate(cols):
        if i < 3:
            names.append(["period", "frame", "time"][i])
        elif not c.startswith("Unnamed"):
            base = c.replace(" ", "")
            names.append(f"{base}_x")
        else:
            names.append(names[-1].replace("_x", "_y"))
    raw.columns = names
    return raw


home = read_tracking("Home")
away = read_tracking("Away")
assert (home.frame.values == away.frame.values).all()


def players(df):
    return [c[:-2] for c in df.columns if c.endswith("_x") and c != "Ball_x"]


def to_m(df, name):
    return df[f"{name}_x"].to_numpy() * L, df[f"{name}_y"].to_numpy() * W


# Orientation : notre équipe (Metrica « Home ») attaque toujours vers la droite.
hp = players(home)
gk = hp[0]                                    # première colonne = gardien
flip = {}
for period in (1, 2):
    m = home.period == period
    flip[period] = home.loc[m, f"{gk}_x"].mean() > 0.5
f = home.period.map(flip).to_numpy()


def despike(x, y, vmax, span=15):
    """Efface les sauts aberrants du suivi : une piste qui part plus vite que vmax m/s puis revient
    en moins de `span` images (0,6 s). Les vrais déplacements, eux, ne reviennent pas en arrière."""
    x, y = x.copy(), y.copy()
    step = vmax / 25
    jump = np.where(np.hypot(np.diff(x), np.diff(y)) > step)[0] + 1
    for i in jump:
        if np.isnan(x[i]) or np.isnan(x[i - 1]):
            continue
        for j in range(i + 1, min(len(x), i + span + 1)):
            if np.hypot(x[j] - x[i - 1], y[j] - y[i - 1]) <= step * (j - i + 1):
                x[i:j] = np.nan
                y[i:j] = np.nan
                break
    fill = lambda a: pd.Series(a).interpolate(limit=span, limit_area="inside").to_numpy()
    return fill(x), fill(y)


def oriented(df, name, vmax=12.0):
    x, y = to_m(df, name)
    x, y = np.where(f, L - x, x), np.where(f, W - y, y)
    return despike(x, y, vmax)


# Titulaires = présents à la première image ; remplaçants = apparus ensuite.
first = home.iloc[0]
starters = [p for p in hp if not np.isnan(first[f"{p}_x"])]
subs = [p for p in hp if p not in starters]
assert len(starters) == 11, starters

# Poste de chaque titulaire : affectation qui minimise l'écart entre position moyenne et poste type.
m1 = (home.period == 1).to_numpy()
mean = {p: np.array([np.nanmean(oriented(home, p)[0][m1]), np.nanmean(oriented(home, p)[1][m1])]) for p in starters}
field = [p for p in starters if p != gk]
pts = np.array([mean[p] for p in field])
pts = (pts - pts.mean(0)) / pts.std(0)
slots = np.array([[x, y] for _, x, y in SLOTS[1:]], float)
slots = (slots - slots.mean(0)) / slots.std(0)
cost = ((pts[:, None, :] - slots[None, :, :]) ** 2).sum(-1)
try:
    from scipy.optimize import linear_sum_assignment
    rows, cols = linear_sum_assignment(cost)
    order = dict(zip(cols, rows))
except ImportError:                           # repli : meilleure permutation (10! reste faisable)
    best = min(permutations(range(10)), key=lambda perm: sum(cost[i, perm[i]] for i in range(10)))
    order = {s: i for i, s in enumerate(best)}
slot_player = [gk] + [field[order[s]] for s in range(10)]

# Changements réels : le remplaçant reprend le poste du joueur qui disparaît au même moment.
tracks = {}
for s, p in enumerate(slot_player):
    tracks[s] = list(oriented(home, p))
real_subs = []
for p in subs:
    xs, ys = oriented(home, p)
    on = np.where(~np.isnan(xs))[0]
    if not len(on):
        continue
    start = on[0]
    # Le remplaçant apparaît à l'image même où le remplacé disparaît (chevauchement d'une image).
    def last_seen(s):
        ok = np.where(~np.isnan(tracks[s][0]))[0]
        return ok[-1] if len(ok) else -1
    s = min(tracks, key=lambda s: abs(last_seen(s) - start))
    assert abs(last_seen(s) - start) <= 2, (p, start)
    tracks[s][0] = np.where(np.isnan(tracks[s][0]), xs, tracks[s][0])
    tracks[s][1] = np.where(np.isnan(tracks[s][1]), ys, tracks[s][1])
    real_subs.append({"slot": s, "pos": SLOTS[s][0], "time": round(float(home.time.iloc[start]), 2)})

ap = players(away)
ball = oriented(home, "Ball", vmax=45.0)
# Ballon hors jeu (≈ 40 % du temps, non suivi) : il reste là où il est sorti, puis réapparaît au
# point de reprise. Seuls les trous de moins d'une seconde sont interpolés.
ball = tuple(pd.Series(a).interpolate(limit=25, limit_area="inside").ffill().bfill().to_numpy() for a in ball)

idx = np.arange(0, len(home), STEP)
n_ent = 11 + len(ap) + 1
buf = np.full((len(idx), n_ent, 2), MISSING, dtype="<i2")


def put(col, xy):
    x, y = xy
    for k, arr in ((0, x), (1, y)):
        v = arr[idx]
        ok = ~np.isnan(v)
        buf[ok, col, k] = np.round(v[ok] * 10).astype("<i2")


for s in range(11):
    put(s, tracks[s])
for j, p in enumerate(ap):
    put(11 + j, oriented(away, p))
put(11 + len(ap), ball)

# Petits trous de suivi des joueurs (quelques images) : on recopie la dernière position connue.
for col in range(11 + len(ap)):
    for k in (0, 1):
        v = buf[:, col, k]
        miss = v == MISSING
        if miss.any() and not miss.all():
            # Trous internes seulement : une piste ne déborde jamais avant l'entrée ni après la sortie.
            s = pd.Series(np.where(miss, np.nan, v.astype(float))).interpolate(limit=10, limit_area="inside")
            buf[:, col, k] = np.where(s.isna(), MISSING, s.round()).astype("<i2")

events = pd.read_csv(SRC / f"{GAME}_RawEventsData.csv")
goals = events[(events.Type == "SHOT") & events.Subtype.str.contains("GOAL", na=False)]
goal_list = [{"minute": int(r["Start Time [s]"] // 60), "time": float(r["Start Time [s]"]),
              "side": "home" if r.Team == "Home" else "away"} for _, r in goals.iterrows()]

OUT.mkdir(parents=True, exist_ok=True)
(OUT / "match.bin").write_bytes(buf.tobytes())
meta = {
    "source": "Metrica Sports, sample data, match 2 (anonymisé) — github.com/metrica-sports/sample-data",
    "fps": 25 / STEP,
    "frames": int(len(idx)),
    "entities": {"home": 11, "away": len(ap), "ball": 1},
    "scale": 10,
    "missing": MISSING,
    "duration": round(float(home.time.iloc[-1]), 2),
    "secondHalf": round(float(home.loc[home.period == 2, "time"].iloc[0]), 2),
    "slots": [s[0] for s in SLOTS],
    "slotPlayers": slot_player,
    "realSubs": real_subs,
    "goals": goal_list,
}
(OUT / "match.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1))
print(json.dumps({k: meta[k] for k in ("frames", "duration", "secondHalf", "slotPlayers", "realSubs", "goals")}, indent=1))
print("bytes", (OUT / "match.bin").stat().st_size, "flip", flip)
for s, p in enumerate(slot_player):
    print(SLOTS[s][0], p, mean[p].round(1))
