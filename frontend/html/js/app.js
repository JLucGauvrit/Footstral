import * as M from "./mock.js";
import { seriesChart, sparkline } from "./charts.js";
import { pitchSVG } from "./pitch.js";
import { avatar } from "./avatar.js";
import { sendFeedback, checkServices, fetchDistanceForecast, LIVE_API } from "./api.js";
import { loadMatch, realMatch } from "./match.js";

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pct = (v) => `${Math.round(v)} %`;
const STATUS = {
  ok: { label: "OK", cls: "ok" },
  watch: { label: "À surveiller", cls: "watch" },
  out: { label: "À sortir", cls: "out" },
};
const SNOOZE_MIN = 5;
const LOCK_MS = 600;       // délai anti double-clic après une décision

// Ne réécrit le HTML que s'il a changé : les éléments sous le pointeur survivent.
function setHTML(el, html) {
  if (el && el._html !== html) { el.innerHTML = html; el._html = html; }
}
let pointerHeld = false;   // pas de rafraîchissement de la vue pendant un clic
let seeking = false;       // l'utilisateur tient le curseur de lecture
let decideLockUntil = 0;

const state = {
  clock: 50 * 60,          // secondes de match ; la démo démarre à la 50e
  playing: false,
  speed: 10,
  subs: [],                // { out, in, minute }
  snoozed: new Map(),      // n° -> { from, until } : fenêtre où l'alerte est ignorée
  pinned: null,            // n° de la joueuse affichée sur la carte de changement
  hoverN: null,            // joueuse survolée sur le terrain
  decisions: [],           // { minute, out, in, decision }
  starred: new Set([12]),
  announced: new Set(),
  route: { view: "match" },
  liveTab: "reserve",
  squadSort: { key: "forme", dir: 1 },
  minute: -1,
  snap: null,
};

// ---------------------------------------------------------------- calcul
function snapshot(minute) {
  const lineup = M.lineupAt(minute, state.subs);
  const states = lineup.map((e) => M.playerState(e, minute));
  const recos = M.recommendations(states, minute, state.subs, state.snoozed);
  return { minute, states, recos, byN: Object.fromEntries(states.map((s) => [s.player.n, s])) };
}
const minuteNow = () => Math.min(M.MATCH_MINUTES, Math.floor(state.clock / 60));

// À la seconde près : le score change quand le ballon entre dans le but sur le terrain.
function score(seconds) {
  const s = { home: 0, away: 0 };
  M.GOALS.filter((g) => (g.time ?? g.minute * 60) <= seconds).forEach((g) => { s[g.side] += 1; });
  return s;
}

// ---------------------------------------------------------------- bandeau
function renderTop() {
  const m = state.snap.minute;
  const sc = score(state.clock);
  setHTML($("#score"), `
    <span class="team">${M.TEAMS.home.short}</span>
    <span class="goals">${sc.home}<i>-</i>${sc.away}</span>
    <span class="team">${M.TEAMS.away.short}</span>
    <span class="minute">${m}'</span>`);
  const alerts = state.snap.recos.length;
  const bell = $("#bell");
  if (!bell) return;
  bell.setAttribute("aria-label", alerts ? `${alerts} alerte${alerts > 1 ? "s" : ""} de changement` : "Aucune alerte");
  const badge = $(".badge", bell);
  badge.hidden = !alerts;
  badge.textContent = alerts ? String(alerts) : "";
}

