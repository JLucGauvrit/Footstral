"""Banc d'essai Gradio de l'agent Footstral.

Appelle le backend comme le ferait le front (POST /api/agent/run) et mesure :
latence, taux de succès, couverture de mots-clés attendus et, si une clé
Mistral est disponible, une note 0-10 donnée par un juge LLM.

Chaque run de benchmark utilise un session_id Langfuse `bench-<run>` : toutes
ses traces se retrouvent regroupées dans la même session côté Langfuse.

Variables d'environnement :
  BENCH_AGENT_URL      URL de l'agent (défaut http://backend:8000/api/agent/run)
  BENCH_TIMEOUT        timeout d'un appel, en secondes (défaut 300)
  MISTRAL_API_KEY      active le juge LLM (optionnel)
  BENCH_JUDGE_MODEL    modèle du juge (défaut mistral-large-latest)
  BENCH_USER / BENCH_PASSWORD   protège l'interface par mot de passe (optionnel)
"""

import concurrent.futures as cf
import json
import os
import tempfile
import time
import unicodedata
import uuid
from datetime import datetime
from pathlib import Path

import gradio as gr
import httpx
import pandas as pd

AGENT_URL = os.getenv("BENCH_AGENT_URL", "http://backend:8000/api/agent/run")
TIMEOUT = float(os.getenv("BENCH_TIMEOUT", "300"))
MISTRAL_API_KEY = os.getenv("MISTRAL_API_KEY", "")
JUDGE_MODEL = os.getenv("BENCH_JUDGE_MODEL", "mistral-large-latest")
MISTRAL_URL = "https://api.mistral.ai/v1/chat/completions"
DATASETS_DIR = Path(os.getenv("BENCH_DATASETS_DIR", Path(__file__).parent / "datasets"))
OUTPUT_DIR = Path(tempfile.mkdtemp(prefix="bench-"))

DATASET_COLUMNS = ["question", "attendu", "mots_cles"]
RESULT_COLUMNS = [
    "id", "rep", "statut", "latence_s", "mots_cles_ok", "note_juge",
    "question", "reponse", "justification_juge", "trace_url", "erreur",
]

JUDGE_PROMPT = (
    "Tu évalues les réponses de l'agent Footstral, assistant du staff d'une équipe "
    "de football féminin. À partir de prévisions (Timestral, quantiles q10/q50/q90) "
    "et de l'état des joueuses, il doit proposer des actions concrètes et chiffrées, "
    "en français, brièvement.\n"
    "Note la réponse de 0 à 10 selon : pertinence, exactitude par rapport à la "
    "réponse attendue si elle est fournie, caractère actionnable et chiffré, concision.\n"
    'Réponds uniquement en JSON : {"note": <entier 0-10>, "justification": "<une phrase>"}'
)

# httpx.Client est thread-safe : un seul pool de connexions pour tous les workers.
_http = httpx.Client(timeout=TIMEOUT)


# --- Appels -----------------------------------------------------------------

def _error_detail(resp: httpx.Response) -> str:
    try:
        return str(resp.json().get("detail", resp.text))
    except ValueError:
        return resp.text


def call_agent(question: str, session_id: str | None = None) -> dict:
    t0 = time.perf_counter()
    try:
        resp = _http.post(AGENT_URL, json={"question": question, "session_id": session_id})
    except httpx.HTTPError as exc:
        return {"statut": "erreur", "latence_s": time.perf_counter() - t0,
                "erreur": f"{type(exc).__name__} : {exc}"}
    latency = time.perf_counter() - t0
    if resp.status_code != 200:
        return {"statut": "erreur", "latence_s": latency,
                "erreur": f"HTTP {resp.status_code} : {_error_detail(resp)}"}
    data = resp.json()
    return {"statut": "ok", "latence_s": latency,
            "reponse": data.get("answer", ""), "trace_url": data.get("trace_url") or ""}


def judge(question: str, expected: str, answer: str) -> tuple[float | None, str]:
    user = f"Question :\n{question}\n\n"
    if expected:
        user += f"Réponse attendue :\n{expected}\n\n"
    user += f"Réponse de l'agent :\n{answer}"
    try:
        resp = _http.post(
            MISTRAL_URL,
            headers={"Authorization": f"Bearer {MISTRAL_API_KEY}"},
            json={
                "model": JUDGE_MODEL,
                "temperature": 0,
                "response_format": {"type": "json_object"},
                "messages": [{"role": "system", "content": JUDGE_PROMPT},
                             {"role": "user", "content": user}],
            },
        )
        resp.raise_for_status()
        verdict = json.loads(resp.json()["choices"][0]["message"]["content"])
        return float(verdict["note"]), str(verdict.get("justification", ""))
    except Exception as exc:  # noqa: BLE001 - le juge ne doit jamais casser le run
        return None, f"juge indisponible : {exc}"


# --- Scores -----------------------------------------------------------------

def _normalize(text: str) -> str:
    text = unicodedata.normalize("NFKD", text.lower())
    return "".join(c for c in text if not unicodedata.combining(c))


