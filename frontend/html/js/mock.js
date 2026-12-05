// Deterministic demo data (same seed = same match).
// Object shapes follow frontend/API.md: the backend can return them
// unchanged to replace this module.
// Positions and goals: real match (js/match.js) once it is loaded, simulation otherwise.
import { realMatch, homeAt, awayAt, ballAtReal } from "./match.js";

export const THRESHOLD = 60;        // reserve (%) below which we advise taking the player off
export let MATCH_MINUTES = 95;      // replaced by the real match duration
export const HORIZON = 20;          // minutes forecast by "Timestral"
export const MAX_SUBS = 5;          // substitutions allowed per match
export const TEAMS = {
  home: { name: "Fulham FC", short: "FUL" },
  away: { name: "Tottenham Hotspur", short: "TOT" },
};
export const GOALS = [
  { minute: 23, side: "home" },
  { minute: 51, side: "away" },
  { minute: 78, side: "home" },
];

/** Switches to the real match: its duration and goals replace the simulated ones. */
export function useRealMatch(meta) {
  if (!meta) return;
  MATCH_MINUTES = Math.floor(meta.duration / 60);
  GOALS.splice(0, GOALS.length, ...meta.goals.map((g) => ({ minute: g.minute, time: g.time, side: g.side })));
}

// ---------------------------------------------------------------- stable randomness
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

// ---------------------------------------------------------------- squad (Fulham FC)
// Position codes (GB, DD, DC…) are the data keys shared with data/match.json and
// tools/build_match.py: keep them, and display POS_SHORT / POS_LABEL instead.
const STARTERS = [
  { n: 1, pos: "GB", name: "Bernd Leno", slot: [6, 34] },
  { n: 2, pos: "DD", name: "Kenny Tete", slot: [24, 58] },
  { n: 5, pos: "DC", name: "Joachim Andersen", slot: [19, 42] },
  { n: 3, pos: "DC", name: "Calvin Bassey", slot: [19, 26] },
  { n: 33, pos: "DG", name: "Antonee Robinson", slot: [24, 10] },
  { n: 16, pos: "MDC", name: "Sander Berge", slot: [36, 34] },
  { n: 17, pos: "MC", name: "Alex Iwobi", slot: [47, 47] },
  { n: 32, pos: "MC", name: "Emile Smith Rowe", slot: [47, 21] },
  { n: 8, pos: "AD", name: "Harry Wilson", slot: [66, 56] },
  { n: 9, pos: "BU", name: "Rodrigo Muniz", slot: [72, 34] },
  { n: 19, pos: "AG", name: "Samuel Chukwueze", slot: [66, 12] },
];
const BENCH = [
  { n: 23, pos: "GB", name: "Benjamin Lecomte" },
  { n: 4, pos: "DC", name: "Jorge Cuenca" },
  { n: 31, pos: "DC", name: "Issa Diop" },
  { n: 21, pos: "DD", name: "Timothy Castagne" },
  { n: 30, pos: "DG", name: "Ryan Sessegnon" },
  { n: 10, pos: "MC", name: "Tom Cairney" },
  { n: 20, pos: "MC", name: "Saša Lukić" },
  { n: 6, pos: "MDC", name: "Harrison Reed" },
  { n: 7, pos: "BU", name: "Raúl Jiménez" },
];
const OPP_SLOTS = [[6, 34], [24, 56], [20, 41], [20, 27], [24, 12], [44, 58], [42, 40], [42, 28], [44, 10], [63, 40], [63, 28]]
  .map(([x, y]) => [105 - x, y]);