// ---------------------------------------------------------------- lecture et timeline
function renderClock() {
  const total = Math.floor(state.clock);
  const mm = String(Math.floor(total / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  $("#clock").textContent = `${mm}:${ss}`;
  const range = $("#seek");
  if (!seeking) range.value = total;
  range.style.setProperty("--p", `${(Number(range.value) / Number(range.max)) * 100}%`);
}

function renderReplayControls() {
  const btn = $("#play");
  btn.textContent = state.playing ? "Pause" : "Lecture";
  btn.setAttribute("aria-pressed", String(state.playing));
  document.querySelectorAll("[data-speed]").forEach((b) => {
    b.setAttribute("aria-pressed", String(Number(b.dataset.speed) === state.speed));
  });
}

// Événements posés sur la timeline : buts, premières alertes, changements, alertes ignorées.
let marksKey = "";
function renderMarks() {
  const key = JSON.stringify([state.subs, state.decisions.length]);
  if (key === marksKey) return;
  marksKey = key;
  const ev = [];
  M.GOALS.forEach((g) => ev.push({ m: g.minute, cls: g.side === "home" ? "goal" : "goal-away", label: `But ${M.TEAMS[g.side].short}, ${g.minute}e` }));
  const seen = new Set();
  for (let m = 0; m <= M.MATCH_MINUTES; m++) {
    for (const e of M.lineupAt(m, state.subs)) {
      if (e.player.pos === "GB" || seen.has(e.player.n)) continue;
      if (M.playerState(e, m).status === "out") {
        seen.add(e.player.n);
        ev.push({ m, cls: "alert", label: `Alerte n°${e.player.n}, ${m}e` });
      }
    }
  }
  state.subs.forEach((s) => ev.push({ m: s.minute, cls: "sub", label: `Changement n°${s.out} ⇄ n°${s.in}, ${s.minute}e` }));
  state.decisions.filter((d) => d.decision === "snooze")
    .forEach((d) => ev.push({ m: d.minute, cls: "snooze", label: `Alerte n°${d.out} ignorée, ${d.minute}e` }));
  $("#marks").innerHTML = ev.map((e) =>
    `<span class="mark ${e.cls}" style="--x:${e.m / M.MATCH_MINUTES}" title="${esc(e.label)}"></span>`).join("");
}

// ---------------------------------------------------------------- carte de changement
const SWAP = `<span class="swap" aria-hidden="true"><svg viewBox="0 0 28 20" width="28" height="20">
  <path d="M3 3 C8 3 10 6 10 12 L10 16" fill="none" stroke="#e5493f" stroke-width="2" stroke-linecap="round"/><path d="M6.6 13 L10 16.6 L13.4 13" fill="none" stroke="#e5493f" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M18 17 L18 7 C18 5 20 4 25 4" fill="none" stroke="#3dbb74" stroke-width="2" stroke-linecap="round"/><path d="M14.6 10 L18 6.4 L21.4 10" fill="none" stroke="#3dbb74" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
</svg></span>`;

function subRow(p, kind, value) {
  return `
    <a class="sub-row ${kind}" href="#/joueuse/${p.n}">
      <span class="sub-dir">${kind === "out" ? "Sort" : "Entre"}</span>
      ${avatar(p.n, kind, 40)}
      <span class="sub-who"><b>${esc(p.name)}</b><small>${esc(M.POS_LABEL[p.pos])}</small></span>
      <span class="sub-val"><b>${value.text}</b><span class="bar ${kind}" style="--v:${Math.round(value.v)}"><i></i></span></span>
    </a>`;
}

function boardHTML(recos) {
  if (!recos.length) {
    const outfield = state.snap.states.filter((s) => s.player.pos !== "GB");
    const tired = outfield.filter((s) => s.status === "out");
    const done = state.subs.filter((x) => x.minute <= state.snap.minute).length;
    const watch = [...outfield].sort((a, b) => a.reserve - b.reserve)[0];
    let note = "Aucun changement conseillé pour l'instant.";
    if (tired.length) {
      const why = done >= M.MAX_SUBS ? `les ${M.MAX_SUBS} changements sont faits` : "plus de remplaçante disponible";
      note = `${tired.length} joueuse${tired.length > 1 ? "s" : ""} à bout, mais ${why}.`;
    } else if (watch) {
      note += ` La plus entamée : <a href="#/joueuse/${watch.player.n}">n°${watch.player.n}</a>, réserve ${pct(watch.reserve)}.`;
    }
    return `
      <section class="panel board calm" aria-label="Changements conseillés">
        <header class="panel-head"><h2>Changements</h2><span class="meta">${done}/${M.MAX_SUBS} effectués</span></header>
        <p class="board-note">${note}</p>
      </section>`;
  }
  const r = recos.find((x) => x.out.n === state.pinned) || recos[0];
  state.pinned = r.out.n;
  const others = recos.length - 1;
  return `
    <section class="panel board alert" aria-label="Changement conseillé">
      <header class="panel-head">
        <h2>Changement conseillé <span class="board-min">${r.minute}'</span></h2>
        ${others ? `<span class="board-count">+${others} autre${others > 1 ? "s" : ""} alerte${others > 1 ? "s" : ""}</span>` : ""}
      </header>
      <div class="sub-pair">
        ${subRow(r.out, "out", { text: `Réserve ${r.reserve} %`, v: r.reserve })}
        ${subRow(r.in, "in", { text: `Forme ${r.in.forme}`, v: r.in.forme })}
        ${SWAP}
      </div>
      <p class="board-eta">${M.etaPhrase(r.eta, { html: true })}</p>
      <p class="board-reason">${esc(r.detail)}</p>
      <div class="board-actions">
        <button class="btn go" data-act="accept" data-out="${r.out.n}">Valider le changement</button>
        <button class="btn ghost" data-act="snooze" data-out="${r.out.n}">Ignorer ${SNOOZE_MIN} min</button>
        <button class="btn link" data-act="why" data-out="${r.out.n}">Pourquoi ?</button>
      </div>
    </section>`;
}

function decisionsLine() {
  const d = state.decisions;
  if (!d.length) return "Chaque décision du staff devient un score Langfuse.";
  const agreed = d.filter((x) => x.decision === "accept").length;
  return `${d.length} décision${d.length > 1 ? "s" : ""} du staff · accord avec l'IA ${agreed}/${d.length}`;
}

// ---------------------------------------------------------------- vue match
function mountMatch() {
  $("#view").innerHTML = `
    <div class="match-grid">
      <section class="panel pitch-panel">
        <header class="panel-head"><h2>Terrain</h2><span class="meta">${realMatch() ? "Vrai match rejoué" : "Positions simulées"} · cliquez une joueuse pour sa fiche</span></header>
        <div id="pitch" class="pitch-box"></div>
        <p class="legend">
          <span><i class="sw ok"></i>Réserve correcte</span>
          <span><i class="sw watch"></i>À surveiller</span>
          <span><i class="sw out"></i>À sortir</span>
          <span><i class="sw opp"></i>Adversaire</span>
          ${realMatch() ? `<span class="source">Suivi : Metrica Sports, données d'exemple anonymisées</span>` : ""}
        </p>
      </section>
      <div class="side">
        <div id="board"></div>
        <section class="panel reserve-panel">
          <header class="panel-head"><h2>Réserve des joueuses</h2><span class="meta">Seuil ${M.THRESHOLD} % · tri par urgence</span></header>
          <ol id="squad" class="res-list"></ol>
          <p id="decisions" class="panel-foot"></p>
        </section>
      </div>
    </div>`;
  const pitch = $("#pitch");
  const nearest = (e) => {
    const svg = pitch.querySelector("svg");
    if (!svg || !state.snap) return null;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    let best = null, bd = 4.5;
    for (const st of state.snap.states) {
      const [x, y] = M.homePosition(st, state.clock / 60);
      const d = Math.hypot(x - pt.x, y - pt.y);
      if (d < bd) { bd = d; best = st.player.n; }
    }
    return best;
  };
  pitch.addEventListener("pointermove", (e) => {
    const n = nearest(e);
    pitch.classList.toggle("hovering", n !== null);
    if (n !== state.hoverN) { state.hoverN = n; drawPitch(true); }
  });
  pitch.addEventListener("pointerleave", () => { state.hoverN = null; pitch.classList.remove("hovering"); drawPitch(true); });
  // pointerdown : le terrain est redessiné en continu, un « click » perdrait sa cible.
  pitch.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const n = nearest(e);
    if (n !== null) location.hash = `#/joueuse/${n}`;
  });
}

