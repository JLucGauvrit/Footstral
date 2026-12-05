// Load Guard agent (nizar's backend, see CONTRACT.md) on the Pre-match screen:
// Mistral Large orchestrates, Timestral forecasts, rules cap the minutes, the staff decides.
import * as M from "./mock.js";
import { avatar } from "./avatar.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v, d = 2) => (v == null || Number.isNaN(Number(v)) ? "n/a" : Number(v).toFixed(d));
const STORE = "footstral.loadguard";
const CACHE_STORE = "footstral.loadguard.cache";

export const DEFAULT_QUESTION = "Lineup for the next match?";
export const ROLE = { start: "Starters", sub: "Come on during the match (30 min max)", rest: "Resting" };
const RISK = { green: "green", orange: "orange", red: "red" };
const RISK_LEVEL = { green: "ok", orange: "watch", red: "out" };
const LINE_OF = { GK: "G", DEF: "D", MID: "M", ATT: "A" };
const VERDICT = { ok: "Nothing blocking", caution: "Caution" };
const POS_NAME = { GK: "Goalkeeper", DEF: "Defender", MID: "Midfielder", ATT: "Forward" };

/** status: idle | running | done | error. run: response of POST /api/loadguard/run. */
export const lg = { status: "idle", startedAt: 0, run: null, state: null, error: "", decisionError: "", backtest: null, deciding: false, restOpen: false, msgOpen: false };

export function restore() {
  try {
    const raw = localStorage.getItem(STORE) || sessionStorage.getItem(STORE);
    const saved = JSON.parse(raw || "null");
    if (saved && saved.run && saved.run.plan_id && Array.isArray(saved.run.plan?.lineup)) {
      Object.assign(lg, { status: "done", run: saved.run, state: saved.state || "pending" });
    }
  } catch { /* storage unavailable: start from scratch */ }
}

const cacheKey = (q) => norm(q || DEFAULT_QUESTION);

export function cachedFor(question) {
  try {
    const map = JSON.parse(localStorage.getItem(CACHE_STORE) || "{}");
    const hit = map && map[cacheKey(question)];
    return hit && hit.run && hit.run.plan_id && Array.isArray(hit.run.plan?.lineup) ? hit : null;
  } catch {
    return null;
  }
}

export function save() {
  try {
    if (lg.run) {
      const payload = { run: lg.run, state: lg.state };
      localStorage.setItem(STORE, JSON.stringify(payload));
      const map = JSON.parse(localStorage.getItem(CACHE_STORE) || "{}");
      map[cacheKey(lg.run.plan?.question)] = payload;
      localStorage.setItem(CACHE_STORE, JSON.stringify(map));
    } else {
      localStorage.removeItem(STORE);
    }
  } catch { /* private browsing */ }
}

// ---------------------------------------------------------------- agent players ↔ displayed squad
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
const last = (s) => norm(s).split(" ").pop();

/** Player of the displayed squad with this name, or null (the agent sees the whole Fulham group). */
export function squadPlayer(name) {
  const full = norm(name);
  const exact = M.PLAYERS.find((p) => norm(p.name) === full);
  if (exact) return exact;
  const byLast = M.PLAYERS.filter((p) => last(p.name) === last(name));
  return byLast.length === 1 ? byLast[0] : null;
}

const initials = (name) => norm(name).split(" ").filter(Boolean).map((w) => w[0].toUpperCase()).slice(0, 2).join("") || "?";

// Positions of the displayed 4-3-3 (FORMATION order) per agent line.
const SLOTS_BY_LINE = { G: [], D: [], M: [], A: [] };
M.FORMATION.forEach((f, i) => SLOTS_BY_LINE[{ GB: "G", DD: "D", DC: "D", DG: "D", MDC: "M", MC: "M", AD: "A", BU: "A", AG: "A" }[f.pos]].push(i));

/**
 * Agent starters placed on the pitch. A player known to the squad keeps their usual position
 * when it is free; the others fill the remaining positions of their line.
 */