const LINE = { GB: "G", DD: "D", DC: "D", DG: "D", MDC: "M", MC: "M", AD: "A", BU: "A", AG: "A" };
export const POS_LABEL = {
  GB: "Goalkeeper", DD: "Right back", DC: "Centre back", DG: "Left back",
  MDC: "Defensive midfielder", MC: "Central midfielder", AD: "Right winger", BU: "Striker", AG: "Left winger",
};
export const POS_SHORT = { GB: "GK", DD: "RB", DC: "CB", DG: "LB", MDC: "DM", MC: "CM", AD: "RW", BU: "ST", AG: "LW" };
/** Short English label of a position code (GB → GK). */
export const posShort = (pos) => POS_SHORT[pos] || pos;
// Usual level (0–100): the staff's pecking order, independent of the day's form.
const NIVEAU = {
  1: 86, 2: 80, 5: 83, 3: 82, 33: 84, 16: 82, 17: 83, 32: 85, 8: 83, 9: 84, 19: 80,
  23: 72, 4: 76, 31: 76, 21: 78, 30: 76, 10: 77, 20: 79, 6: 75, 7: 78,
};
// A few forced profiles so the demo tells a story.
const OVERRIDES = {
  32: { fatigue: 4, soreness: 3, sleepH: 6, sleepQ: 3, acwr: 1.46, stress: 4 },
  8: { acwr: 1.42, soreness: 3 },
  5: { soreness: 2, fatigue: 2, sleepH: 7.5 },
  10: { fatigue: 1, soreness: 1, sleepH: 8.5, sleepQ: 4, acwr: 0.95 },
  30: { fatigue: 1, soreness: 1, sleepH: 8.5, sleepQ: 4, acwr: 0.96 },
  7: { fatigue: 1, soreness: 1, sleepH: 8.5, sleepQ: 4, acwr: 0.94 },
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
    name: base.name || `Player ${n}`,
    code: "FUL-" + Math.floor(r(8) * 65535).toString(16).padStart(4, "0").toUpperCase(),
    starter,
    niveau: NIVEAU[n] ?? 70,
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
const SLOT_INDEX = new Map(STARTERS.map((s, i) => [s.slot, i]));   // the substitute takes over the position
/** Position index (0–10) in the Metrica tracking, the one /api/replay/metrica/forecast expects. */
export const metricaSlot = (entry) => SLOT_INDEX.get(entry.slot);

// ---------------------------------------------------------------- starting lineup
// XI[i] = shirt number of the player lined up at position i of the 4-3-3 (STARTERS order). The staff approves it.
export const DEFAULT_XI = STARTERS.map((s) => s.n);
let XI = [...DEFAULT_XI];
export const FORMATION = STARTERS.map((s) => ({ pos: s.pos, slot: s.slot }));
export const startingXI = () => [...XI];

/** Replaces the starting lineup (11 distinct numbers, a goalkeeper at position 0). */
export function setStartingXI(ns) {
  if (ns.length !== STARTERS.length || new Set(ns).size !== ns.length || !ns.every((n) => byN[n])) {
    throw new Error("Invalid lineup");
  }
  if (byN[ns[0]].pos !== "GB") throw new Error("A goalkeeper is required in the goalkeeper position");
  XI = [...ns];
  const on = new Set(XI);
  PLAYERS.forEach((p) => { p.starter = on.has(p.n); });
}

// Ability to play a position: 1 in the natural position, less in a neighbouring one, 0 otherwise.
const FIT = {
  GB: { GB: 1 },
  DD: { DD: 1, DC: 0.85, DG: 0.8 },
  DC: { DC: 1, DD: 0.85, DG: 0.85, MDC: 0.85 },
  DG: { DG: 1, DC: 0.85, DD: 0.8 },
  MDC: { MDC: 1, MC: 0.9, DC: 0.8 },
  MC: { MC: 1, MDC: 0.9, AD: 0.75, AG: 0.75 },
  AD: { AD: 1, AG: 0.85, BU: 0.85, MC: 0.75 },
  BU: { BU: 1, AD: 0.85, AG: 0.85 },
  AG: { AG: 1, AD: 0.85, BU: 0.85, MC: 0.75 },
};
export const fitFor = (p, slotPos) => FIT[slotPos][p.pos] || 0;
const CONTINUITY = 2;   // bonus for the player already lined up: no change for a marginal gain

/** Today's injury risk, from the acute:chronic load and the questionnaire. */
export function injuryRisk(p) {
  const w = p.wellness;
  const penalty = Math.max(0, w.acwr - 1.3) * 80 + (w.soreness >= 4 ? 4 : 0) + (w.fatigue >= 4 ? 3 : 0);
  const level = w.acwr > 1.3 || (w.fatigue >= 4 && w.soreness >= 3) ? "high"
    : w.acwr > 1.2 || p.forme < 65 ? "medium" : "low";
  return { penalty, level };
}

/** Warning points readable by the staff. */
export function concerns(p, versus = null) {
  const w = p.wellness, v = versus && versus.wellness, out = [];
  // With `versus` (the substitute), keep only what really sets them apart: a point they share,
  // or on which they are worse, is not a reason for the change.
  if (p.forme < 60 && !(versus && versus.forme < 60)) out.push(`low form (${p.forme})`);
  if (w.acwr > 1.3 && !(v && v.acwr >= w.acwr)) out.push(`high acute:chronic load (${w.acwr.toFixed(2)})`);
  if (w.fatigue >= 4 && !(v && v.fatigue >= w.fatigue)) out.push(`perceived fatigue ${w.fatigue}/5`);
  if (w.soreness >= 4 && !(v && v.soreness >= w.soreness)) out.push(`soreness ${w.soreness}/5`);
  if (w.sleepH < 6.5 && !(v && v.sleepH <= w.sleepH)) out.push(`${w.sleepH} h of sleep`);
  return out;
}

/** Value of a player in a position: half usual level, half today's form, minus the risk. */
export function slotValue(p, slotPos, current = false) {
  const fit = fitFor(p, slotPos);
  if (!fit) return -Infinity;
  return fit * (0.5 * p.niveau + 0.5 * p.forme) - injuryRisk(p).penalty + (current ? CONTINUITY : 0);
}

// Optimal assignment (Hungarian method, minimisation): n rows ≤ m columns.
function hungarian(cost) {
  const n = cost.length, m = cost[0].length, INF = 1e12;
  const u = new Array(n + 1).fill(0), v = new Array(m + 1).fill(0);
  const p = new Array(m + 1).fill(0), way = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(m + 1).fill(INF), used = new Array(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = INF, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const row = new Array(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) row[p[j] - 1] = j - 1;
  return row;
}

/**
 * Proposed lineup: maximises the sum of position-by-position values over the whole squad.
 * Returns the 11 positions, the changes against the current lineup and a team index.
 */
export function proposeXI() {
  const current = startingXI();
  const BIG = 1e6;
  const cost = STARTERS.map((s, i) => PLAYERS.map((p) => {
    const v = slotValue(p, s.pos, current[i] === p.n);
    return Number.isFinite(v) ? -v : BIG;
  }));
  const pick = hungarian(cost);
  const proposed = pick.map((j) => PLAYERS[j].n);
  const value = (xi) => xi.reduce((a, n, i) => a + slotValue(byN[n], STARTERS[i].pos), 0) / xi.length;
  const at = (xi, i) => slotValue(byN[xi[i]], STARTERS[i].pos);
  // Changes at player level: an incoming player takes position i; that position's starter
  // goes off, or slides to another position whose starter goes off, etc. Follow the chain to the outgoing player.
  const changes = [];
  proposed.forEach((n, i) => {
    if (current.includes(n)) return;                 // not an incoming player (already a starter)
    const moves = [];
    let slot = i, gain = at(proposed, i) - at(current, i);
    while (proposed.includes(current[slot])) {
      const next = proposed.indexOf(current[slot]);
      moves.push({ player: byN[current[slot]], from: STARTERS[slot].pos, to: STARTERS[next].pos });
      slot = next;
      gain += at(proposed, slot) - at(current, slot);
    }
    const out = byN[current[slot]], inn = byN[n];
    changes.push({
      slot: i, pos: STARTERS[i].pos, out, in: inn, moves,
      gain: Math.round(gain),
      why: concerns(out, inn),
      fit: fitFor(inn, STARTERS[i].pos),
    });
  });
  return {
    proposed,
    current,
    changes,
    index: { current: Math.round(value(current)), proposed: Math.round(value(proposed)) },
  };
}

// ---------------------------------------------------------------- in-match series
/** Reserve (% of usual intensity) after `played` minutes of play. */
export function reserveAt(p, played) {
  if (played < 0) return null;
  const start = 97 - (100 - p.forme) * 0.15;
  const effort = 4 * smooth(p.n * 7 + 1, played / 5);
  const late = played > 70 ? (played - 70) * 0.22 : 0;
  const noise = (hash(p.n * 13 + 5, Math.floor(played)) - 0.5) * 3;
  return clamp(start - p.k * played - effort - late + noise, 8, 100);
}

/** Heart rate (bpm) after `played` minutes. */
export function hrAt(p, played) {
  if (played < 0) return null;
  return p.hrBase + 7 * smooth(p.n * 3 + 2, played / 3) + (100 - reserveAt(p, played)) * 0.32
    + (hash(p.n * 29, Math.floor(played)) - 0.5) * 3;
}

/** Simulated forecast: trend of the last 10 values, with a widening band. */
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

/** Lineup at minute `minute`, applying the substitutions already made. */
export function lineupAt(minute, subs) {
  const lineup = XI.map((n, i) => ({ player: byN[n], slot: STARTERS[i].slot, entered: 0 }));
  [...subs].filter((s) => s.minute <= minute).sort((a, b) => a.minute - b.minute).forEach((sub) => {
    const i = lineup.findIndex((e) => e.player.n === sub.out);
    if (i >= 0) lineup[i] = { player: byN[sub.in], slot: lineup[i].slot, entered: sub.minute };
  });
  return lineup;
}

/** State of a player on the pitch at a whole minute. */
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
  // No substitution advice for the goalkeeper: "watch" at most.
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

// ---------------------------------------------------------------- recommendations ("agent" output)
export function freshestBench(line, subs, taken = new Set()) {
  if (subs.length + taken.size >= MAX_SUBS) return null;
  const used = new Set([...subs.flatMap((s) => [s.in, s.out]), ...taken]);
  // Never a player below the threshold in the morning or clearly exposed to injury (the ones
  // the pre-match screen leaves out); at equal form, injury risk breaks the tie.
  const pool = PLAYERS.filter((p) => !p.starter && !used.has(p.n) && p.pos !== "GB"
    && p.forme >= THRESHOLD && injuryRisk(p).penalty < 5);
  const sameLine = pool.filter((p) => p.line === line);
  const ready = (p) => p.forme - injuryRisk(p).penalty;
  return [...(sameLine.length ? sameLine : pool)].sort((a, b) => ready(b) - ready(a))[0] || null;
}

/** Full sentence about the deadline, without repeating "below the threshold". */
export function etaPhrase(eta, { html = false } = {}) {
  const b = (t) => (html ? `<strong>${t}</strong>` : t);
  if (eta.mid === 0) return `${b("Already below")} the ${THRESHOLD}% threshold`;
  if (eta.mid === null) return `Above the ${THRESHOLD}% threshold ${b(`for at least ${HORIZON} min`)}`;
  const f = formatEta(eta);
  const range = f.range ? (html ? ` <span class="range">(${f.range} min)</span>` : ` (${f.range} min)`) : "";
  return `Below the ${THRESHOLD}% threshold ${b(f.main)}${range}`;
}

export function formatEta(eta) {
  if (eta.mid === 0) return { main: "already below threshold", range: "" };
  if (eta.mid === null) return { main: `beyond ${HORIZON} min`, range: "" };
  const late = eta.late === null ? `${HORIZON}+` : eta.late;
  return { main: `in ~${eta.mid} min`, range: `${eta.early ?? eta.mid}–${late}` };
}

export function recommendations(states, minute, subs, snoozed) {
  const done = subs.filter((x) => x.minute <= minute);   // substitutions already made at this minute
  const taken = new Set();                                // substitutes already proposed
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
      const trendTxt = `${trend > 0 ? "+" : ""}${trend}`;
      return {
        id: `${s.player.n}-${minute}`,
        minute,
        out: s.player,
        in: sub,
        entered: s.entered,
        reserve: r,
        trend: trendTxt,
        eta: s.eta,
        etaText: eta,
        detail: `Reserve ${r}%, trend ${trendTxt} pts over 10 min. `
          + `${sub.name} is the freshest bench option for this position (form ${sub.forme}).`,
        reason: `Reserve ${r}%, trend ${trendTxt} pts over 10 min. ${etaPhrase(s.eta)}. `
          + `${sub.name} is the freshest bench option for this position (form ${sub.forme}).`,
      };
    })
    .filter(Boolean);
}