function focusPlayer() {
  if (state.hoverN && state.snap.byN[state.hoverN]) return state.hoverN;
  const field = state.snap.states.filter((s) => s.player.pos !== "GB").sort((a, b) => a.reserve - b.reserve);
  return field[0] ? field[0].player.n : null;
}

function updateMatch() {
  const snap = state.snap;
  keepFocus(() => {
    setHTML($("#board"), boardHTML(snap.recos));
    const rank = { out: 0, watch: 1, ok: 2 };
    const rows = [...snap.states].sort((a, b) => rank[a.status] - rank[b.status] || a.reserve - b.reserve);
    setHTML($("#squad"), rows.map((s) => {
      const st = STATUS[s.status];
      const kit = s.player.n === state.pinned && snap.recos.length ? "out" : "home";
      const eta = s.status === "ok" ? "" : M.formatEta(s.eta).main;
      return `<li>
        <a class="res-row" href="#/joueuse/${s.player.n}" data-focus="row-${s.player.n}">
          ${avatar(s.player.n, kit, 38)}
          <span class="who"><b>${esc(s.player.name)}</b><small>${s.player.pos}${s.entered ? ` · entrée ${s.entered}'` : ""}${state.starred.has(s.player.n) ? " · ★" : ""}</small></span>
          <span class="meter"><span class="bar" style="--v:${Math.round(s.reserve)}"><i></i></span>${eta ? `<small>${esc(eta)}</small>` : ""}</span>
          <span class="val">${pct(s.reserve)}</span>
          <span class="chip ${st.cls}">${st.label}</span>
        </a></li>`;
    }).join(""));
    setHTML($("#decisions"), decisionsLine());
  });
}

function drawPitch(force = false) {
  const el = $("#pitch");
  if (!el || !state.snap) return;
  const focus = focusPlayer();
  if (!force && el._clock === state.clock && el._snap === state.snap && el._focus === focus) return;
  el._clock = state.clock;
  el._snap = state.snap;
  el._focus = focus;
  el.innerHTML = pitchSVG(state.snap.states, state.clock / 60, focus);
}

// ---------------------------------------------------------------- vue fiche joueuse
function mountPlayer(n, raw = String(n)) {
  const p = M.byN[n];
  if (!p) { $("#view").innerHTML = `<section class="panel"><p class="empty">Aucune joueuse n°${esc(raw)}. <a href="#/effectif">Voir l'effectif</a>.</p></section>`; return; }
  const fs = M.formeSeries(p);
  const formeChart = seriesChart({
    width: 520, height: 190, xMin: -13, xMax: 7, yMin: 20, yMax: 100,
    history: fs.history, forecast: fs.forecast, nowX: 0, nowLabel: "Ce matin",
    yTicks: [40, 60, 80, 100], xTicks: [-13, -7, 0, 7],
    xFmt: (x) => (x === 0 ? "J" : x > 0 ? `J+${x}` : `J${x}`),
    label: `Forme du matin sur 14 jours et prévision à 7 jours pour la n°${n}`,
  });
  $("#view").innerHTML = `
    <div class="player">
      <header class="panel player-head">
        <a class="back" href="#/match">← Direct</a>
        ${avatar(p.n, "home", 64)}
        <div class="id">
          <h1>${esc(p.name)} <span class="shirt">n°${p.n}</span></h1>
          <p>${esc(M.POS_LABEL[p.pos])} · ${p.pos} · réf. ${p.code} · ${p.starter ? "titulaire" : "remplaçante"}</p>
        </div>
        <div id="player-status" class="head-status"></div>
        <button class="btn ghost star" data-act="star" data-n="${p.n}" aria-pressed="${state.starred.has(p.n)}">${state.starred.has(p.n) ? "★ Surveillée" : "☆ Surveiller"}</button>
      </header>
      <div class="player-grid">
        <section class="panel live">
          <header class="panel-head"><h2>Pendant le match</h2>
            <div class="tabs" role="tablist" aria-label="Indicateur affiché">
              <button role="tab" data-tab="reserve" aria-selected="${state.liveTab === "reserve"}">Réserve</button>
              <button role="tab" data-tab="hr" aria-selected="${state.liveTab === "hr"}">Cardio</button>
              <button role="tab" data-tab="distance" aria-selected="${state.liveTab === "distance"}">Distance</button>
            </div></header>
          <div id="live-chart" class="chart-box"></div>
          <p id="live-caption" class="caption"></p>
        </section>
        <aside class="side" id="player-side"></aside>
        <section class="panel morning">
          <header class="panel-head"><h2>Forme ce matin</h2><span class="meta">Questionnaire et charge · prévision 7 jours</span></header>
          <div class="morning-grid">
            <div class="forme-score"><span class="big">${p.forme}</span><small>/100</small></div>
            <ul class="factors">${M.wellnessFactors(p).map((f) => `
              <li class="${f.flag ? "flag" : ""}"><span>${f.label}</span><b>${f.value}</b>${f.flag ? `<em>pèse</em>` : ""}</li>`).join("")}</ul>
            <div class="chart-box small">${formeChart}</div>
          </div>
        </section>
      </div>
    </div>`;
}

// Prévision Timestral de distance (backend) : une requête à la fois, seule la dernière demandée compte.
const dist = { want: null, key: null, data: null, error: null, busy: false };

function requestDistance(slot, asOfS) {
  dist.want = { slot, asOfS, key: `${slot}:${asOfS}` };
  pumpDistance();
}

async function pumpDistance() {
  if (dist.busy || !dist.want || dist.want.key === dist.key) return;
  const { slot, asOfS, key } = dist.want;
  dist.busy = true;
  try {
    dist.data = await fetchDistanceForecast(slot, asOfS);
    dist.error = null;
  } catch (err) {
    dist.data = null;
    dist.error = err.message || "backend injoignable";
  }
  dist.key = key;
  dist.busy = false;
  if (state.route.view === "player" && state.liveTab === "distance") updatePlayer(state.route.n);
  pumpDistance();
}

function renderDistance(n, st, end, sub) {
  const empty = (msg) => {
    setHTML($("#live-chart"), `<p class="empty">${msg}</p>`);
    $("#live-caption").textContent = "";
  };
  if (!st) return empty(`Sortie à la ${sub.minute}e : pas de prévision hors du terrain.`);
  if (!realMatch()) return empty("Suivi Metrica non chargé : pas de distance réelle à prévoir.");

  const slot = M.metricaSlot(st);
  const asOfS = end * 60;
  requestDistance(slot, asOfS);
  const fresh = dist.key === `${slot}:${asOfS}`;
  const d = dist.data && dist.data.slot === slot ? dist.data : null;
  if (!d) return empty(fresh && dist.error ? `Prévision indisponible : ${esc(dist.error)}` : "Prévision Timestral en cours…");

  const toMin = (s) => s / 60;
  const series = d.series.distance_m;
  const history = series.history.filter((h) => h.y != null).map((h) => ({ x: toMin(h.end_s), y: h.y }));
  const lastObs = history[history.length - 1];
  const forecast = [
    { x: lastObs.x, q10: lastObs.y, q50: lastObs.y, q90: lastObs.y },
    ...series.forecast.map((f) => ({ x: toMin(f.end_s), q10: f.q10, q50: f.q50, q90: f.q90 })),
  ];
  const now = toMin(d.as_of_s);
  const xMin = Math.floor(toMin(series.history[0].end_s - d.step_s));
  const xMax = Math.ceil(toMin(d.as_of_s + d.horizon_s));
  const top = Math.max(50, ...history.map((h) => h.y), ...forecast.map((f) => f.q90));
  const yMax = Math.ceil(top / 25) * 25;
  const xTicks = [];
  for (let t = now - 10; t <= xMax; t += 2) if (t >= xMin) xTicks.push(t);

  setHTML($("#live-chart"), seriesChart({
    width: 640, height: 250, xMin, xMax, yMin: 0, yMax,
    history, forecast, nowX: now,
    yTicks: [0, yMax / 4, yMax / 2, (3 * yMax) / 4, yMax].map(Math.round),
    xTicks, xFmt: (x) => `${x}'`,
    label: `Distance par tranche de 30 s de la n°${n} et prévision Timestral`,
  }));
  $("#live-caption").innerHTML = `Distance sur les 30 dernières secondes : <b>${Math.round(lastObs.y)} m</b>. `
    + `Zone ombrée : prévision Timestral-${esc(d.checkpoint)} (q10–q90) sur ${d.horizon_s / 60} min, `
    + `calculée en ${Math.round(d.latency_ms)} ms.${fresh ? "" : " Mise à jour…"}`;
}

function updatePlayer(n) {
  const p = M.byN[n];
  if (!p) return;
  const snap = state.snap;
  const st = snap.byN[n];
  const sub = state.subs.find((s) => (s.out === n || s.in === n));
  keepFocus(() => {
    let status = `<span class="chip">Sur le banc</span>`;
    if (st) status = `<span class="chip ${STATUS[st.status].cls}">${STATUS[st.status].label}</span><span class="head-val">Réserve ${pct(st.reserve)}</span>`;
    else if (sub && sub.out === n && sub.minute <= snap.minute) status = `<span class="chip">Sortie à la ${sub.minute}e</span>`;
    setHTML($("#player-status"), status);

    const entered = st ? st.entered : (sub && sub.out === n ? 0 : null);
    const end = st ? snap.minute : (sub && sub.out === n ? Math.min(sub.minute, snap.minute) : null);
    if (entered === null || end === null) {
      setHTML($("#live-chart"), `<p class="empty">Pas encore entrée en jeu.</p>`);
      $("#live-caption").textContent = "";
    } else if (state.liveTab === "distance") {
      renderDistance(n, st, end, sub);
    } else {
      const isHR = state.liveTab === "hr";
      const fn = isHR ? M.hrAt : M.reserveAt;
      const hist = [];
      for (let m = entered; m <= end; m++) hist.push({ x: m, y: fn(p, m - entered) });
      const fc = st ? M.forecastFrom(hist.map((h) => h.y), M.HORIZON, isHR ? { spread: 0.5, base: 1, maxSlope: 2 } : undefined)
        .points.map((q) => ({ x: end + q.h, q10: q.q10, q50: q.q50, q90: q.q90 })) : [];
      let crossing = null;
      if (st && !isHR && st.eta.mid) {
        const q = fc.find((f) => f.x === end + st.eta.mid);
        if (q) crossing = { x: q.x, y: M.THRESHOLD, label: `~${st.eta.mid} min` };
      }
      setHTML($("#live-chart"), seriesChart({
        width: 640, height: 250, xMin: 0, xMax: Math.max(M.MATCH_MINUTES, end + M.HORIZON),
        yMin: isHR ? 130 : 0, yMax: isHR ? 200 : 100,
        history: hist, forecast: fc, nowX: st ? end : null,
        threshold: isHR ? null : M.THRESHOLD, thresholdLabel: `Seuil ${M.THRESHOLD} %`,
        crossing,
        yTicks: isHR ? [140, 160, 180, 200] : [0, 25, 50, 75, 100],
        xTicks: [0, 15, 30, 45, 60, 75, 90, 105],
        xFmt: (x) => `${x}'`,
        label: isHR ? `Fréquence cardiaque de la n°${n} et prévision simulée` : `Réserve de la n°${n} et prévision simulée`,
      }));
      if (!st) $("#live-caption").textContent = `Sortie à la ${sub.minute}e.`;
      else if (isHR) $("#live-caption").innerHTML = `Cardio actuel <b>${Math.round(st.hr)} bpm</b>. La zone ombrée est la fourchette prévue (q10–q90).`;
      else $("#live-caption").innerHTML = `Réserve <b>${pct(st.reserve)}</b> de son intensité habituelle. ${M.etaPhrase(st.eta, { html: true })}. Zone ombrée : fourchette simulée (q10–q90).`;
    }

    const recos = snap.recos.filter((r) => r.out.n === n);
    setHTML($("#player-side"), st
      ? boardHTML(recos)
      : `<section class="panel board calm"><header class="panel-head"><h2>Changements</h2></header><p class="board-note">${sub && sub.in === n ? `Entrera à la ${sub.minute}e.` : "Pas sur le terrain."}</p></section>`);
  });
}

// ---------------------------------------------------------------- vue effectif
function mountSquad() {
  $("#view").innerHTML = `
    <section class="panel">
      <header class="panel-head"><h2>Effectif · avant match</h2><span class="meta">Forme du matin (questionnaire + charge) et prévision Timestral à 7 jours</span></header>
      <div class="table-wrap"><table class="squad-table">
        <thead><tr>
          <th scope="col"><button data-sort="n">N°</button></th>
          <th scope="col">Joueuse</th>
          <th scope="col">Poste</th>
          <th scope="col"><button data-sort="forme">Forme</button></th>
          <th scope="col"><button data-sort="sleep">Sommeil</button></th>
          <th scope="col"><button data-sort="sore">Courbatures</button></th>
          <th scope="col"><button data-sort="acwr">Charge A/C</button></th>
          <th scope="col">7 jours</th>
          <th scope="col">En match</th>
        </tr></thead>
        <tbody id="squad-body"></tbody>
      </table></div>
    </section>`;
}

function updateSquad() {
  const { key, dir } = state.squadSort;
  const val = {
    n: (p) => p.n, forme: (p) => p.forme, sleep: (p) => p.wellness.sleepH,
    sore: (p) => p.wellness.soreness, acwr: (p) => p.wellness.acwr,
  }[key];
  document.querySelectorAll("[data-sort]").forEach((b) => {
    b.closest("th").setAttribute("aria-sort", b.dataset.sort === key ? (dir > 0 ? "ascending" : "descending") : "none");
  });
  const rows = [...M.PLAYERS].sort((a, b) => (val(a) - val(b)) * dir);
  keepFocus(() => {
    setHTML($("#squad-body"), rows.map((p) => {
      const w = p.wellness, fs = M.formeSeries(p);
      const st = state.snap.byN[p.n];
      const level = p.forme >= 75 ? "ok" : p.forme >= 60 ? "watch" : "out";
      return `<tr>
        <td class="num">${p.n}</td>
        <td><a class="who-cell" href="#/joueuse/${p.n}" data-focus="sq-${p.n}">${avatar(p.n, "home", 32)}<span><b>${esc(p.name)}${state.starred.has(p.n) ? ` <i class="star-mark">★</i>` : ""}</b><small>${p.starter ? "titulaire" : "banc"}</small></span></a></td>
        <td class="muted">${p.pos}</td>
        <td><span class="bar ${level}" style="--v:${p.forme}"><i></i></span> <b class="val">${p.forme}</b></td>
        <td class="${w.sleepH < 7 ? "hot" : ""}">${String(w.sleepH).replace(".", ",")} h</td>
        <td class="${w.soreness >= 4 ? "hot" : ""}">${w.soreness}/5</td>
        <td class="${w.acwr > 1.3 ? "hot" : ""}">${w.acwr.toFixed(2).replace(".", ",")}</td>
        <td>${sparkline({ history: fs.history.slice(-7), forecast: fs.forecast, yMin: 20, yMax: 100, threshold: 60, label: `Forme de la n°${p.n}, 7 jours passés et prévus` })}</td>
        <td>${st ? `<span class="chip ${STATUS[st.status].cls}">${pct(st.reserve)}</span>` : `<span class="muted">—</span>`}</td>
      </tr>`;
    }).join(""));
  });
}

// ---------------------------------------------------------------- dialogue « Pourquoi ? »
function openWhy(reco) {
  const tr = M.traceFor(reco);
  $("#why-body").innerHTML = `
    <header class="why-head">
      <h2 id="why-title">Pourquoi sortir la n°${reco.out.n} ?</h2>
      <p class="meta">Exécution ${esc(tr.id)} · ${tr.latency.replace(".", ",")} s · ${tr.cost.replace(".", ",")} €</p>
    </header>
    <ol class="steps">${tr.steps.map((s) => `
      <li><div class="step-head"><b>${esc(s.agent)}</b><span class="model">${esc(s.model)}</span></div>
        ${s.text ? `<p>${esc(s.text)}</p>` : ""}${s.code ? `<pre><code>${esc(s.code)}</code></pre>` : ""}</li>`).join("")}
    </ol>
    <p class="why-foot">${LIVE_API && reco.trace_url
      ? `<a href="${esc(reco.trace_url)}" target="_blank" rel="noopener">Ouvrir la trace dans Langfuse</a>`
      : `Données de démonstration : le lien vers la trace Langfuse s'affichera ici quand le backend renverra <code>trace_url</code>.`}</p>`;
  $("#why").showModal();
}

// ---------------------------------------------------------------- actions
function findReco(out) { return state.snap.recos.find((r) => r.out.n === Number(out)); }

function toast(text) {
  const el = document.createElement("p");
  el.className = "toast";
  el.textContent = text;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 4200);
}

async function decide(reco, decision) {
  const m = state.snap.minute;
  if (decision === "accept") {
    // Valider en revenant en arrière réécrit la suite du match : on oublie ce qui venait après.
    state.subs = state.subs.filter((s) => s.minute <= m && s.out !== reco.out.n && s.in !== reco.in.n);
    state.subs.push({ out: reco.out.n, in: reco.in.n, minute: m });
    state.decisions = state.decisions.filter((d) => d.minute <= m);
    toast(`Changement validé : la n°${reco.out.n} sort, la n°${reco.in.n} entre (${m}e).`);
  } else {
    state.snoozed.set(reco.out.n, { from: m, until: m + SNOOZE_MIN });
    toast(`Alerte sur la n°${reco.out.n} ignorée pendant ${SNOOZE_MIN} min.`);
  }
  state.decisions.push({ minute: m, out: reco.out.n, in: reco.in.n, decision });
  state.pinned = null;
  refresh(true);
  const res = await sendFeedback(reco, decision);
  if (!res.ok) toast("La décision n'a pas pu être envoyée au backend. Elle reste affichée ici.");
}

document.addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]");
  if (act) {
    const { act: a, out } = act.dataset;
    if (a === "accept" || a === "snooze") {
      // Le 2e clic d'un double-clic tomberait sur la carte suivante : on l'ignore.
      if (e.detail > 1 || performance.now() < decideLockUntil) return;
      const r = findReco(out);
      if (r) { decideLockUntil = performance.now() + LOCK_MS; decide(r, a); }
    } else if (a === "why") { const r = findReco(out); if (r) openWhy(r); }
    else if (a === "star") {
      const n = Number(act.dataset.n);
      state.starred.has(n) ? state.starred.delete(n) : state.starred.add(n);
      act.setAttribute("aria-pressed", String(state.starred.has(n)));
      act.textContent = state.starred.has(n) ? "★ Surveillée" : "☆ Surveiller";
    }
    return;
  }
  const tab = e.target.closest("[data-tab]");
  if (tab) {
    state.liveTab = tab.dataset.tab;
    document.querySelectorAll("[data-tab]").forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
    refresh(true);
    return;
  }
  const sort = e.target.closest("[data-sort]");
  if (sort) {
    const key = sort.dataset.sort;
    state.squadSort = { key, dir: state.squadSort.key === key ? -state.squadSort.dir : 1 };
    updateSquad();
  }
});

// Menu réglages (état des services)
const gear = $("#gear"), menu = $("#gear-menu");
function setMenu(open) { menu.hidden = !open; gear.setAttribute("aria-expanded", String(open)); }
gear.addEventListener("click", () => setMenu(menu.hidden));
document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !e.target.closest(".gear-wrap")) setMenu(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) { setMenu(false); gear.focus(); } });

