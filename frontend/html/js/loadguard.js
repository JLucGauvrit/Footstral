// Agent Load Guard (backend de nizar, voir CONTRACT.md) sur l'écran Avant-match :
// Mistral Large orchestre, Timestral prévoit, des règles plafonnent les minutes, le staff décide.
import * as M from "./mock.js";
import { avatar } from "./avatar.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v, d = 2) => (v == null || Number.isNaN(Number(v)) ? "n/d" : Number(v).toFixed(d).replace(".", ","));
const STORE = "footstral.loadguard";

export const DEFAULT_QUESTION = "Composition pour le prochain match ?";
export const ROLE = { start: "Titulaires", sub: "Entrent en cours de match (30 min max)", rest: "Au repos" };
const RISK = { green: "vert", orange: "orange", red: "rouge" };
const RISK_LEVEL = { green: "ok", orange: "watch", red: "out" };
const LINE_OF = { GK: "G", DEF: "D", MID: "M", ATT: "A" };
const VERDICT = { ok: "Rien de bloquant", caution: "Prudence" };
const POS_FR = { GK: "Gardien", DEF: "Défenseur", MID: "Milieu", ATT: "Attaquant" };

/** status : idle | running | done | error. run : réponse de POST /api/loadguard/run. */
export const lg = { status: "idle", startedAt: 0, run: null, state: null, error: "", decisionError: "", backtest: null, deciding: false, restOpen: false };

export function restore() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE) || "null");
    if (saved && saved.run && saved.run.plan_id && Array.isArray(saved.run.plan?.lineup)) {
      Object.assign(lg, { status: "done", run: saved.run, state: saved.state || "pending" });
    }
  } catch { /* stockage indisponible : on repart de zéro */ }
}

export function save() {
  try {
    if (lg.run) sessionStorage.setItem(STORE, JSON.stringify({ run: lg.run, state: lg.state }));
    else sessionStorage.removeItem(STORE);
  } catch { /* navigation privée */ }
}

// ---------------------------------------------------------------- joueurs de l'agent ↔ effectif affiché
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
const last = (s) => norm(s).split(" ").pop();

/** Joueur de l'effectif affiché qui porte ce nom, ou null (l'agent voit tout le groupe de Fulham). */
export function squadPlayer(name) {
  const full = norm(name);
  const exact = M.PLAYERS.find((p) => norm(p.name) === full);
  if (exact) return exact;
  const byLast = M.PLAYERS.filter((p) => last(p.name) === last(name));
  return byLast.length === 1 ? byLast[0] : null;
}

const initials = (name) => norm(name).split(" ").filter(Boolean).map((w) => w[0].toUpperCase()).slice(0, 2).join("") || "?";

// Rangs du 4-3-3 affiché (ordre de FORMATION) par ligne de l'agent.
const SLOTS_BY_LINE = { G: [], D: [], M: [], A: [] };
M.FORMATION.forEach((f, i) => SLOTS_BY_LINE[{ GB: "G", DD: "D", DC: "D", DG: "D", MDC: "M", MC: "M", AD: "A", BU: "A", AG: "A" }[f.pos]].push(i));

/**
 * Titulaires de l'agent placés sur le terrain. Un joueur connu de l'effectif reprend son poste habituel
 * quand il est libre ; les autres remplissent les postes restants de leur ligne.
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
      // Un titulaire du moment garde son poste exact ; sinon le premier poste libre de son profil.
      const now = p ? xi.indexOf(p.n) : -1;
      const own = !p ? undefined : free.includes(now) ? now : free.find((i) => M.FORMATION[i].pos === p.pos && !group.some((o) => o !== l && squadPlayer(o.name) && xi.indexOf(squadPlayer(o.name).n) === i));
      if (own !== undefined) { slots[own] = l; free.splice(free.indexOf(own), 1); } else rest.push(l);
    }
    rest.forEach((l) => (free.length ? (slots[free.shift()] = l) : left.push(l)));
  }
  // Composition hors 4-3-3 (ne devrait pas arriver : le garde-fou l'impose) : on comble les trous.
  slots.forEach((s, i) => { if (!s && left.length) slots[i] = left.shift(); });
  return slots.map((l, i) => (l ? { l, i, p: squadPlayer(l.name) } : null)).filter(Boolean);
}

/** Les 11 titulaires de l'agent en n° de l'effectif affiché, dans l'ordre des postes ; null si l'un manque. */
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
    const fc = l.forecast ? `, prévision ${num(l.forecast.point)} buts et passes par 90 min, fourchette ${num(l.forecast.q10)} à ${num(l.forecast.q90)}` : "";
    return {
      n: p ? p.n : null, num: p ? p.n : initials(l.name), x: slot.slot[0], y: slot.slot[1],
      forme: Math.round((l.minutes / 90) * 100), level: RISK_LEVEL[l.risk] || "ok", changed: false,
      label: `${slot.pos} · ${l.minutes}'`,
      aria: esc(`${l.name}, ${M.POS_LABEL[slot.pos]}, ${l.minutes} minutes prévues, risque ${RISK[l.risk] || l.risk}${fc}`),
    };
  });
}

// ---------------------------------------------------------------- rendu
/** Prévision Timestral : toujours le point avec sa fourchette q10 – q90, jamais seul. */
function forecastHTML(fc) {
  if (!fc) return `<span class="lg-fc none">règles seules</span>`;
  const max = 2.5, at = (v) => Math.min(100, Math.max(0, (v / max) * 100));
  const lo = at(fc.q10), hi = at(fc.q90);
  return `<span class="lg-fc" title="Valeur attendue (buts + passes par 90 min) et fourchette q10 – q90 de Timestral">
      <span class="lg-band" aria-hidden="true"><i style="left:${lo}%;width:${Math.max(1.5, hi - lo)}%"></i><b style="left:${at(fc.point)}%"></b></span>
      <span class="lg-fc-num">${num(fc.point)} <small>(${num(fc.q10)} – ${num(fc.q90)})</small></span>
    </span>`;
}

