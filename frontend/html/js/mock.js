// Données de démonstration, déterministes (même graine = même match).
// Les formes des objets suivent frontend/API.md : le backend pourra les
// renvoyer à l'identique pour remplacer ce module.
// Positions et buts : vrai match (js/match.js) dès qu'il est chargé, sinon simulation.
import { realMatch, homeAt, awayAt, ballAtReal } from "./match.js";

export const THRESHOLD = 60;        // réserve (%) sous laquelle on conseille de sortir la joueuse
export let MATCH_MINUTES = 95;      // remplacé par la durée du vrai match
export const HORIZON = 20;          // minutes prévues par « Timestral »
export const MAX_SUBS = 5;          // changements autorisés par match
export const TEAMS = {
  home: { name: "Équipe A", short: "EQA" },
  away: { name: "Adversaire", short: "ADV" },
};
export const GOALS = [
  { minute: 23, side: "home" },
  { minute: 51, side: "away" },
  { minute: 78, side: "home" },
];

/** Bascule sur le vrai match : sa durée et ses buts remplacent ceux de la simulation. */
export function useRealMatch(meta) {
  if (!meta) return;
  MATCH_MINUTES = Math.floor(meta.duration / 60);
  GOALS.splice(0, GOALS.length, ...meta.goals.map((g) => ({ minute: g.minute, time: g.time, side: g.side })));
}