$("#why-close").addEventListener("click", () => $("#why").close());
$("#play").addEventListener("click", () => {
  if (state.clock >= M.MATCH_MINUTES * 60) state.clock = 0;
  state.playing = !state.playing;
  renderReplayControls();
});
document.querySelectorAll("[data-speed]").forEach((b) => b.addEventListener("click", () => {
  state.speed = Number(b.dataset.speed);
  renderReplayControls();
}));
$("#seek").addEventListener("input", (e) => { state.clock = Number(e.target.value); renderClock(); refresh(); renderTop(); });
$("#seek").addEventListener("pointerdown", () => { seeking = true; });
document.addEventListener("pointerdown", (e) => { pointerHeld = !!e.target.closest("#view"); }, true);
for (const t of ["pointerup", "pointercancel"]) {
  window.addEventListener(t, () => { seeking = false; pointerHeld = false; });
}
document.querySelector(".skip").addEventListener("click", (e) => {
  e.preventDefault();
  $("#view").focus();
  $("#view").scrollIntoView();
});
$("#restart").addEventListener("click", () => {
  Object.assign(state, { clock: 0, subs: [], snoozed: new Map(), decisions: [], announced: new Set(), pinned: null });
  refresh(true);
  renderClock();
});

// Garde le focus clavier sur l'élément équivalent après un rafraîchissement.
function keepFocus(fn) {
  const a = document.activeElement;
  const key = a && a.dataset && (a.dataset.focus || (a.dataset.act && `${a.dataset.act}`) || (a.dataset.tab && `tab-${a.dataset.tab}`));
  fn();
  if (!key || document.contains(a)) return;
  const next = document.querySelector(`[data-focus="${key}"]`) || document.querySelector(`[data-act="${key}"]`)
    || document.querySelector(`[data-tab="${key.replace("tab-", "")}"]`);
  if (next) next.focus();
}