def keyword_score(answer: str, spec: str) -> float | None:
    """`spec` : groupes séparés par `;`, alternatives par `|`.
    Ex. "remplac;12|douze" -> la réponse doit contenir "remplac" ET ("12" OU "douze").
    Renvoie la part de groupes trouvés, insensible à la casse et aux accents."""
    groups = [g for g in (s.strip() for s in spec.split(";")) if g]
    if not groups:
        return None
    text = _normalize(answer)
    hits = sum(any(_normalize(alt.strip()) in text for alt in g.split("|") if alt.strip())
               for g in groups)
    return hits / len(groups)


# --- Jeux de données --------------------------------------------------------

def list_datasets() -> list[str]:
    if not DATASETS_DIR.is_dir():
        return []
    return sorted(p.name for p in DATASETS_DIR.iterdir()
                  if p.suffix.lower() in {".csv", ".jsonl", ".json"})


def read_dataset(path: str | Path) -> pd.DataFrame:
    path = Path(path)
    suffix = path.suffix.lower()
    if suffix == ".jsonl":
        df = pd.read_json(path, lines=True)
    elif suffix == ".json":
        df = pd.read_json(path)
    else:
        # Séparateur lu sur l'en-tête seul (`mots_cles` contient des `;`) :
        # accepte aussi les CSV « ; » exportés par Excel.
        with open(path, encoding="utf-8-sig") as f:
            header = f.readline()
        sep = ";" if header.count(";") > header.count(",") else ","
        df = pd.read_csv(path, sep=sep, encoding="utf-8-sig")
    df.columns = [str(c).strip().lower() for c in df.columns]
    if "question" not in df.columns:
        raise gr.Error(f"{path.name} : colonne « question » absente.")
    for col in DATASET_COLUMNS:
        if col not in df.columns:
            df[col] = ""
    return df[DATASET_COLUMNS].fillna("").astype(str)


def clean_dataset(df: pd.DataFrame | None) -> pd.DataFrame:
    if df is None or df.empty or "question" not in df.columns:
        return pd.DataFrame(columns=DATASET_COLUMNS)
    df = df.copy()
    for col in DATASET_COLUMNS:
        if col not in df.columns:
            df[col] = ""
    df = df[DATASET_COLUMNS].fillna("").astype(str).apply(lambda s: s.str.strip())
    return df[df["question"] != ""].reset_index(drop=True)


def load_named_dataset(name: str) -> pd.DataFrame:
    if not name:
        return pd.DataFrame(columns=DATASET_COLUMNS)
    return read_dataset(DATASETS_DIR / name)


def load_uploaded_dataset(file) -> pd.DataFrame:
    if file is None:
        return gr.skip()
    return read_dataset(file if isinstance(file, str) else file.name)


# --- Benchmark --------------------------------------------------------------

def _run_case(idx: int, rep: int, case: dict, session_id: str, use_judge: bool) -> dict:
    row = {"id": idx + 1, "rep": rep, "question": case["question"]}
    row.update(call_agent(case["question"], session_id))
    if row["statut"] == "ok":
        row["mots_cles_ok"] = keyword_score(row["reponse"], case["mots_cles"])
        if use_judge:
            row["note_juge"], row["justification_juge"] = judge(
                case["question"], case["attendu"], row["reponse"])
    return row


def _results_frame(rows: list[dict]) -> pd.DataFrame:
    df = pd.DataFrame(rows).reindex(columns=RESULT_COLUMNS)
    df["latence_s"] = df["latence_s"].astype(float).round(2)
    return df.sort_values(["id", "rep"]).reset_index(drop=True)


def _fmt(value, suffix: str = "", digits: int = 2) -> str:
    return "–" if value is None or pd.isna(value) else f"{value:.{digits}f}{suffix}"


def _summary(df: pd.DataFrame, total: int, session_id: str, wall_s: float, done: bool) -> str:
    ok = df[df["statut"] == "ok"]
    lat = ok["latence_s"]
    kw = pd.to_numeric(ok["mots_cles_ok"], errors="coerce")
    note = pd.to_numeric(ok["note_juge"], errors="coerce")
    state = "terminé" if done else f"en cours… {len(df)}/{total}"
    return (
        f"### Run `{session_id}` ({state})\n"
        f"Session Langfuse : `{session_id}`\n\n"
        "| Appels | Succès | Latence moy. | p50 | p95 | max | Mots-clés | Note juge | Débit |\n"
        "|---|---|---|---|---|---|---|---|---|\n"
        f"| {len(df)}/{total} | {_fmt(len(ok) / len(df) * 100, ' %', 0)} "
        f"| {_fmt(lat.mean(), ' s')} | {_fmt(lat.quantile(0.5), ' s')} "
        f"| {_fmt(lat.quantile(0.95), ' s')} | {_fmt(lat.max(), ' s')} "
        f"| {_fmt(kw.mean() * 100 if kw.notna().any() else None, ' %', 0)} "
        f"| {_fmt(note.mean() if note.notna().any() else None, ' / 10', 1)} "
        f"| {_fmt(len(df) / wall_s * 60 if wall_s else None, ' appels/min', 1)} |"
    )