export function agentPitch(lineup) {
  const starters = lineup.filter((l) => l.role === "start");
  const slots = new Array(M.FORMATION.length).fill(null);
  const left = [];
  for (const line of ["G", "D", "M", "A"]) {
    const free = [...SLOTS_BY_LINE[line]];
    const xi = M.startingXI();
    const group = starters.filter((l) => LINE_OF[l.position] === line);
    const rest = [];
    for (const l of group) {
      const p = squadPlayer(l.name);
      // A current starter keeps their exact position; otherwise the first free position matching their profile.
      const now = p ? xi.indexOf(p.n) : -1;
      const own = !p ? undefined : free.includes(now) ? now : free.find((i) => M.FORMATION[i].pos === p.pos && !group.some((o) => o !== l && squadPlayer(o.name) && xi.indexOf(squadPlayer(o.name).n) === i));
      if (own !== undefined) { slots[own] = l; free.splice(free.indexOf(own), 1); } else rest.push(l);
    }
    rest.forEach((l) => (free.length ? (slots[free.shift()] = l) : left.push(l)));
  }
  // Lineup outside the 4-3-3 (should not happen: the guardrail enforces it): fill the gaps.
  slots.forEach((s, i) => { if (!s && left.length) slots[i] = left.shift(); });
  return slots.map((l, i) => (l ? { l, i, p: squadPlayer(l.name) } : null)).filter(Boolean);
}

/** The agent's 11 starters as displayed-squad numbers, in position order; null if one is missing. */
export function agentXI(lineup) {
  const placed = agentPitch(lineup);
  if (placed.length !== M.FORMATION.length || placed.some((s) => !s.p)) return null;
  const xi = new Array(M.FORMATION.length);
  placed.forEach((s) => { xi[s.i] = s.p.n; });
  return new Set(xi).size === xi.length ? xi : null;
}

export function pitchPlayers(lineup) {
  return agentPitch(lineup).map(({ l, i, p }) => {
    const slot = M.FORMATION[i];
    const fc = l.forecast ? `, forecast ${num(l.forecast.point)} goals and assists per 90 min, range ${num(l.forecast.q10)} to ${num(l.forecast.q90)}` : "";
    return {
      n: p ? p.n : null, num: p ? p.n : initials(l.name), x: slot.slot[0], y: slot.slot[1],
      forme: Math.round((l.minutes / 90) * 100), level: RISK_LEVEL[l.risk] || "ok", changed: false,
      label: `${M.posShort(slot.pos)} · ${l.minutes}'`,
      aria: esc(`${l.name}, ${M.POS_LABEL[slot.pos]}, ${l.minutes} planned minutes, ${RISK[l.risk] || l.risk} risk${fc}`),
    };
  });
}

// ---------------------------------------------------------------- rendering
// Risk reasons produced by backend/app/risk.py, rewritten in plain words for the staff.
const REASONS = [
  [/^injured (\d+) days ago \(< (\d+)\)$/, (m) => `injured ${m[1]} days ago (less than ${m[2]})`],
  [/^load ([\d.]+) min in last 28 days \(> (\d+)\)$/, (m) => `${Number(m[1]).toLocaleString("en-GB")} min played over 28 days (more than ${Number(m[2]).toLocaleString("en-GB")})`],
  [/^(\d+) matches in last 10 days \(>= (\d+)\)$/, (m) => `${m[1]} matches in 10 days (${m[2]} or more)`],
];
const reasonText = (r) => {
  for (const [re, txt] of REASONS) { const m = re.exec(r); if (m) return txt(m); }
  return r;
};

/** Timestral forecast: always the point with its q10 – q90 range, never on its own. */
function forecastHTML(fc) {
  if (!fc) return "";
  const max = 2.5, at = (v) => Math.min(100, Math.max(0, (v / max) * 100));
  const lo = at(fc.q10), hi = at(fc.q90);
  return `<span class="lg-fc" title="Expected value (goals + assists per 90 min) and q10 – q90 range">
      <span class="lg-band" aria-hidden="true"><i style="left:${lo}%;width:${Math.max(1.5, hi - lo)}%"></i><b style="left:${at(fc.point)}%"></b></span>
      <span class="lg-fc-num">${num(fc.point)} <small>(${num(fc.q10)} – ${num(fc.q90)})</small></span>
    </span>`;
}