// ---------------------------------------------------------------- routage et boucle
function parseRoute() {
  if (location.hash && !location.hash.startsWith("#/")) return state.route;
  const [v, arg] = location.hash.replace(/^#\/?/, "").split("/");
  if (v === "joueuse" && arg) {
    let raw = arg;
    try { raw = decodeURIComponent(arg); } catch { /* garde le segment tel quel */ }
    return { view: "player", n: Number(arg), raw };
  }
  if (v === "effectif") return { view: "squad" };
  return { view: "match" };
}

function mount() {
  state.route = parseRoute();
  const r = state.route;
  document.querySelectorAll("[data-nav]").forEach((a) => {
    const on = a.dataset.nav === (r.view === "player" ? "squad" : r.view);
    on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  });
  state.pinned = null;
  state.hoverN = null;
  if (r.view === "player") mountPlayer(r.n, r.raw);
  else if (r.view === "squad") mountSquad();
  else mountMatch();
  refresh(true);
  drawPitch(true);
  $("#view").focus({ preventScroll: true });
}

function refresh(force = false) {
  const m = minuteNow();
  if (!force && (m === state.minute || pointerHeld)) return;
  state.minute = m;
  state.snap = snapshot(m);
  renderTop();
  renderMarks();
  const key = (r) => `${r.out.n}:${r.in.n}`;
  const fresh = state.snap.recos.filter((r) => !state.announced.has(key(r)));
  fresh.forEach((r) => state.announced.add(key(r)));
  if (fresh.length) {
    const r = fresh[0];
    const more = fresh.length > 1 ? ` ${fresh.length - 1} autre${fresh.length > 2 ? "s" : ""} alerte${fresh.length > 2 ? "s" : ""}.` : "";
    $("#announce").textContent = `Alerte : n°${r.out.n}, ${M.etaPhrase(r.eta).toLowerCase()}. Changement conseillé avec la n°${r.in.n}.${more}`;
  }
  const v = state.route.view;
  if (v === "match") updateMatch();
  else if (v === "player") updatePlayer(state.route.n);
  else updateSquad();
}

let last = performance.now();
let lastDraw = 0;
let lastFrame = 0;
function step(now) {
  const dt = Math.min(0.25, Math.max(0, now - last) / 1000);
  last = now;
  if (state.playing) {
    state.clock = Math.min(state.clock + dt * state.speed, M.MATCH_MINUTES * 60);
    if (state.clock >= M.MATCH_MINUTES * 60) { state.playing = false; renderReplayControls(); }
    refresh();
  }
  if (now - lastDraw > 30) { lastDraw = now; drawPitch(); renderClock(); if (state.snap) renderTop(); }
}
function frame(now) {
  lastFrame = performance.now();
  step(now);
  requestAnimationFrame(frame);
}
// Relais quand le navigateur suspend requestAnimationFrame (vue intégrée, onglet en arrière-plan).
setInterval(() => { if (performance.now() - lastFrame > 200) step(performance.now()); }, 40);

async function services() {
  const res = await checkServices();
  $("#services").innerHTML = res.map((s) => `<li class="${s.ok ? "up" : "down"}"><i></i>${s.label}<span>${s.ok ? "joignable" : "injoignable"}</span></li>`).join("");
  const allUp = res.every((s) => s.ok);
  const sys = $("#sys");
  let cls = "ok", text = "Système opérationnel";
  if (!allUp && !LIVE_API) { cls = "demo"; text = "Données de démo"; }
  else if (!allUp) { cls = "down"; text = "Service dégradé"; }
  sys.className = `sys ${cls}`;
  $("span", sys).textContent = text;
  $(".dot-ok", gear).className = `dot-ok ${cls}`;
  $("#mode-note").textContent = LIVE_API
    ? "Les décisions du staff sont envoyées au backend."
    : "Interface sur données simulées. Ajoutez ?api à l'adresse pour envoyer les décisions au backend.";
}

M.useRealMatch(await loadMatch());
$("#seek").max = M.MATCH_MINUTES * 60;
window.addEventListener("hashchange", mount);
mount();
renderReplayControls();
renderClock();
services();
requestAnimationFrame(frame);
