// Agent Load Guard (backend de nizar, voir CONTRACT.md) sur l'écran Avant-match :
// Mistral Large orchestre, Timestral prévoit, des règles plafonnent les minutes, le staff décide.
import * as M from "./mock.js";
import { avatar } from "./avatar.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v, d = 2) => (v == null || Number.isNaN(Number(v)) ? "n/d" : Number(v).toFixed(d).replace(".", ","));
const STORE = "footstral.loadguard";
const CACHE_STORE = "footstral.loadguard.cache";

export const DEFAULT_QUESTION = "Composition pour le prochain match ?";
export const ROLE = { start: "Titulaires", sub: "Entrent en cours de match (30 min max)", rest: "Au repos" };
const RISK = { green: "vert", orange: "orange", red: "rouge" };
const RISK_LEVEL = { green: "ok", orange: "watch", red: "out" };
const LINE_OF = { GK: "G", DEF: "D", MID: "M", ATT: "A" };
const VERDICT = { ok: "Rien de bloquant", caution: "Prudence" };
const POS_FR = { GK: "Gardien", DEF: "Défenseur", MID: "Milieu", ATT: "Attaquant" };

/** status : idle | running | done | error. run : réponse de POST /api/loadguard/run. */
export const lg = { status: "idle", startedAt: 0, run: null, state: null, error: "", decisionError: "", backtest: null, deciding: false, restOpen: false, msgOpen: false };

export function restore() {
  try {
    const raw = localStorage.getItem(STORE) || sessionStorage.getItem(STORE);
    const saved = JSON.parse(raw || "null");
    if (saved && saved.run && saved.run.plan_id && Array.isArray(saved.run.plan?.lineup)) {
      Object.assign(lg, { status: "done", run: saved.run, state: saved.state || "pending" });
    }
  } catch { /* stockage indisponible : on repart de zéro */ }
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
// Raisons de risque produites en anglais par backend/app/risk.py, traduites pour le staff.
const REASONS = [
  [/^injured (\d+) days ago \(< (\d+)\)$/, (m) => `blessé il y a ${m[1]} jours (moins de ${m[2]})`],
  [/^load ([\d.]+) min in last 28 days \(> (\d+)\)$/, (m) => `${Number(m[1]).toLocaleString("fr-FR")} min jouées sur 28 jours (plus de ${Number(m[2]).toLocaleString("fr-FR")})`],
  [/^(\d+) matches in last 10 days \(>= (\d+)\)$/, (m) => `${m[1]} matchs en 10 jours (${m[2]} ou plus)`],
];
const reasonFR = (r) => {
  for (const [re, fr] of REASONS) { const m = re.exec(r); if (m) return fr(m); }
  return r;
};

/** Prévision Timestral : toujours le point avec sa fourchette q10 – q90, jamais seul. */
function forecastHTML(fc) {
  if (!fc) return "";
  const max = 2.5, at = (v) => Math.min(100, Math.max(0, (v / max) * 100));
  const lo = at(fc.q10), hi = at(fc.q90);
  return `<span class="lg-fc" title="Valeur attendue (buts + passes par 90 min) et fourchette q10 – q90">
      <span class="lg-band" aria-hidden="true"><i style="left:${lo}%;width:${Math.max(1.5, hi - lo)}%"></i><b style="left:${at(fc.point)}%"></b></span>
      <span class="lg-fc-num">${num(fc.point)} <small>(${num(fc.q10)} – ${num(fc.q90)})</small></span>
    </span>`;
}

function rowHTML(l) {
  const p = squadPlayer(l.name);
  const face = p ? avatar(p.n, l.role === "rest" ? "out" : "home", 30)
    : `<span class="avatar lg-initials" aria-hidden="true">${esc(initials(l.name))}</span>`;
  const why = l.risk_reasons && l.risk_reasons.length ? `<small class="lg-why">${esc(l.risk_reasons.map(reasonFR).join(" ; "))}</small>` : "";
  const name = p ? `<a href="#/joueuse/${p.n}" data-focus="lg-p-${p.n}"><b>${esc(l.name)}</b></a>` : `<b>${esc(l.name)}</b>`;
  const riskChip = l.risk && l.risk !== "green"
    ? `<span class="chip lg-risk ${esc(l.risk)}" title="Plafond ${l.minute_cap} min">${esc(RISK[l.risk] || l.risk)}</span>`
    : "";
  return `<li class="lg-row ${esc(l.role)}">
      ${face}
      <span class="who">${name}<small>${esc(POS_FR[l.position] || l.position)}</small>${why}</span>
      <span class="lg-meta">
        ${riskChip}
        <span class="lg-min" title="Minutes prévues / plafond">${l.minutes}<small>/${l.minute_cap}'</small></span>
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
        Analyse en cours (1 à 2 minutes)…</p>
      <p class="panel-foot">Calcul des plafonds de minutes par joueur et projection sur les 3 prochains matchs.</p>`;
  }
  if (lg.status === "error") return `<p class="lg-error" role="alert">Analyse indisponible : ${esc(lg.error)}.</p>`;
  if (lg.status === "idle") {
    return `<p class="board-note">Propose le onze de départ, les relais prévus et les joueurs à ménager avec un plafond de minutes. Rien n'est appliqué sans votre validation.</p>`;
  }
  return "";
}