function rowHTML(l) {
  const p = squadPlayer(l.name);
  const face = p ? avatar(p.n, l.role === "rest" ? "out" : "home", 30)
    : `<span class="avatar lg-initials" aria-hidden="true">${esc(initials(l.name))}</span>`;
  const why = l.risk_reasons && l.risk_reasons.length ? `<small class="lg-why">${esc(l.risk_reasons.map(reasonText).join("; "))}</small>` : "";
  const name = p ? `<a href="#/player/${p.n}" data-focus="lg-p-${p.n}"><b>${esc(l.name)}</b></a>` : `<b>${esc(l.name)}</b>`;
  const riskChip = l.risk && l.risk !== "green"
    ? `<span class="chip lg-risk ${esc(l.risk)}" title="Cap ${l.minute_cap} min">${esc(RISK[l.risk] || l.risk)}</span>`
    : "";
  return `<li class="lg-row ${esc(l.role)}">
      ${face}
      <span class="who">${name}<small>${esc(POS_NAME[l.position] || l.position)}</small>${why}</span>
      <span class="lg-meta">
        ${riskChip}
        <span class="lg-min" title="Planned minutes / cap">${l.minutes}<small>/${l.minute_cap}'</small></span>
      </span>
      ${forecastHTML(l.forecast)}
    </li>`;
}

function backtestHTML() {
  const model = lg.run?.plan?.timestral_model;
  const rows = (lg.backtest || []).filter((b) => !model || b.model === model);
  const med = rows.find((b) => b.point_forecast === "median");
  if (!med) return "";
  const mean = rows.find((b) => b.point_forecast === "mean_of_quantiles");
  return `<p class="lg-proof-line"><b>2025/26 season backtest</b> (never seen by the model, ${med.n_cases} cases, ${med.n_players} players):
      error ${num(med.ratio_vs_last)} × that of "same value as last match" ·
      ${Math.round((med.coverage_q10_q90 || 0) * 100)}% of actual results within the q10 – q90 range${mean ? ` · player ranking (Spearman) ${num(mean.spearman)}` : ""}.</p>`;
}