function rowHTML(l) {
  const p = squadPlayer(l.name);
  const face = p ? avatar(p.n, l.role === "rest" ? "out" : "home", 30)
    : `<span class="avatar lg-initials" aria-hidden="true">${esc(initials(l.name))}</span>`;
  const why = l.risk_reasons && l.risk_reasons.length ? `<small class="lg-why">${esc(l.risk_reasons.join(" ; "))}</small>` : "";
  const name = p ? `<a href="#/joueuse/${p.n}" data-focus="lg-p-${p.n}"><b>${esc(l.name)}</b></a>` : `<b>${esc(l.name)}</b>`;
  return `<li class="lg-row ${esc(l.role)}">
      ${face}
      <span class="who">${name}<small>${esc(POS_FR[l.position] || l.position)}</small>${why}</span>
      <span class="chip lg-risk ${esc(l.risk)}" title="Plafond ${l.minute_cap} min">${esc(RISK[l.risk] || l.risk)}</span>
      <span class="lg-min" title="Minutes prévues / plafond">${l.minutes}<small>/${l.minute_cap}</small></span>
      ${forecastHTML(l.forecast)}
    </li>`;
}

function backtestHTML() {
  const model = lg.run?.plan?.timestral_model;
  const rows = (lg.backtest || []).filter((b) => !model || b.model === model);
  const med = rows.find((b) => b.point_forecast === "median");
  if (!med) return "";
  const mean = rows.find((b) => b.point_forecast === "mean_of_quantiles");
  return `<p class="lg-proof-line"><b>Backtest saison 2025/26</b> (jamais vue par le modèle, ${med.n_cases} cas, ${med.n_players} joueurs) :
      erreur ${num(med.ratio_vs_last)} × celle de « même valeur qu'au dernier match » ·
      ${Math.round((med.coverage_q10_q90 || 0) * 100)} % des résultats réels dans la fourchette q10 – q90${mean ? ` · classement des joueurs (Spearman) ${num(mean.spearman)}` : ""}.</p>`;
}

export function elapsedText(now = performance.now()) {
  const s = Math.max(0, Math.floor((now - lg.startedAt) / 1000));
  return `Temps écoulé : ${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

export function statusHTML() {
  if (lg.status === "running") {
    return `<p class="lg-running"><span class="lg-spin" aria-hidden="true"></span>
        L'agent travaille. Comptez 1 à 2 minutes.</p>
      <p class="panel-foot">Mistral Large lit la question, l'agent données interroge ClickHouse, des règles fixent les plafonds de minutes, Timestral prévoit les 3 prochains matchs, puis un critique relit le plan.</p>`;
  }
  if (lg.status === "error") return `<p class="lg-error" role="alert">L'agent n'a pas pu proposer de plan : ${esc(lg.error)}.</p>`;
  if (lg.status === "idle") {
    return `<p class="board-note">L'agent propose qui commence, qui entre en cours de match et qui se repose, avec une prévision Timestral et un plafond de minutes par joueur. Rien n'est appliqué sans votre validation.</p>`;
  }
  return "";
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
  const decided = lg.state && lg.state !== "pending";
  const decision = decided
    ? `<p class="board-note lg-decided ${esc(lg.state)}">${lg.state === "approved"
      ? "Plan approuvé. L'exécution (simulée) est enregistrée dans le journal des actions."
      : "Plan rejeté. Rien n'est exécuté ; la décision est enregistrée."}</p>`
    : `<p class="board-note">En attente de votre décision. Rien n'est appliqué sans approbation.</p>`;
  return `
    <div class="lg-message">${esc(p.message)}</div>
    ${p.used_fallback ? `<p class="lg-warn">Le premier plan de l'IA enfreignait une règle (${esc((p.guardrail_violations || []).join(" ; "))}) : plan de secours calculé par les règles.</p>` : ""}
    ${groups}
    <div class="lg-critic ${esc(critic.verdict || "")}">
      <h3>Relecture du critique${critic.verdict ? ` · ${esc(VERDICT[critic.verdict] || critic.verdict)}` : ""}</h3>
      ${critic.summary ? `<p>${esc(critic.summary)}</p>` : ""}
      ${flags.length ? `<ul>${flags.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}
    </div>
    <div class="lg-proof">
      <p class="lg-proof-line">Prévisions ${esc(p.timestral_model || "Timestral")} stockées dans ClickHouse ·
        ${p.used_fallback ? "premier plan de l'IA hors règles, <b>plan de secours appliqué</b>" : `plafonds de minutes respectés <b>${s.caps_respected === 1 ? "oui" : "non"}</b>`} ·
        <b>${s.grounded_numbers == null ? "n/d" : Math.round(s.grounded_numbers * 100) + " %"}</b> des chiffres fondés sur les données (juge LLM) ·
        ${(r.llm_calls || []).length} appels Mistral, <b>${num(r.cost_usd, 3)} $</b>, ${Math.round(r.seconds || 0)} s</p>
      ${backtestHTML()}
      ${r.storage_errors && r.storage_errors.length ? `<p class="lg-warn">Stockage ClickHouse incomplet : ${esc(r.storage_errors.join(" | "))}</p>` : ""}
      ${r.trace_url ? `<p><a class="lg-trace" href="${esc(r.trace_url)}" target="_blank" rel="noopener">Ouvrir la trace Langfuse</a></p>` : ""}
    </div>
    ${decision}
    ${lg.decisionError ? `<p class="lg-error" role="alert">${esc(lg.decisionError)}</p>` : ""}`;
}
