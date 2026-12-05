"""Distance par tranche dans le tracking Metrica utilisé par Direct."""

import json
from functools import lru_cache
from math import floor

import numpy as np


STEP_S = 30
MIN_WINDOWS = 4


@lru_cache(maxsize=1)
def load_tracking(directory):
    metadata = json.loads((directory / "match.json").read_text(encoding="utf-8"))
    entities = sum(metadata["entities"].values())
    frames = np.fromfile(directory / "match.bin", dtype="<i2").reshape(metadata["frames"], entities, 2)
    return metadata, frames


def distance_history(metadata, frames, slot, cutoff):
    if not 0 <= slot < metadata["entities"]["home"]:
        raise ValueError("Poste Metrica introuvable.")
    if cutoff > metadata["duration"]:
        raise ValueError("Instant hors du match Metrica.")

    substitutions = [item["time"] for item in metadata["realSubs"] if item["slot"] == slot and item["time"] <= cutoff]
    stint_start = max(substitutions, default=0)
    half_start = metadata["secondHalf"] if cutoff >= metadata["secondHalf"] else 0
    begin = max(stint_start, half_start)
    fps = metadata["fps"]
    # Les postes sont réutilisés et l'orientation est normalisée par mi-temps.
    first_frame = floor(begin * fps) + 1 if begin else 0
    end_frame = min(floor(cutoff * fps), len(frames) - 1)
    step_frames = round(fps * STEP_S)
    complete_windows = (end_frame - first_frame) // step_frames
    if complete_windows < MIN_WINDOWS:
        raise ValueError("Attendre quatre tranches de suivi sur le même joueur et dans la même mi-temps.")

    track = frames[end_frame - complete_windows * step_frames:end_frame + 1, slot]
    present = (track != metadata["missing"]).all(axis=1)
    displacements = np.diff(track.astype(np.float64), axis=0) / metadata["scale"]
    metres = np.hypot(displacements[:, 0], displacements[:, 1]).reshape(-1, step_frames)
    complete = (present[:-1] & present[1:]).reshape(-1, step_frames)
    history = [
        {"x": relative, "end_s": cutoff + relative, "y": float(total) if covered == step_frames else None,
         "coverage": float(covered / step_frames)}
        for relative, total, covered in zip(
            range(-STEP_S * (complete_windows - 1), 1, STEP_S), metres.sum(axis=1), complete.sum(axis=1)
        )
    ]
    if history[-1]["y"] is None or sum(point["y"] is not None for point in history) < MIN_WINDOWS:
        raise ValueError("Couverture du tracking insuffisante pour prévoir la distance.")
    return history, stint_start, begin