// ---------------------------------------------------------------- aléa stable
function hash(a, b) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b + 0x632be5ab) | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
function smooth(seed, t) {
  const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
  const a = hash(seed, i), b = hash(seed, i + 1);
  return a + (b - a) * u;
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const round1 = (v) => Math.round(v * 10) / 10;

// ---------------------------------------------------------------- effectif
const STARTERS = [
  { n: 1, pos: "GB", slot: [6, 34] },
  { n: 2, pos: "DD", slot: [24, 58] },
  { n: 4, pos: "DC", slot: [19, 42] },
  { n: 5, pos: "DC", slot: [19, 26] },
  { n: 3, pos: "DG", slot: [24, 10] },
  { n: 6, pos: "MDC", slot: [36, 34] },
  { n: 8, pos: "MC", slot: [47, 47] },
  { n: 12, pos: "MC", slot: [47, 21] },
  { n: 7, pos: "AD", slot: [66, 56] },
  { n: 9, pos: "BU", slot: [72, 34] },
  { n: 11, pos: "AG", slot: [66, 12] },
];
const BENCH = [
  { n: 16, pos: "GB" }, { n: 13, pos: "DC" }, { n: 14, pos: "DD" }, { n: 10, pos: "MC" },
  { n: 15, pos: "MDC" }, { n: 17, pos: "AD" }, { n: 19, pos: "BU" },
];
const OPP_SLOTS = [[6, 34], [24, 56], [20, 41], [20, 27], [24, 12], [44, 58], [42, 40], [42, 28], [44, 10], [63, 40], [63, 28]]
  .map(([x, y]) => [105 - x, y]);
const LINE = { GB: "G", DD: "D", DC: "D", DG: "D", MDC: "M", MC: "M", AD: "A", BU: "A", AG: "A" };
export const POS_LABEL = {
  GB: "Gardienne", DD: "Latérale droite", DC: "Défenseure centrale", DG: "Latérale gauche",
  MDC: "Milieu défensive", MC: "Milieu centrale", AD: "Ailière droite", BU: "Buteuse", AG: "Ailière gauche",
};
// Quelques profils forcés pour que la démo raconte quelque chose.
const OVERRIDES = {
  12: { fatigue: 4, soreness: 3, sleepH: 6, sleepQ: 3, acwr: 1.46, stress: 4 },
  7: { acwr: 1.42, soreness: 3 },
  5: { soreness: 2, fatigue: 2, sleepH: 7.5 },
  17: { fatigue: 1, soreness: 1, sleepH: 8.5, sleepQ: 4, acwr: 0.95 },
};

function formeScore(w) {
  return Math.round(clamp(
    100 - (w.fatigue - 1) * 7 - (w.soreness - 1) * 6 - Math.max(0, 8 - w.sleepH) * 6
      - Math.max(0, w.acwr - 1.3) * 40 - (w.stress - 1) * 1.5 + (w.sleepQ - 3) * 3,
    30, 98,
  ));
}

function makePlayer(base, starter) {
  const n = base.n, r = (k) => hash(n, k);
  const w = {
    sleepH: Math.round((5.5 + 3.5 * r(1)) * 2) / 2,
    sleepQ: 2 + Math.floor(r(2) * 3.99),
    soreness: 1 + Math.floor(r(3) * 3.5),
    fatigue: 1 + Math.floor(r(4) * 3.5),
    stress: 1 + Math.floor(r(5) * 6),
    mood: 2 + Math.floor(r(6) * 3.99),
    acwr: Math.round((0.82 + 0.55 * r(7)) * 100) / 100,
    ...(OVERRIDES[n] || {}),
  };
  const forme = formeScore(w);
  return {
    n,
    pos: base.pos,
    line: LINE[base.pos],
    name: `Joueuse ${n}`,
    code: "A-" + Math.floor(r(8) * 65535).toString(16).padStart(4, "0").toUpperCase(),
    starter,
    wellness: w,
    forme,
    k: (base.pos === "GB" ? 0.1 : 0.2 + 0.1 * r(9)) + (100 - forme) * 0.003,
    hrBase: 148 + Math.round(16 * r(10)),
  };
}

export const PLAYERS = [
  ...STARTERS.map((s) => makePlayer(s, true)),
  ...BENCH.map((b) => makePlayer(b, false)),
];
export const byN = Object.fromEntries(PLAYERS.map((p) => [p.n, p]));
const SLOT = Object.fromEntries(STARTERS.map((s) => [s.n, s.slot]));
const SLOT_INDEX = new Map(STARTERS.map((s, i) => [s.slot, i]));   // la remplaçante reprend le poste
/** Indice du poste (0–10) dans le tracking Metrica, celui qu'attend /api/replay/metrica/forecast. */
export const metricaSlot = (entry) => SLOT_INDEX.get(entry.slot);

// ---------------------------------------------------------------- séries en match
/** Réserve (% de l'intensité habituelle) après `played` minutes de jeu. */
export function reserveAt(p, played) {
  if (played < 0) return null;
  const start = 97 - (100 - p.forme) * 0.15;
  const effort = 4 * smooth(p.n * 7 + 1, played / 5);
  const late = played > 70 ? (played - 70) * 0.22 : 0;
  const noise = (hash(p.n * 13 + 5, Math.floor(played)) - 0.5) * 3;
  return clamp(start - p.k * played - effort - late + noise, 8, 100);
}

/** Fréquence cardiaque (bpm) après `played` minutes. */
export function hrAt(p, played) {
  if (played < 0) return null;
  return p.hrBase + 7 * smooth(p.n * 3 + 2, played / 3) + (100 - reserveAt(p, played)) * 0.32
    + (hash(p.n * 29, Math.floor(played)) - 0.5) * 3;
}

/** Prévision simulée : tendance des 10 dernières valeurs, fourchette qui s'élargit. */
export function forecastFrom(values, horizon, { spread = 0.4, base = 1, maxSlope = 0.1, window = 14 } = {}) {
  const pts = values.slice(-window);
  const last = pts[pts.length - 1];
  let slope = 0;
  if (pts.length >= 3) {
    const n = pts.length, mx = (n - 1) / 2, my = pts.reduce((a, b) => a + b, 0) / n;
    let num = 0, den = 0;
    pts.forEach((y, i) => { num += (i - mx) * (y - my); den += (i - mx) ** 2; });
    slope = num / den;
  }
  slope = Math.min(slope, maxSlope);
  const out = [];
  for (let h = 0; h <= horizon; h++) {
    const q50 = last + slope * h;
    const s = h === 0 ? 0 : base + spread * h;
    out.push({ h, q10: q50 - s, q50, q90: q50 + s * 0.7 });
  }
  return { slope, points: out };
}

function etaBelow(points, key, threshold) {
  const hit = points.find((p) => p.h > 0 && p[key] < threshold);
  return hit ? hit.h : null;
}

/** Composition à la minute `minute`, en appliquant les changements déjà faits. */
export function lineupAt(minute, subs) {
  const lineup = STARTERS.map((s) => ({ player: byN[s.n], slot: s.slot, entered: 0 }));
  [...subs].filter((s) => s.minute <= minute).sort((a, b) => a.minute - b.minute).forEach((sub) => {
    const i = lineup.findIndex((e) => e.player.n === sub.out);
    if (i >= 0) lineup[i] = { player: byN[sub.in], slot: lineup[i].slot, entered: sub.minute };
  });
  return lineup;
}

/** État d'une joueuse sur le terrain à une minute entière. */
export function playerState(entry, minute) {
  const p = entry.player;
  const played = Math.max(0, Math.floor(minute) - entry.entered);
  const history = [];
  for (let i = 0; i <= played; i++) history.push(reserveAt(p, i));
  const fc = forecastFrom(history, HORIZON);
  const now = history[history.length - 1];
  const below = now < THRESHOLD;
  const eta = below
    ? { early: 0, mid: 0, late: 0 }
    : {
      early: etaBelow(fc.points, "q10", THRESHOLD),
      mid: etaBelow(fc.points, "q50", THRESHOLD),
      late: etaBelow(fc.points, "q90", THRESHOLD),
    };
  let status = "ok";
  if (below || (eta.mid !== null && eta.mid <= 10 && now < THRESHOLD + 10)) status = "out";
  else if ((eta.mid !== null && eta.mid <= HORIZON) || now < 70) status = "watch";
  // Pas de conseil de changement pour la gardienne : au plus « à surveiller ».
  if (p.pos === "GB" && status === "out") status = "watch";
  return {
    player: p, slot: entry.slot, entered: entry.entered, played,
    reserve: now, slope: fc.slope, eta, status,
    hr: hrAt(p, played),
  };
}

// ---------------------------------------------------------------- positions
export function ballAt(t) {
  if (realMatch()) return ballAtReal(t * 60);
  return [
    clamp(52.5 + 44 * (smooth(101, t * 1.1) - 0.5) * 2, 3, 102),
    clamp(34 + 30 * (smooth(202, t * 1.4) - 0.5) * 2, 3, 65),
  ];
}
function moveFrom(slot, seed, t, keeper) {
  const [bx, by] = ballAt(t);
  const f = keeper ? 0.08 : 0.32;
  const wob = (s) => (smooth(seed * 17 + s, t * 2.2) - 0.5) * (keeper ? 2 : 5);
  return [clamp(slot[0] + (bx - 52.5) * f + wob(1), 1, 104), clamp(slot[1] + (by - 34) * (f * 0.6) + wob(2), 1, 67)];
}
export function homePosition(entry, t) {
  if (realMatch()) {
    const p = homeAt(SLOT_INDEX.get(entry.slot), t * 60);
    if (p) return p;
  }
  return moveFrom(entry.slot, entry.player.n, t, entry.player.pos === "GB");
}
export function awayPositions(t) {
  if (realMatch()) return awayAt(t * 60);
  return OPP_SLOTS.map((slot, i) => moveFrom(slot, 100 + i, t, i === 0));
}

// ---------------------------------------------------------------- recommandations (sortie « agent »)
export function freshestBench(line, subs, taken = new Set()) {
  if (subs.length + taken.size >= MAX_SUBS) return null;
  const used = new Set([...subs.flatMap((s) => [s.in, s.out]), ...taken]);
  const pool = PLAYERS.filter((p) => !p.starter && !used.has(p.n) && p.pos !== "GB");
  const sameLine = pool.filter((p) => p.line === line);
  return [...(sameLine.length ? sameLine : pool)].sort((a, b) => b.forme - a.forme)[0] || null;
}

/** Phrase complète sur l'échéance, sans doublon « sous le seuil ». */
export function etaPhrase(eta, { html = false } = {}) {
  const b = (t) => (html ? `<strong>${t}</strong>` : t);
  if (eta.mid === 0) return `${b("Déjà sous le seuil")} de ${THRESHOLD} %`;
  if (eta.mid === null) return `Au-dessus du seuil de ${THRESHOLD} % ${b(`pour au moins ${HORIZON} min`)}`;
  const f = formatEta(eta);
  const range = f.range ? (html ? ` <span class="range">(${f.range} min)</span>` : ` (${f.range} min)`) : "";
  return `Sous le seuil de ${THRESHOLD} % ${b(f.main)}${range}`;
}

export function formatEta(eta) {
  if (eta.mid === 0) return { main: "déjà sous le seuil", range: "" };
  if (eta.mid === null) return { main: `au-delà de ${HORIZON} min`, range: "" };
  const late = eta.late === null ? `${HORIZON}+` : eta.late;
  return { main: `dans ~${eta.mid} min`, range: `${eta.early ?? eta.mid}–${late}` };
}

export function recommendations(states, minute, subs, snoozed) {
  const done = subs.filter((x) => x.minute <= minute);   // changements déjà faits à cette minute
  const taken = new Set();                                // remplaçantes déjà proposées
  const urgency = (a, b) => (a.eta.mid ?? 99) - (b.eta.mid ?? 99) || a.reserve - b.reserve;
  return states
    .filter((s) => s.status === "out" && s.player.pos !== "GB")
    .filter((s) => {
      const z = snoozed.get(s.player.n);
      return !(z && minute >= z.from && minute < z.until);
    })
    .sort(urgency)
    .map((s) => {
      const sub = freshestBench(s.player.line, done, taken);
      if (!sub) return null;
      taken.add(sub.n);
      const eta = formatEta(s.eta);
      const r = Math.round(s.reserve);
      const trend = round1(s.slope * 10);
      const trendTxt = `${trend > 0 ? "+" : ""}${String(trend).replace(".", ",")}`;
      return {
        id: `${s.player.n}-${minute}`,
        minute,
        out: s.player,
        in: sub,
        entered: s.entered,
        reserve: r,
        eta: s.eta,
        etaText: eta,
        detail: `Réserve ${r} %, tendance ${trendTxt} pts sur 10 min. `
          + `${sub.name} est la plus fraîche du banc à ce poste (forme ${sub.forme}).`,
        reason: `Réserve ${r} %, tendance ${trendTxt} pts sur 10 min. ${etaPhrase(s.eta)}. `
          + `${sub.name} est la plus fraîche du banc à ce poste (forme ${sub.forme}).`,
      };
    })
    .filter(Boolean);
}

/** Trace simulée de l'exécution multi-agents qui a produit la recommandation. */
export function traceFor(reco) {
  const p = reco.out;
  const played = Math.max(0, reco.minute - (reco.entered || 0));
  const hist = [];
  for (let i = 0; i <= played; i++) hist.push(reserveAt(p, i));
  const fc = forecastFrom(hist, 10).points[10];
  const bpm = Math.round(hrAt(p, played) - hrAt(p, Math.max(0, played - 15)));
  return {
    id: `tr_${p.code.toLowerCase()}_${reco.minute}`,
    latency: (3.4 + hash(p.n, reco.minute) * 1.8).toFixed(1),
    cost: (0.009 + hash(reco.minute, p.n) * 0.006).toFixed(3),
    steps: [
      { agent: "Orchestrateur", model: "Mistral Large 4", text: `Alerte sur la n°${p.n} à la ${reco.minute}e. Plan : extraire l'intensité, prévoir 20 min, faire vérifier, rédiger un conseil.` },
      { agent: "Agent données", model: "ClickHouse", code: `SELECT toStartOfInterval(ts, INTERVAL 5 MINUTE) AS t,\n       avg(speed > 5.5) AS part_haute_intensite,\n       avg(heart_rate)  AS bpm\nFROM gps_samples\nWHERE match_id = {match:UInt32} AND player_id = '${p.code}'\nGROUP BY t ORDER BY t` },
      { agent: "Agent prévision", model: "Timestral", text: `Réserve prévue à la ${reco.minute + 10}e : ${Math.round(fc.q50)} % (${Math.round(fc.q10)}–${Math.round(fc.q90)}).` },
      { agent: "Critique", model: "Mistral Small", text: `Fourchette cohérente avec l'historique. Le cardio confirme : ${bpm >= 0 ? "+" : ""}${bpm} bpm sur 15 min à vitesse comparable. Le reste de l'équipe garde son intensité, donc la baisse ne vient pas du scénario du match.` },
      { agent: "Rédacteur", model: "Mistral Large 4", text: reco.reason },
    ],
  };
}

// ---------------------------------------------------------------- forme avant match
/** 14 jours d'historique et 7 jours de prévision de la forme du matin. */
export function formeSeries(p) {
  const hist = [];
  for (let d = -13; d <= 0; d++) {
    const v = d === 0 ? p.forme : p.forme + (hash(p.n * 31, d + 40) - 0.5) * 14 + (d / 13) * (p.forme < 60 ? -8 : 2);
    hist.push({ x: d, y: clamp(v, 20, 100) });
  }
  const fc = forecastFrom(hist.map((h) => h.y), 7, { spread: 1.6, base: 2, maxSlope: 1.5 });
  const forecast = fc.points.map((q) => ({
    x: q.h,
    q10: clamp(q.q10, 0, 100), q50: clamp(q.q50, 0, 100), q90: clamp(q.q90, 0, 100),
  }));
  return { history: hist, forecast };
}

/** Facteurs du questionnaire du matin, avec un drapeau quand ils pèsent. */
export function wellnessFactors(p) {
  const w = p.wellness;
  return [
    { label: "Sommeil", value: `${String(w.sleepH).replace(".", ",")} h`, flag: w.sleepH < 7 },
    { label: "Qualité du sommeil", value: `${w.sleepQ}/5`, flag: w.sleepQ <= 2 },
    { label: "Courbatures", value: `${w.soreness}/5`, flag: w.soreness >= 4 },
    { label: "Fatigue ressentie", value: `${w.fatigue}/5`, flag: w.fatigue >= 4 },
    { label: "Stress", value: `${w.stress}/10`, flag: w.stress >= 7 },
    { label: "Charge aiguë / chronique", value: String(w.acwr.toFixed(2)).replace(".", ","), flag: w.acwr > 1.3 },
  ];
}