/** Simulated trace of the multi-agent run that produced the recommendation. */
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
      { agent: "Orchestrator", model: "Mistral Large 4", text: `Alert on #${p.n} at ${reco.minute}'. Plan: extract intensity, forecast 20 min, have it checked, write a recommendation.` },
      { agent: "Data agent", model: "ClickHouse", code: `SELECT toStartOfInterval(ts, INTERVAL 5 MINUTE) AS t,\n       avg(speed > 5.5) AS high_intensity_share,\n       avg(heart_rate)  AS bpm\nFROM gps_samples\nWHERE match_id = {match:UInt32} AND player_id = '${p.code}'\nGROUP BY t ORDER BY t` },
      { agent: "Forecast agent", model: "Timestral", text: `Forecast reserve at ${reco.minute + 10}': ${Math.round(fc.q50)}% (${Math.round(fc.q10)}–${Math.round(fc.q90)}).` },
      { agent: "Critic", model: "Mistral Small", text: `Band consistent with history. Heart rate confirms it: ${bpm >= 0 ? "+" : ""}${bpm} bpm over 15 min at comparable speed. The rest of the team keeps its intensity, so the drop does not come from the flow of the match.` },
      { agent: "Writer", model: "Mistral Large 4", text: reco.reason },
    ],
  };
}

// ---------------------------------------------------------------- pre-match form
/** 14 days of history and 7 days of forecast of the morning form. */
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

/** Morning questionnaire factors, flagged when they weigh on the player. */
export function wellnessFactors(p) {
  const w = p.wellness;
  return [
    { label: "Sleep", value: `${w.sleepH} h`, flag: w.sleepH < 7 },
    { label: "Sleep quality", value: `${w.sleepQ}/5`, flag: w.sleepQ <= 2 },
    { label: "Soreness", value: `${w.soreness}/5`, flag: w.soreness >= 4 },
    { label: "Perceived fatigue", value: `${w.fatigue}/5`, flag: w.fatigue >= 4 },
    { label: "Stress", value: `${w.stress}/10`, flag: w.stress >= 7 },
    { label: "Acute:chronic load", value: w.acwr.toFixed(2), flag: w.acwr > 1.3 },
  ];
}
