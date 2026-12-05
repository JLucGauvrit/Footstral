// Accès au backend. Tant que les routes de frontend/API.md n'existent pas,
// l'interface tourne sur les données de démo (js/mock.js).
// Ajouter ?api à l'URL pour envoyer les décisions du coach au backend.

const params = new URLSearchParams(location.search);
export const LIVE_API = params.has("api");
const API_BASE = location.hostname === "localhost" && location.port === "8080" ? "http://127.0.0.1:8000" : "";

export let timestralCheckpoint = "28M";

export function setTimestralCheckpoint(checkpoint) {
  timestralCheckpoint = checkpoint;
}

async function postReplay(path, body, signal) {
  const options = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  };
  const response = await fetch(path, options);
  // Le serveur statique Python renvoie 501 quand il ne peut pas relayer le POST.
  if (API_BASE && response.status === 501) return fetch(API_BASE + path, options);
  return response;
}

export async function forecastSoccerMon(sensorAsOf, signal) {
  const response = await postReplay("/api/replay/forecast", { sensor_as_of: sensorAsOf, checkpoint: timestralCheckpoint }, signal);
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === "string" ? result.detail : `API ${response.status}`);
  return result;
}

/** Décision du coach sur une recommandation : devient un score Langfuse côté backend. */
export async function sendFeedback(reco, decision) {
  if (!LIVE_API) return { ok: true, demo: true };
  try {
    const r = await fetch(`/api/recommendations/${encodeURIComponent(reco.id)}/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, player: reco.out.n, replacement: reco.in.n, minute: reco.minute }),
    });
    return { ok: r.ok };
  } catch {
    return { ok: false };
  }
}

/** Décision du staff sur la composition proposée avant le match (score Langfuse côté backend). */
export async function sendLineupFeedback(proposal, decision) {
  if (!LIVE_API) return { ok: true, demo: true };
  try {
    const r = await fetch("/api/lineup/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, proposed: proposal.proposed, current: proposal.current }),
    });
    return { ok: r.ok };
  } catch {
    return { ok: false };
  }
}

/**
 * Prévision Timestral de la distance (m par tranche de 30 s) pour un poste du match Metrica,
 * à partir du suivi observé jusqu'à `asOfS` secondes de jeu. Lève une erreur avec le message du backend.
 */
export async function fetchDistanceForecast(slot, asOfS, checkpoint = timestralCheckpoint) {
  const r = await postReplay("/api/replay/metrica/forecast", { slot, as_of_s: asOfS, checkpoint });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof body.detail === "string" ? body.detail : `Erreur ${r.status}`);
  return body;
}

/** État des services, pour les voyants du bandeau. */
export async function checkServices() {
  const checks = [
    { key: "backend", label: "API", url: "/api/health" },
    { key: "clickhouse", label: "ClickHouse", url: "/api/clickhouse/ping" },
    { key: "langfuse", label: "Langfuse", url: "/api/langfuse/ping" },
  ];
  return Promise.all(checks.map(async (c) => {
    try {
      const r = await fetch(c.url, { cache: "no-store" });
      return { ...c, ok: r.ok };
    } catch {
      return { ...c, ok: false };
    }
  }));
}

// ---------------------------------------------------------------- Load Guard (CONTRACT.md)
// Un run d'agents dure 1 à 2 minutes : pas de délai court ici.

async function call(url, options = {}, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...options, signal: ctrl.signal, cache: "no-store" });
    const raw = await r.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch { /* réponse non JSON (page d'erreur du proxy) */ }
    if (r.ok && data) return { ok: true, status: r.status, data };
    const detail = data && typeof data.detail === "string" ? data.detail : "";
    const fallback = r.status === 404 && !data ? "API introuvable : le backend n'est pas démarré" : `réponse ${r.status} du serveur`;
    return { ok: false, status: r.status, error: detail || fallback };
  } catch (err) {
    const timeout = err && err.name === "AbortError";
    return { ok: false, status: 0, error: timeout ? "l'agent n'a pas répondu à temps" : "serveur injoignable" };
  } finally {
    clearTimeout(timer);
  }
}

const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Lance les agents Load Guard ; le plan revient en attente de décision humaine. */
export const runLoadGuard = (question, { force = false } = {}) =>
  call("/api/loadguard/run", json({ question, force }), 5 * 60 * 1000);

/** Dernier plan en cache côté serveur, pour charger instantanément en présentation. */
export const getLatestLoadGuard = () => call("/api/loadguard/latest");

/** État à jour d'un plan (pending, approved, rejected). */
export const getPlan = (id) => call(`/api/plans/${encodeURIComponent(id)}`);

/** Décision du staff, définitive : une 2e décision renvoie 409. */
export const decidePlan = (id, action, comment = "") =>
  call(`/api/plans/${encodeURIComponent(id)}/${action}`, json({ decided_by: "staff", comment }));

/** Dernier backtest Timestral sur la saison 2025/26. */
export const getBacktest = () => call("/api/backtest");