def run_benchmark(dataset, repetitions, concurrency, use_judge):
    cases = clean_dataset(dataset)
    if cases.empty:
        raise gr.Error("Le jeu de données ne contient aucune question.")
    use_judge = bool(use_judge and MISTRAL_API_KEY)
    run_id = f"{datetime.now():%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:4]}"
    session_id = f"bench-{run_id}"
    jobs = [(i, rep, case) for i, case in enumerate(cases.to_dict("records"))
            for rep in range(1, int(repetitions) + 1)]

    rows: list[dict] = []
    t0 = time.perf_counter()
    yield f"### Run `{session_id}` : démarrage de {len(jobs)} appels…", None, None
    with cf.ThreadPoolExecutor(max_workers=int(concurrency)) as pool:
        futures = [pool.submit(_run_case, i, rep, case, session_id, use_judge)
                   for i, rep, case in jobs]
        for fut in cf.as_completed(futures):
            rows.append(fut.result())
            results = _results_frame(rows)
            yield _summary(results, len(jobs), session_id, time.perf_counter() - t0, False), results, None

    wall = time.perf_counter() - t0
    out = OUTPUT_DIR / f"{session_id}.csv"
    results.to_csv(out, index=False, encoding="utf-8-sig")
    yield _summary(results, len(jobs), session_id, wall, True), results, str(out)


def ask(question: str):
    question = (question or "").strip()
    if not question:
        raise gr.Error("Pose une question.")
    res = call_agent(question, session_id=f"bench-manuel-{uuid.uuid4().hex[:8]}")
    meta = f"**Latence** : {res['latence_s']:.2f} s"
    if res["statut"] != "ok":
        return f"**Erreur** : {res['erreur']}", meta
    if res["trace_url"]:
        meta += f" · [Ouvrir la trace Langfuse]({res['trace_url']})"
    return res["reponse"], meta


# --- Interface --------------------------------------------------------------

def build_ui() -> gr.Blocks:
    datasets = list_datasets()
    default = datasets[0] if datasets else None

    with gr.Blocks(title="Footstral · Bench agent") as demo:
        gr.Markdown(f"# Footstral · Bench de l'agent\nAgent testé : `{AGENT_URL}`")

        with gr.Tab("Question unique"):
            question = gr.Textbox(label="Question", lines=3,
                                  placeholder="Minute 55, la joueuse 12 a une réserve de 62 %…")
            ask_btn = gr.Button("Envoyer", variant="primary")
            meta = gr.Markdown()
            answer = gr.Markdown(label="Réponse")
            ask_btn.click(ask, question, [answer, meta])
            question.submit(ask, question, [answer, meta])

        with gr.Tab("Benchmark"):
            gr.Markdown(
                "Colonnes : `question` (obligatoire), `attendu` (réponse de référence, "
                "pour le juge), `mots_cles` (groupes séparés par `;`, alternatives par `|`). "
                "Le tableau est éditable."
            )
            with gr.Row():
                choice = gr.Dropdown(datasets, value=default, label="Jeu de données",
                                     info=f"Fichiers de {DATASETS_DIR}")
                upload = gr.File(label="… ou importer un CSV / JSONL",
                                 file_types=[".csv", ".jsonl", ".json"])
            dataset = gr.Dataframe(
                value=load_named_dataset(default) if default else None,
                headers=DATASET_COLUMNS, interactive=True, wrap=True, label="Questions",
            )
            with gr.Row():
                repetitions = gr.Slider(1, 10, value=1, step=1, label="Répétitions par question")
                concurrency = gr.Slider(1, 16, value=2, step=1, label="Appels en parallèle")
                use_judge = gr.Checkbox(
                    value=bool(MISTRAL_API_KEY), interactive=bool(MISTRAL_API_KEY),
                    label=f"Juge LLM ({JUDGE_MODEL})",
                    info=None if MISTRAL_API_KEY else "MISTRAL_API_KEY absente : juge désactivé",
                )
            run_btn = gr.Button("Lancer le benchmark", variant="primary")
            summary = gr.Markdown()
            results = gr.Dataframe(label="Résultats", wrap=True, interactive=False)
            export = gr.File(label="Export CSV")

            choice.change(load_named_dataset, choice, dataset)
            upload.upload(load_uploaded_dataset, upload, dataset)
            run_btn.click(run_benchmark, [dataset, repetitions, concurrency, use_judge],
                          [summary, results, export])

    return demo


if __name__ == "__main__":
    user, password = os.getenv("BENCH_USER") or "bench", os.getenv("BENCH_PASSWORD")
    build_ui().queue().launch(
        server_name="0.0.0.0",
        server_port=int(os.getenv("BENCH_INTERNAL_PORT", "7860")),
        auth=(user, password) if password else None,
    )