export function elapsedText(now = performance.now()) {
  const s = Math.max(0, Math.floor((now - lg.startedAt) / 1000));
  return `Elapsed time: ${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

export function statusHTML() {
  if (lg.status === "running") {
    return `<p class="lg-running"><span class="lg-spin" aria-hidden="true"></span>
        Analysis in progress (1 to 2 minutes)…</p>
      <p class="panel-foot">Computing minute caps per player and projecting over the next 3 matches.</p>`;
  }
  if (lg.status === "error") return `<p class="lg-error" role="alert">Analysis unavailable: ${esc(lg.error)}.</p>`;
  if (lg.status === "idle") {
    return `<p class="board-note">Proposes the starting XI, the planned substitutes and the players to manage with a minute cap. Nothing is applied without your approval.</p>`;
  }
  return "";
}

function formatMessageHTML(msg) {
  if (!msg) return "";
  // Strips the inline figures the agent repeats (French or English wording).
  const cleaned = String(msg)
    .replace(/\s*\((valeur attendue|expected value)[^)]*\)/gi, "")
    .replace(/,\s*(valeur attendue|expected value)[^)]*(?=\))/gi, "")
    .replace(/\s*\(q10[^)]*\)/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,])/g, "$1")
    .trim();
  const parts = cleaned.split(/(?<=\.)\s+(?=[A-ZÀ-ÖØ-Ý])/).filter(Boolean);
  if (parts.length <= 1) return `<p class="lg-msg-p">${esc(cleaned)}</p>`;
  return `<ul class="lg-msg-list">${parts.map((pt) => `<li>${esc(pt)}</li>`).join("")}</ul>`;
}

function summaryHTML(p, s) {
  const start = p.lineup.filter((l) => l.role === "start");
  const sub = p.lineup.filter((l) => l.role === "sub");
  const rest = p.lineup.filter((l) => l.role === "rest");
  const mins = start.map((l) => l.minutes);
  const startSub = mins.length
    ? (Math.min(...mins) === Math.max(...mins) ? `${mins[0]} min` : `${Math.min(...mins)}–${Math.max(...mins)} min`)
    : "—";
  const subCaps = sub.map((l) => l.minute_cap).filter(Boolean);
  const subTxt = subCaps.length ? `${Math.max(...subCaps)} min max` : "substitutes";
  const shortLast = (name) => name.trim().split(/\s+/).slice(-1)[0];
  const subWatch = sub.filter((l) => l.risk !== "green" || (l.risk_reasons && l.risk_reasons.length));
  const restNote = rest.length ? rest.map((l) => shortLast(l.name)).join(", ") : "none";
  const capsOk = !p.used_fallback && s.caps_respected === 1;
  return `
    <div class="lg-summary-box">
      <div class="lg-kpis">
        <div class="lg-kpi"><b>${start.length}</b><span>Starters</span><small>${startSub}</small></div>
        <div class="lg-kpi"><b>${sub.length}</b><span>Substitutes</span><small>${subTxt}</small></div>
        <div class="lg-kpi"><b>${rest.length}</b><span>Resting</span><small>${rest.length ? "managed" : "full squad"}</small></div>
      </div>
      <div class="lg-notes">
        ${subWatch.length ? `<p><span>Limited minutes:</span> ${esc(subWatch.map((l) => shortLast(l.name)).join(", "))}</p>` : ""}
        ${rest.length ? `<p><span>Rested:</span> ${esc(restNote)}</p>` : ""}
        <p class="lg-cap-badge ${capsOk ? "ok" : "warn"}">${capsOk ? "Medical caps respected" : "Plan adjusted to caps"}</p>
      </div>
    </div>`;
}

export function resultHTML() {
  if (!lg.run) return "";
  const r = lg.run, p = r.plan, s = r.scores || {};
  const groups = ["start", "sub", "rest"].map((role) => {
    const ls = p.lineup.filter((l) => l.role === role);
    if (!ls.length) return "";
    const list = `<ol class="lg-list">${ls.map(rowHTML).join("")}</ol>`;
    return role === "rest"
      ? `<details class="lg-group lg-rest"${lg.restOpen ? " open" : ""}><summary data-focus="lg-rest">${ROLE.rest} · ${ls.length}</summary>${list}</details>`
      : `<div class="lg-group"><h3>${ROLE[role]} · ${ls.length}</h3>${list}</div>`;
  }).join("");
  const critic = p.critic || {};
  const flags = critic.flags || [];
  const hasCritic = Boolean(critic.summary || flags.length);
  const decided = lg.state && lg.state !== "pending";
  const decision = decided
    ? `<p class="board-note lg-decided ${esc(lg.state)}">${lg.state === "approved"
      ? "Plan approved: the starting XI is updated for the match."
      : "Plan rejected: the previous lineup is kept."}</p>`
    : `<p class="board-note">Awaiting your approval to apply this XI.</p>`;
  return `
    ${summaryHTML(p, s)}
    ${hasCritic ? `<div class="lg-critic ${esc(critic.verdict || "")}">
      <h3>Points to watch${critic.verdict ? ` · ${esc(VERDICT[critic.verdict] || critic.verdict)}` : ""}</h3>
      ${critic.summary ? `<p>${esc(critic.summary)}</p>` : ""}
      ${flags.length ? `<ul>${flags.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}
    </div>` : ""}
    ${p.used_fallback ? `<p class="lg-warn">Plan automatically adjusted to the medical caps (${esc((p.guardrail_violations || []).join("; "))}).</p>` : ""}
    ${groups}
    <details class="why-tech lg-summary"${lg.msgOpen ? " open" : ""}>
      <summary>Written summary</summary>
      <div class="why-tech-body lg-message">${formatMessageHTML(p.message)}</div>
    </details>
    <details class="why-tech lg-tech">
      <summary>Technical details &amp; traceability (${Math.round(r.seconds || 0)} s)</summary>
      <div class="why-tech-body lg-proof">
        <p class="lg-proof-line">Model ${esc(p.timestral_model || "Timestral")} ·
          ${p.used_fallback ? "fallback plan applied" : `caps respected: <b>${s.caps_respected === 1 ? "yes" : "no"}</b>`} ·
          <b>${s.grounded_numbers == null ? "n/a" : Math.round(s.grounded_numbers * 100) + "%"}</b> of figures verified ·
          ${(r.llm_calls || []).length} calls, <b>$${num(r.cost_usd, 3)}</b></p>
        ${backtestHTML()}
        ${r.storage_errors && r.storage_errors.length ? `<p class="lg-warn">Incomplete storage: ${esc(r.storage_errors.join(" | "))}</p>` : ""}
        ${r.trace_url ? `<p><a class="lg-trace" href="${esc(r.trace_url)}" target="_blank" rel="noopener">Open the Langfuse trace</a></p>` : ""}
      </div>
    </details>
    ${decision}
    ${lg.decisionError ? `<p class="lg-error" role="alert">${esc(lg.decisionError)}</p>` : ""}`;
}