function formatMessageHTML(msg) {
  if (!msg) return "";
  const cleaned = String(msg)
    .replace(/\s*\(valeur attendue[^)]*\)/gi, "")
    .replace(/,\s*valeur attendue[^)]*(?=\))/gi, "")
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
  const subTxt = subCaps.length ? `${Math.max(...subCaps)} min max` : "relais";
  const shortLast = (name) => name.trim().split(/\s+/).slice(-1)[0];
  const subWatch = sub.filter((l) => l.risk !== "green" || (l.risk_reasons && l.risk_reasons.length));
  const restNote = rest.length ? rest.map((l) => shortLast(l.name)).join(", ") : "aucun";
  const capsOk = !p.used_fallback && s.caps_respected === 1;
  return `
    <div class="lg-summary-box">
      <div class="lg-kpis">
        <div class="lg-kpi"><b>${start.length}</b><span>Titulaires</span><small>${startSub}</small></div>
        <div class="lg-kpi"><b>${sub.length}</b><span>Entrants</span><small>${subTxt}</small></div>
        <div class="lg-kpi"><b>${rest.length}</b><span>Au repos</span><small>${rest.length ? "ménagés" : "effectif complet"}</small></div>
      </div>
      <div class="lg-notes">
        ${subWatch.length ? `<p><span>Temps limité :</span> ${esc(subWatch.map((l) => shortLast(l.name)).join(", "))}</p>` : ""}
        ${rest.length ? `<p><span>Ménagés :</span> ${esc(restNote)}</p>` : ""}
        <p class="lg-cap-badge ${capsOk ? "ok" : "warn"}">${capsOk ? "Plafonds médicaux respectés" : "Plan ajusté selon plafonds"}</p>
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
      ? "Plan approuvé : le onze de départ est mis à jour pour le match."
      : "Plan rejeté : la composition précédente est conservée."}</p>`
    : `<p class="board-note">En attente de votre validation pour appliquer ce onze.</p>`;
  return `
    ${summaryHTML(p, s)}
    ${hasCritic ? `<div class="lg-critic ${esc(critic.verdict || "")}">
      <h3>Points de vigilance${critic.verdict ? ` · ${esc(VERDICT[critic.verdict] || critic.verdict)}` : ""}</h3>
      ${critic.summary ? `<p>${esc(critic.summary)}</p>` : ""}
      ${flags.length ? `<ul>${flags.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}
    </div>` : ""}
    ${p.used_fallback ? `<p class="lg-warn">Plan ajusté automatiquement selon les plafonds médicaux (${esc((p.guardrail_violations || []).join(" ; "))}).</p>` : ""}
    ${groups}
    <details class="why-tech lg-summary"${lg.msgOpen ? " open" : ""}>
      <summary>Synthèse rédigée</summary>
      <div class="why-tech-body lg-message">${formatMessageHTML(p.message)}</div>
    </details>
    <details class="why-tech lg-tech">
      <summary>Détails techniques &amp; traçabilité (${Math.round(r.seconds || 0)} s)</summary>
      <div class="why-tech-body lg-proof">
        <p class="lg-proof-line">Modèle ${esc(p.timestral_model || "Timestral")} ·
          ${p.used_fallback ? "plan de secours appliqué" : `plafonds respectés : <b>${s.caps_respected === 1 ? "oui" : "non"}</b>`} ·
          <b>${s.grounded_numbers == null ? "n/d" : Math.round(s.grounded_numbers * 100) + " %"}</b> de chiffres vérifiés ·
          ${(r.llm_calls || []).length} appels, <b>${num(r.cost_usd, 3)} $</b></p>
        ${backtestHTML()}
        ${r.storage_errors && r.storage_errors.length ? `<p class="lg-warn">Stockage incomplet : ${esc(r.storage_errors.join(" | "))}</p>` : ""}
        ${r.trace_url ? `<p><a class="lg-trace" href="${esc(r.trace_url)}" target="_blank" rel="noopener">Ouvrir la trace Langfuse</a></p>` : ""}
      </div>
    </details>
    ${decision}
    ${lg.decisionError ? `<p class="lg-error" role="alert">${esc(lg.decisionError)}</p>` : ""}`;
}
