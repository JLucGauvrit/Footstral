// Backend access. As long as the frontend/API.md routes do not exist,
// the interface runs on demo data (js/mock.js).
// Add ?api to the URL to send the coach's decisions to the backend.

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
  // The Python static server returns 501 when it cannot forward the POST.
  if (API_BASE && response.status === 501) return fetch(API_BASE + path, options);
  return response;
}

export async function fetchSoccerMonBounds() {
  try {
    let response = await fetch("/api/replay/bounds", { cache: "no-store" });
    if (API_BASE && response.status === 404) response = await fetch(`${API_BASE}/api/replay/bounds`, { cache: "no-store" });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

export async function forecastSoccerMon(sensorAsOf, signal) {
  const response = await postReplay("/api/replay/forecast", { sensor_as_of: sensorAsOf, checkpoint: timestralCheckpoint }, signal);
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === "string" ? result.detail : `API ${response.status}`);
  return result;
}

/** Coach's decision on a recommendation: becomes a Langfuse score on the backend. */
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

/** Staff decision on the lineup proposed before the match (Langfuse score on the backend). */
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
 * Timestral forecast of the distance (m per 30 s window) for a position of the Metrica match,
 * from the tracking observed up to `asOfS` seconds of play. Throws an error with the backend message.
 */
export async function fetchDistanceForecast(slot, asOfS, checkpoint = timestralCheckpoint) {
  const r = await postReplay("/api/replay/metrica/forecast", { slot, as_of_s: asOfS, checkpoint });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof body.detail === "string" ? body.detail : `Error ${r.status}`);
  return body;
}

/** Service status, for the indicator lights in the top bar. */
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
// An agent run takes 1 to 2 minutes: no short timeout here.

async function call(url, options = {}, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...options, signal: ctrl.signal, cache: "no-store" });
    const raw = await r.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch { /* non-JSON response (proxy error page) */ }
    if (r.ok && data) return { ok: true, status: r.status, data };
    const detail = data && typeof data.detail === "string" ? data.detail : "";
    const fallback = r.status === 404 && !data ? "API not found: the backend is not running" : `server responded ${r.status}`;
    return { ok: false, status: r.status, error: detail || fallback };
  } catch (err) {
    const timeout = err && err.name === "AbortError";
    return { ok: false, status: 0, error: timeout ? "the agent did not respond in time" : "server unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Starts the Load Guard agents; the plan comes back awaiting a human decision. */
export const runLoadGuard = (question, { force = false } = {}) =>
  call("/api/loadguard/run", json({ question, force }), 5 * 60 * 1000);

/** Latest plan cached on the server, so the demo loads instantly. */
export const getLatestLoadGuard = () => call("/api/loadguard/latest");

/** Up-to-date state of a plan (pending, approved, rejected). */
export const getPlan = (id) => call(`/api/plans/${encodeURIComponent(id)}`);

/** Staff decision, final: a 2nd decision returns 409. */
export const decidePlan = (id, action, comment = "") =>
  call(`/api/plans/${encodeURIComponent(id)}/${action}`, json({ decided_by: "staff", comment }));

/** Latest Timestral backtest on the 2025/26 season. */
export const getBacktest = () => call("/api/backtest");
