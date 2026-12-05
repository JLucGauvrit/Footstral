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
