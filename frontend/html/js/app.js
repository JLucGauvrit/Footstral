import * as M from "./mock.js";
import { seriesChart, sparkline, bindChartHover } from "./charts.js";
import { pitchSVG, lineupSVG } from "./pitch.js";
import { avatar } from "./avatar.js";
import {
  sendFeedback, sendLineupFeedback, checkServices, fetchDistanceForecast,
  setTimestralCheckpoint, timestralCheckpoint, LIVE_API, runLoadGuard, getPlan, decidePlan, getBacktest,
} from "./api.js";
import * as LG from "./loadguard.js";
import { loadMatch, realMatch } from "./match.js";
import { mountSoccerMonCardio } from "./cardio.js";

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
  pinned: null,            // n° du joueur affiché sur la carte de changement
  hoverN: null,            // joueur survolé sur le terrain
  decisions: [],           // { minute, out, in, decision }
  starred: new Set([32]),
  announced: new Set(),
  route: { view: "match" },
  xiView: "proposed",      // composition affichée avant match : agent, proposée ou actuelle
  xiDecision: null,        // "accept" | "keep" : choix du staff sur la proposition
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
    <span class="team-wrap"><img class="club-crest" src="img/fulham.svg" alt="" width="17" height="22"><span class="team">${M.TEAMS.home.short}</span></span>
    <span class="goals">${sc.home}<i>:</i>${sc.away}</span>
    <span class="team-wrap"><span class="team team-away">${M.TEAMS.away.short}</span><i class="kit-pip away" aria-hidden="true"></i></span>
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
  range.setAttribute("aria-valuetext", `${mm} min ${ss} s`);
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
  const key = JSON.stringify([state.subs, state.decisions.length, M.startingXI()]);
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
function subCard(p, kind, value) {
  return `
    <a class="sub-card ${kind}" href="#/joueuse/${p.n}">
      <div class="sub-card-top">
        <span class="sub-dir">${kind === "out" ? "Sort" : "Entre"}</span>
        <b class="sub-metric">${value.text}</b>
      </div>
      <div class="sub-card-who">
        ${avatar(p.n, kind, 34)}
        <span class="sub-who"><b>${esc(p.name)}</b><small>n°${p.n} · ${esc(p.pos)}</small></span>
      </div>
      <span class="bar ${kind}" style="--v:${Math.round(value.v)}"><i></i></span>
    </a>`;
}

function boardHTML(recos) {
  const done = state.subs.filter((x) => x.minute <= state.snap.minute).length;
  if (!recos.length) {
    const outfield = state.snap.states.filter((s) => s.player.pos !== "GB");
    const tired = outfield.filter((s) => s.status === "out");
    const status = tired.length
      ? `${tired.length} à bout · ${done >= M.MAX_SUBS ? "quota atteint" : "aucun relais"}`
      : "Aucun changement conseillé";
    return `
      <section class="panel board calm compact" aria-label="Changements conseillés">
        <h2>Changements</h2>
        <span class="meta">${status} · ${done}/${M.MAX_SUBS}</span>
      </section>`;
  }
  const r = recos.find((x) => x.out.n === state.pinned) || recos[0];
  state.pinned = r.out.n;
  const delta = Math.round(r.in.forme - r.reserve);
  const picks = recos.length > 1
    ? `<div class="board-picks" role="group" aria-label="Alertes en attente">${recos.map((x) =>
      `<button type="button" class="pick-btn" data-act="pin" data-out="${x.out.n}" aria-pressed="${x.out.n === r.out.n}">#${x.out.n}</button>`).join("")}</div>`
    : "";
  return `
    <section class="panel board alert" aria-label="Changement conseillé">
      <header class="panel-head">
        <h2>Changement conseillé <span class="board-min">${r.minute}'</span></h2>
        ${picks}
      </header>
      <div class="sub-pair">
        ${subCard(r.out, "out", { text: `${r.reserve} %`, v: r.reserve })}
        <div class="sub-mid" aria-hidden="true"><span class="sub-arrow">→</span>${delta > 0 ? `<span class="sub-delta">+${delta}</span>` : ""}</div>
        ${subCard(r.in, "in", { text: `${r.in.forme}/100`, v: r.in.forme })}
      </div>
      <p class="board-eta">${M.etaPhrase(r.eta, { html: true })}${r.trend ? ` <span class="board-sep">·</span> <span class="range">${esc(r.trend)} pts / 10 min</span>` : ""}</p>
      <div class="board-actions">
        <button class="btn go" data-act="accept" data-out="${r.out.n}">Valider</button>
        <button class="btn ghost" data-act="snooze" data-out="${r.out.n}">Ignorer ${SNOOZE_MIN} min</button>
        <button class="btn link" data-act="why" data-out="${r.out.n}">Détails</button>
      </div>
    </section>`;
}

function decisionsLine() {
  const d = state.decisions;
  if (!d.length) return "";
  const agreed = d.filter((x) => x.decision === "accept").length;
  return `${d.length} décision${d.length > 1 ? "s" : ""} · ${agreed} validée${agreed > 1 ? "s" : ""}`;
}

// ---------------------------------------------------------------- vue match
function mountMatch() {
  $("#view").innerHTML = `
    <div class="match-grid">
      <section class="panel pitch-panel">
        <header class="panel-head">
          <h2>Terrain · 4-3-3</h2><span id="match-meta" class="meta"></span>
          <label class="meta timestral-model">Modèle Timestral
            <select id="timestral-checkpoint">
              <option value="28M">28M</option>
              <option value="123M">123M</option>
              <option value="209M">209M</option>
            </select>
          </label>
        </header>
        <div id="pitch" class="pitch-box"></div>
        <p class="legend">
          <span><i class="sw ok"></i>Correcte</span>
          <span><i class="sw watch"></i>Vigilance</span>
          <span><i class="sw out"></i>Critique</span>
          <span><i class="sw opp"></i>Adversaire</span>
        </p>
      </section>
      <div class="side">
        <div id="board"></div>
        <section class="panel reserve-panel">
          <header class="panel-head"><h2>Réserve · 11 sur le terrain</h2><span class="meta">Seuil ${M.THRESHOLD} %</span></header>
          <ol id="squad" class="res-list match-list"></ol>
          <p id="decisions" class="panel-foot" hidden></p>
        </section>
      </div>
    </div>`;
  const checkpoint = $("#timestral-checkpoint");
  checkpoint.value = timestralCheckpoint;
  checkpoint.addEventListener("change", () => setTimestralCheckpoint(checkpoint.value));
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
    if (n !== state.hoverN) {
      state.hoverN = n;
      drawPitch(true);
      syncListHover("#squad", "row-", n, true);
    }
  });
  pitch.addEventListener("pointerleave", () => {
    state.hoverN = null;
    pitch.classList.remove("hovering");
    drawPitch(true);
    syncListHover("#squad", "row-", null);
  });
  const squad = $("#squad");
  squad.addEventListener("pointerover", (e) => {
    const row = e.target.closest(".res-row[data-focus^='row-']");
    const n = row ? Number(row.dataset.focus.slice(4)) : null;
    if (n !== state.hoverN) {
      state.hoverN = n;
      drawPitch(true);
      syncListHover("#squad", "row-", n, false);
    }
  });
  squad.addEventListener("pointerleave", () => {
    state.hoverN = null;
    drawPitch(true);
    syncListHover("#squad", "row-", null);
  });
  // pointerdown : le terrain est redessiné en continu, un « click » perdrait sa cible.
  pitch.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const n = nearest(e);
    if (n !== null) location.hash = `#/joueuse/${n}`;
  });
}

// Halo et étiquette uniquement sur le joueur que la souris survole.
function syncListHover(listSel, prefix, n, scroll = false) {
  const list = $(listSel);
  if (!list) return;
  list.querySelectorAll(".res-row.is-hovered").forEach((el) => el.classList.remove("is-hovered"));
  if (n == null) return;
  const target = list.querySelector(`.res-row[data-focus="${prefix}${n}"]`);
  if (!target) return;
  target.classList.add("is-hovered");
  if (scroll) {
    const lr = list.getBoundingClientRect(), tr = target.getBoundingClientRect();
    if (tr.top < lr.top || tr.bottom > lr.bottom) target.scrollIntoView({ block: "nearest" });
  }
}

function focusPlayer() {
  return state.hoverN && state.snap.byN[state.hoverN] ? state.hoverN : null;
}

function updateMatch() {
  const snap = state.snap;
  const done = state.subs.filter((x) => x.minute <= snap.minute).length;
  keepFocus(() => {
    const meta = $("#match-meta");
    if (meta) meta.textContent = `${done}/${M.MAX_SUBS} changements · ${realMatch() ? "Match suivi" : "Simulation"}`;
    setHTML($("#board"), boardHTML(snap.recos));
    const rank = { out: 0, watch: 1, ok: 2 };
    const rows = [...snap.states].sort((a, b) => rank[a.status] - rank[b.status] || a.reserve - b.reserve);
    setHTML($("#squad"), rows.map((s) => {
      const kit = s.player.n === state.pinned && snap.recos.length ? "out" : "home";
      const eta = s.status === "ok" ? "" : M.formatEta(s.eta).main;
      return `<li>
        <a class="res-row ${s.status}" href="#/joueuse/${s.player.n}" data-focus="row-${s.player.n}">
          <span class="res-num">${s.player.n}</span>
          ${avatar(s.player.n, kit, 30)}
          <span class="who"><b>${esc(s.player.name)}</b><small>${s.player.pos}${s.entered ? ` · entrée ${s.entered}'` : ""}${state.starred.has(s.player.n) ? " · ★" : ""}</small></span>
          <span class="meter"><span class="bar ${s.status}" style="--v:${Math.round(s.reserve)}"><i></i></span>${eta ? `<small>${esc(eta)}</small>` : ""}</span>
          <span class="val">${pct(s.reserve)}</span>
        </a></li>`;
    }).join(""));
    const dec = $("#decisions");
    if (dec) {
      const line = decisionsLine();
      dec.hidden = !line;
      if (line) setHTML(dec, line);
    }
    syncListHover("#squad", "row-", state.hoverN, false);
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
  if (!p) { $("#view").innerHTML = `<section class="panel"><p class="empty">Aucun joueur n°${esc(raw)}. <a href="#/effectif">Voir l'effectif</a>.</p></section>`; return; }
  const fs = M.formeSeries(p);
  const formeOpts = {
    width: 520, height: 190, xMin: -13, xMax: 7, yMin: 20, yMax: 100,
    history: fs.history, forecast: fs.forecast, nowX: 0, nowLabel: "Ce matin",
    yTicks: [40, 60, 80, 100], xTicks: [-13, -7, 0, 7],
    xFmt: (x) => (x === 0 ? "J" : x > 0 ? `J+${x}` : `J${x}`),
    unit: "/100",
    label: `Forme du matin sur 14 jours et prévision à 7 jours pour la n°${n}`,
  };
  const formeChart = seriesChart(formeOpts);
  $("#view").innerHTML = `
    <div class="player">
      <header class="panel player-head">
        <a class="back" href="#/match">← Direct</a>
        ${avatar(p.n, "home", 64)}
        <div class="id">
          <h1>${esc(p.name)} <span class="shirt">n°${p.n}</span></h1>
          <p>${esc(M.POS_LABEL[p.pos])} · ${p.pos} · réf. ${p.code} · ${p.starter ? "titulaire" : "remplaçant"}</p>
        </div>
        <div id="player-status" class="head-status"></div>
        <button class="btn ghost star" data-act="star" data-n="${p.n}" aria-pressed="${state.starred.has(p.n)}">${state.starred.has(p.n) ? "★ Surveillé" : "☆ Surveiller"}</button>
      </header>
      <div class="player-grid">
        <section class="panel live">
          <header class="panel-head"><h2 id="live-title">Pendant le match</h2>
            <div class="tabs" role="tablist" aria-label="Indicateur affiché">
              <button role="tab" data-tab="reserve" aria-selected="${state.liveTab === "reserve"}">Réserve</button>
              <button role="tab" data-tab="hr" aria-selected="${state.liveTab === "hr"}">Cardio SoccerMon</button>
              <button role="tab" data-tab="distance" aria-selected="${state.liveTab === "distance"}">Distance</button>
            </div></header>
          <div id="live-chart" class="chart-box"></div>
          <p id="live-caption" class="caption"></p>
          <div id="live-cardio" hidden></div>
        </section>
        <aside class="side" id="player-side"></aside>
        <section class="panel morning">
          <header class="panel-head"><h2>Forme ce matin</h2><span class="meta">Questionnaire et charge · prévision 7 jours</span></header>
          <div class="morning-grid">
            <div class="forme-score"><span class="big">${p.forme}</span><small>/100</small></div>
            <ul class="factors">${M.wellnessFactors(p).map((f) => `
              <li class="${f.flag ? "flag" : ""}"><span>${f.label}</span><b>${f.value}</b>${f.flag ? `<em>pèse</em>` : ""}</li>`).join("")}</ul>
            <div id="morning-chart" class="chart-box small">${formeChart}</div>
          </div>
        </section>
      </div>
    </div>`;
}

// Prévision Timestral de distance (backend) : une requête à la fois, seule la dernière demandée compte.
const dist = { want: null, key: null, data: null, error: null, busy: false };

function requestDistance(slot, asOfS) {
  const checkpoint = timestralCheckpoint;
  const key = `${slot}:${asOfS}:${checkpoint}`;
  dist.want = { slot, asOfS, checkpoint, key };
  pumpDistance();
  return key;
}

async function pumpDistance() {
  if (dist.busy || !dist.want || dist.want.key === dist.key) return;
  const { slot, asOfS, checkpoint, key } = dist.want;
  dist.busy = true;
  try {
    dist.data = await fetchDistanceForecast(slot, asOfS, checkpoint);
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
  const fresh = dist.key === requestDistance(slot, asOfS);
  const d = dist.data?.slot === slot && dist.data?.checkpoint === timestralCheckpoint ? dist.data : null;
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
    const showCardio = state.liveTab === "hr";
    const cardio = $("#live-cardio");
    $("#live-title").textContent = showCardio ? "Replay capteur" : "Pendant le match";
    $("#live-chart").hidden = showCardio;
    $("#live-caption").hidden = showCardio;
    cardio.hidden = !showCardio;
    if (showCardio) {
      if (!cardio.querySelector("form")) mountSoccerMonCardio(cardio);
    } else if (entered === null || end === null) {
      setHTML($("#live-chart"), `<p class="empty">Pas encore entrée en jeu.</p>`);
      $("#live-caption").textContent = "";
    } else if (state.liveTab === "distance") {
      renderDistance(n, st, end, sub);
    } else {
      const hist = [];
      for (let m = entered; m <= end; m++) hist.push({ x: m, y: M.reserveAt(p, m - entered) });
      const fc = st ? M.forecastFrom(hist.map((h) => h.y), M.HORIZON)
        .points.map((q) => ({ x: end + q.h, q10: q.q10, q50: q.q50, q90: q.q90 })) : [];
      let crossing = null;
      if (st && st.eta.mid) {
        const q = fc.find((f) => f.x === end + st.eta.mid);
        if (q) crossing = { x: q.x, y: M.THRESHOLD, label: `~${st.eta.mid} min` };
      }
      const liveOpts = {
        width: 640, height: 250, xMin: 0, xMax: Math.max(M.MATCH_MINUTES, end + M.HORIZON),
        yMin: 0, yMax: 100,
        history: hist, forecast: fc, nowX: st ? end : null,
        threshold: M.THRESHOLD, thresholdLabel: `Seuil ${M.THRESHOLD} %`,
        crossing,
        yTicks: [0, 25, 50, 75, 100],
        xTicks: [0, 15, 30, 45, 60, 75, 90, 105],
        xFmt: (x) => `${x}'`,
        unit: " %",
        label: `Réserve de la n°${n} et prévision simulée`,
      };
      const liveBox = $("#live-chart");
      setHTML(liveBox, seriesChart(liveOpts));
      bindChartHover(liveBox, liveOpts);
      if (!st) $("#live-caption").textContent = `Sortie à la ${sub.minute}e.`;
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
    <div class="squad-grid">
      <section class="panel squad-main">
        <header class="panel-head"><h2>Effectif · avant match</h2><span class="meta">Forme du matin (questionnaire + charge) et prévision Timestral à 7 jours</span></header>
        <div class="table-wrap"><table class="squad-table">
          <thead><tr>
            <th scope="col"><button data-sort="n">N°</button></th>
            <th scope="col">Joueur</th>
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
      </section>
      <div class="squad-side">
        <section class="panel" aria-labelledby="squad-cardio-title">
          <header class="panel-head"><h2 id="squad-cardio-title">BPM prévus à 5 minutes</h2></header>
          <div id="squad-cardio"></div>
        </section>
        <aside id="squad-stats" class="squad-side" aria-label="Statistiques collectives"></aside>
      </div>
    </div>`;
  mountSoccerMonCardio($("#squad-cardio"));
}

function squadStatsHTML() {
  const players = M.PLAYERS;
  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const avgForme = Math.round(avg(players.map((p) => p.forme)));
  const starters = players.filter((p) => p.starter);
  const bench = players.filter((p) => !p.starter);
  const avgStart = Math.round(avg(starters.map((p) => p.forme)));
  const avgBench = Math.round(avg(bench.map((p) => p.forme)));

  const okN = players.filter((p) => p.forme >= 75).length;
  const watchN = players.filter((p) => p.forme >= 60 && p.forme < 75).length;
  const outN = players.filter((p) => p.forme < 60).length;

  const avgSleep = avg(players.map((p) => p.wellness.sleepH)).toFixed(1).replace(".", ",");
  const lowSleep = players.filter((p) => p.wellness.sleepH < 7).length;
  const highSore = players.filter((p) => p.wellness.soreness >= 4).length;
  const highAcwr = players.filter((p) => p.wellness.acwr > 1.3).length;

  const lines = [
    { key: "G", label: "Gardiens" },
    { key: "D", label: "Défense" },
    { key: "M", label: "Milieu" },
    { key: "A", label: "Attaque" },
  ].map((l) => {
    const grp = players.filter((p) => p.line === l.key);
    const f = Math.round(avg(grp.map((p) => p.forme)));
    const onPitch = grp.map((p) => state.snap.byN[p.n]).filter(Boolean);
    const res = onPitch.length ? Math.round(avg(onPitch.map((s) => s.reserve))) : null;
    const cls = (res ?? f) >= 75 ? "ok" : (res ?? f) >= 60 ? "watch" : "out";
    return `<li>
      <span class="line-name">${l.label}</span>
      <span class="bar ${cls}" style="--v:${res ?? f}"><i></i></span>
      <span class="line-vals"><b>${f}</b>${res !== null ? ` <small>· ${res}%</small>` : ""}</span>
    </li>`;
  }).join("");

  const flagged = [...players]
    .map((p) => ({ p, flags: M.wellnessFactors(p).filter((f) => f.flag) }))
    .sort((a, b) => b.flags.length - a.flags.length || a.p.forme - b.p.forme)
    .slice(0, 3);

  const doneSubs = state.subs.filter((s) => s.minute <= state.snap.minute);
  const usedIn = new Set(doneSubs.map((s) => s.in));
  const availBench = bench
    .filter((p) => !usedIn.has(p.n) && p.pos !== "GB")
    .sort((a, b) => b.forme - a.forme)
    .slice(0, 3);

  return `
    <section class="panel">
      <header class="panel-head"><h2>Synthèse groupe</h2><span class="meta">${players.length} joueurs</span></header>
      <div class="kpi-row">
        <div class="kpi">
          <span class="kpi-label">Forme moyenne</span>
          <strong class="kpi-val ${avgForme >= 75 ? "ok" : avgForme >= 60 ? "watch" : "out"}">${avgForme}<span>/100</span></strong>
          <small class="kpi-sub">XI : ${avgStart} · Banc : ${avgBench}</small>
        </div>
        <div class="kpi">
          <span class="kpi-label">Sommeil moyen</span>
          <strong class="kpi-val">${avgSleep}<span> h</span></strong>
          <small class="kpi-sub ${lowSleep ? "hot" : ""}">${lowSleep} sous 7 h</small>
        </div>
      </div>
      <div class="dist-bar" aria-label="Répartition forme : ${okN} prêts, ${watchN} à surveiller, ${outN} diminués">
        <span class="dist-ok" style="flex:${okN}"></span>
        <span class="dist-watch" style="flex:${watchN}"></span>
        <span class="dist-out" style="flex:${outN}"></span>
      </div>
      <p class="dist-legend">
        <span><i class="sw ok"></i>${okN} prêts</span>
        <span><i class="sw watch"></i>${watchN} vigilance</span>
        <span><i class="sw out"></i>${outN} entamés</span>
      </p>
      <div class="stat-alerts">
        <span>Courbatures ≥ 4/5 : <b class="${highSore ? "hot" : ""}">${highSore}</b></span>
        <span>Charge A/C &gt; 1,3 : <b class="${highAcwr ? "hot" : ""}">${highAcwr}</b></span>
      </div>
    </section>

    <section class="panel">
      <header class="panel-head"><h2>Par ligne</h2><span class="meta">Forme matin · réserve live</span></header>
      <ul class="line-list">${lines}</ul>
    </section>

    <section class="panel">
      <header class="panel-head"><h2>Vigilance &amp; banc</h2><span class="meta">${doneSubs.length}/${M.MAX_SUBS} changements</span></header>
      <p class="mini-title">Signaux avant match</p>
      <ul class="mini-list">${flagged.map(({ p, flags }) => `
        <li><a href="#/joueuse/${p.n}" data-focus="sq-f-${p.n}">
          <span class="mini-num">n°${p.n}</span>
          <span class="mini-who"><b>${esc(p.name)}</b><small>${flags.length ? flags.map((f) => f.label.toLowerCase()).slice(0, 2).join(" · ") : "forme basse"}</small></span>
          <span class="chip ${p.forme < 60 ? "out" : "watch"}">${p.forme}</span>
        </a></li>`).join("")}</ul>
      <p class="mini-title">Relais frais disponibles</p>
      <ul class="mini-list">${availBench.length ? availBench.map((p) => `
        <li><a href="#/joueuse/${p.n}" data-focus="sq-b-${p.n}">
          <span class="mini-num">n°${p.n}</span>
          <span class="mini-who"><b>${esc(p.name)}</b><small>${p.pos} · A/C ${p.wellness.acwr.toFixed(2).replace(".", ",")}</small></span>
          <span class="chip ok">${p.forme}</span>
        </a></li>`).join("") : `<li class="muted" style="padding:4px 0">Plus de joueur de champ disponible.</li>`}</ul>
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
        <td class="mono ${w.sleepH < 7 ? "hot" : ""}">${String(w.sleepH).replace(".", ",")} h</td>
        <td class="mono ${w.soreness >= 4 ? "hot" : ""}">${w.soreness}/5</td>
        <td class="mono ${w.acwr > 1.3 ? "hot" : ""}">${w.acwr.toFixed(2).replace(".", ",")}</td>
        <td>${sparkline({ history: fs.history.slice(-7), forecast: fs.forecast, yMin: 20, yMax: 100, threshold: 60, label: `Forme de la n°${p.n}, 7 jours passés et prévus` })}</td>
        <td>${st ? `<span class="chip ${STATUS[st.status].cls}">${pct(st.reserve)}</span>` : `<span class="muted">—</span>`}</td>
      </tr>`;
    }).join(""));
    setHTML($("#squad-stats"), squadStatsHTML());
  });
}

// ---------------------------------------------------------------- vue avant match
const LINE_NAME = { G: "Gardiens", D: "Défenseurs", M: "Milieux", A: "Attaquants" };
const RISK_TEXT = { high: "risque de blessure élevé", medium: "risque modéré", low: "" };
const formeLevel = (f) => (f >= 75 ? "ok" : f >= 60 ? "watch" : "out");
const plural = (n, w) => `${n} ${w}${n > 1 ? "s" : ""}`;

function mountPrematch() {
  $("#view").innerHTML = `
    <div class="match-grid prematch">
      <section class="panel pitch-panel">
        <header class="panel-head"><h2>Composition · 4-3-3</h2>
          <div class="tabs" role="tablist" aria-label="Composition affichée">
            <button role="tab" id="xi-tab-agent" aria-controls="lineup" data-xiview="agent" hidden>Agent</button>
            <button role="tab" id="xi-tab-proposed" aria-controls="lineup" data-xiview="proposed">Proposée</button>
            <button role="tab" id="xi-tab-current" aria-controls="lineup" data-xiview="current">Actuelle</button>
          </div></header>
        <div id="lineup" class="pitch-box" role="tabpanel"></div>
        <p class="legend" id="xi-legend"></p>
      </section>
      <div class="side">
        <section class="panel board lg" aria-labelledby="lg-title">
          <header class="panel-head"><h2 id="lg-title" tabindex="-1">Agent Load Guard</h2><span class="meta">Mistral · Timestral · ClickHouse</span></header>
          <form id="lg-form" class="lg-form">
            <label for="lg-question">Question au staff</label>
            <div class="lg-ask">
              <input id="lg-question" type="text" maxlength="300" value="${esc(LG.DEFAULT_QUESTION)}" autocomplete="off">
              <button class="btn go" id="lg-run" type="submit">Lancer l'agent</button>
            </div>
          </form>
          <div id="lg-status" aria-live="polite"></div>
          <p id="lg-elapsed" class="lg-elapsed" aria-hidden="true" hidden></p>
          <div id="lg-result"></div>
          <div id="lg-decide" class="lg-decide" hidden>
            <label for="lg-comment">Commentaire (facultatif)</label>
            <input id="lg-comment" type="text" maxlength="300" autocomplete="off">
            <div class="board-actions">
              <button class="btn go" data-act="lg-approve">Approuver le plan</button>
              <button class="btn ghost" data-act="lg-reject">Rejeter</button>
            </div>
          </div>
        </section>
        <div id="xi-board"></div>
        <section class="panel reserve-panel">
          <header class="panel-head"><h2>Effectif · ${M.PLAYERS.length} joueurs</h2><span class="meta">Forme du matin · risque de blessure</span></header>
          <ol id="roster" class="res-list"></ol>
          <p class="panel-foot">Indice d'un joueur à un poste : ½ niveau habituel + ½ forme du jour − risque de blessure, réduit hors de son poste.</p>
        </section>
      </div>
    </div>`;
  const box = $("#lineup");
  const syncLineupHover = (n, scroll = false) => {
    box.querySelectorAll("g.pl.is-hovered").forEach((el) => el.classList.remove("is-hovered"));
    if (n != null) {
      const g = box.querySelector(`g.pl[data-n="${n}"]`);
      if (g) g.classList.add("is-hovered");
    }
    syncListHover("#roster", "ro-", n, scroll);
  };
  box.addEventListener("pointermove", (e) => {
    const g = e.target.closest("g[data-n]");
    const n = g ? Number(g.dataset.n) : null;
    if (n !== state.hoverN) { state.hoverN = n; syncLineupHover(n, true); }
  });
  box.addEventListener("pointerleave", () => {
    state.hoverN = null;
    syncLineupHover(null);
  });
  const roster = $("#roster");
  roster.addEventListener("pointerover", (e) => {
    const row = e.target.closest(".res-row[data-focus^='ro-']");
    const n = row ? Number(row.dataset.focus.slice(3)) : null;
    if (n !== state.hoverN) { state.hoverN = n; syncLineupHover(n, false); }
  });
  roster.addEventListener("pointerleave", () => {
    state.hoverN = null;
    syncLineupHover(null);
  });
  const open = (e) => {
    const g = e.target.closest("g[data-n]");
    if (g) location.hash = `#/joueuse/${g.dataset.n}`;
  };
  box.addEventListener("click", open);
  box.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(e); } });
  $(".prematch [role=tablist]").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const views = xiViews(), i = views.indexOf(state.xiView);
    state.xiView = views[(i + (e.key === "ArrowRight" ? 1 : views.length - 1)) % views.length];
    renderPrematch();
    $(`#xi-tab-${state.xiView}`).focus();
  });
  $("#lg-form").addEventListener("submit", (e) => { e.preventDefault(); runAgent(); });
  // « Au repos » garde son état ouvert/fermé quand le résultat est redessiné.
  $("#lg-result").addEventListener("toggle", (e) => {
    if (e.target.matches("details.lg-rest")) LG.lg.restOpen = e.target.open;
  }, true);
  if (!lgBacktestAsked) {
    lgBacktestAsked = true;
    getBacktest().then((r) => { if (r.ok && Array.isArray(r.data)) { LG.lg.backtest = r.data; renderLG(); } });
  }
}

// ---------------------------------------------------------------- Load Guard
let lgBacktestAsked = false;
let lgTimer = 0;
const hasPlan = () => Boolean(LG.lg.run);
const xiViews = () => (hasPlan() ? ["agent", "proposed", "current"] : ["proposed", "current"]);
const STATE_FR = { approved: "approuvé", rejected: "rejeté", pending: "en attente" };

/** Plan approuvé (ici, sur un autre poste ou avant un rechargement) : le direct démarre avec son onze. */
function applyApproved(announce) {
  const xi = LG.agentXI(LG.lg.run.plan.lineup);
  if (xi) {
    M.setStartingXI(xi);
    Object.assign(state, { subs: [], snoozed: new Map(), decisions: [], announced: new Set(), pinned: null, xiDecision: "accept" });
  }
  if (announce) {
    toast(xi ? "Plan approuvé : le match en direct démarre avec le onze de l'agent."
      : "Plan approuvé. Certains titulaires ne sont pas dans l'effectif affiché : la composition du direct ne change pas.");
  }
}

/** État du plan lu sur le serveur. 404 : le plan n'existe plus (base recréée, backend redémarré). */
function syncPlanState(res, id) {
  const { lg } = LG;
  if (lg.run?.plan_id !== id) return;
  if (res.status === 404) {
    Object.assign(lg, { run: null, state: null, status: "idle", decisionError: "" });
    toast("Le plan précédent n'existe plus sur le serveur. Relancez l'agent.");
  } else if (res.ok && res.data.state && res.data.state !== lg.state) {
    lg.state = res.data.state;
    if (lg.state === "approved") applyApproved(true);
  } else return;
  LG.save();
  refresh(true);
}

function renderLG() {
  const status = $("#lg-status");
  if (!status) return;
  const { lg } = LG;
  const running = lg.status === "running";
  const run = $("#lg-run");
  run.disabled = running;
  run.textContent = running ? "L'agent travaille…" : hasPlan() ? "Relancer l'agent" : "Lancer l'agent";
  $("#lg-question").disabled = running;
  setHTML(status, LG.statusHTML());
  renderLGClock();
  keepFocus(() => setHTML($("#lg-result"), LG.resultHTML()));
  const decide = $("#lg-decide");
  decide.hidden = !(hasPlan() && lg.state === "pending" && !running);
  decide.querySelectorAll("button, input").forEach((b) => { b.disabled = lg.deciding; });
}

// Le temps écoulé reste hors de la zone annoncée aux lecteurs d'écran : il change chaque seconde.
function renderLGClock() {
  const el = $("#lg-elapsed");
  if (!el) return;
  el.hidden = LG.lg.status !== "running";
  el.textContent = el.hidden ? "" : LG.elapsedText();
}

async function runAgent() {
  const { lg } = LG;
  if (lg.status === "running") return;
  const question = $("#lg-question")?.value.trim() || LG.DEFAULT_QUESTION;
  Object.assign(lg, { status: "running", startedAt: performance.now(), error: "", decisionError: "" });
  clearInterval(lgTimer);
  lgTimer = setInterval(renderLGClock, 1000);
  refresh(true);
  const res = await runLoadGuard(question);
  clearInterval(lgTimer);
  if (res.ok && res.data && res.data.plan_id && res.data.plan && Array.isArray(res.data.plan.lineup)) {
    Object.assign(lg, { status: "done", run: res.data, state: res.data.state || "pending" });
    LG.save();
    state.xiView = "agent";
    const comment = $("#lg-comment");
    if (comment) comment.value = "";
    toast("Plan de l'agent prêt : il attend votre décision.");
  } else {
    Object.assign(lg, { status: lg.run ? "done" : "error", error: res.error || "réponse inattendue du serveur" });
    if (lg.run) toast(`Nouveau run impossible (${lg.error}). Le plan précédent reste affiché.`);
  }
  refresh(true);
}

async function decideAgent(action) {
  const { lg } = LG;
  if (!hasPlan() || lg.status === "running" || lg.state !== "pending" || lg.deciding) return;
  lg.deciding = true;
  lg.decisionError = "";
  renderLG();
  const id = lg.run.plan_id;
  const res = await decidePlan(id, action, $("#lg-comment")?.value.trim() || "");
  lg.deciding = false;
  if (lg.run?.plan_id !== id) { refresh(true); return; }   // un autre plan est arrivé entre-temps
  if (res.ok) {
    lg.state = res.data.state || (action === "approve" ? "approved" : "rejected");
    const comment = $("#lg-comment");
    if (comment) comment.value = "";
    if (lg.state === "approved") applyApproved(true);
    else toast("Plan rejeté : rien n'est appliqué.");
  } else if (res.status === 409) {
    const cur = await getPlan(id);
    if (lg.run?.plan_id !== id) { refresh(true); return; }
    if (cur.ok && cur.data.state && cur.data.state !== lg.state) {
      lg.state = cur.data.state;
      if (lg.state === "approved") applyApproved(false);
    }
    lg.decisionError = `Ce plan a déjà été décidé (${STATE_FR[lg.state] || lg.state}) : une décision est définitive.`;
  } else if (res.status === 404) {
    syncPlanState(res, id);
    return;
  } else {
    lg.decisionError = `La décision n'a pas été enregistrée (${res.error}). Réessayez.`;
  }
  LG.save();
  refresh(true);
  if (!document.activeElement || document.activeElement === document.body) $("#lg-title")?.focus();
}

function renderPrematch() {
  const box = $("#lineup");
  if (!box) return;
  const prop = M.proposeXI();
  const changedSlots = new Set(prop.changes.map((c) => c.slot));
  if (!xiViews().includes(state.xiView)) state.xiView = "proposed";
  const agentView = state.xiView === "agent";
  const shown = state.xiView === "current" ? prop.current : prop.proposed;
  document.querySelectorAll("[data-xiview]").forEach((t) => {
    const on = t.dataset.xiview === state.xiView;
    t.hidden = !xiViews().includes(t.dataset.xiview);
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
  });
  box.setAttribute("aria-labelledby", `xi-tab-${state.xiView}`);
  setHTML($("#xi-legend"), agentView
    ? `<span><i class="sw ok"></i>Risque vert · 90 min max</span><span><i class="sw watch"></i>Orange · 70 min max</span>
       <span><i class="sw out"></i>Rouge · repos</span><span>Anneau : minutes prévues sur 90</span>`
    : `<span><i class="sw ok"></i>Forme ≥ 75</span><span><i class="sw watch"></i>60 à 74</span>
       <span><i class="sw out"></i>Sous 60</span><span><i class="sw changed"></i>Poste changé par la proposition</span>`);
  renderLG();

  setHTML(box, agentView ? lineupSVG(LG.pitchPlayers(LG.lg.run.plan.lineup)) : lineupSVG(shown.map((n, i) => {
    const p = M.byN[n], slot = M.FORMATION[i];
    const off = p.pos !== slot.pos ? ` (${p.pos})` : "";
    return {
      n, x: slot.slot[0], y: slot.slot[1], forme: p.forme, level: formeLevel(p.forme),
      changed: changedSlots.has(i),
      label: `${slot.pos}${off} · ${p.forme}`,
      aria: `${p.name}, ${M.POS_LABEL[slot.pos]}, forme ${p.forme}`,
    };
  })));

  // Carte de proposition
  let board;
  if (prop.changes.length) {
    board = `
      <section class="panel board proposal" aria-label="Composition conseillée">
        <header class="panel-head">
          <h2 id="xi-title" tabindex="-1">Composition conseillée</h2>
          <span class="board-count">${plural(prop.changes.length, "changement")}</span>
        </header>
        <p class="xi-index">Indice d'équipe <strong>${prop.index.current} → ${prop.index.proposed}</strong></p>
        <ul class="xi-changes">${prop.changes.map((c) => `
          <li>
            <div class="xi-change">
              <span class="xi-pos" title="${esc(M.POS_LABEL[c.pos])}">${c.pos}</span>
              <a class="xi-who out" href="#/joueuse/${c.out.n}">${avatar(c.out.n, "out", 30)}<span><b>${esc(c.out.name)}</b><small>Forme ${c.out.forme}</small></span></a>
              <span class="xi-arrow" aria-hidden="true">→</span><span class="sr">remplacé par</span>
              <a class="xi-who in" href="#/joueuse/${c.in.n}">${avatar(c.in.n, "in", 30)}<span><b>${esc(c.in.name)}</b><small>Forme ${c.in.forme}</small></span></a>
              <span class="xi-gain" title="Gain d'indice">${c.gain >= 0 ? "+" : "−"}${Math.abs(c.gain)}</span>
            </div>
            <p class="xi-why">${c.why.length ? `${esc(c.out.name)} : ${esc(c.why.join(", "))}.` : `${esc(c.in.name)} apporte plus à ce poste.`}${c.fit < 1 ? ` ${esc(c.in.name)} joue hors de son poste habituel (${c.in.pos}).` : ""}${c.moves.map((m) => ` ${esc(m.player.name)} passe de ${m.from} à ${m.to}.`).join("")}</p>
          </li>`).join("")}
        </ul>
        ${state.xiDecision === "keep" ? `<p class="board-note">Vous avez gardé la composition actuelle. La proposition reste disponible.</p>` : ""}
        <div class="board-actions">
          <button class="btn go" data-act="xi-accept">Valider la composition</button>
          <button class="btn ghost" data-act="xi-keep">Garder l'actuelle</button>
        </div>
      </section>`;
  } else {
    const changed = M.startingXI().some((n, i) => n !== M.DEFAULT_XI[i]);
    board = `
      <section class="panel board calm" aria-label="Composition">
        <header class="panel-head"><h2 id="xi-title" tabindex="-1">Composition</h2><span class="meta">Indice d'équipe ${prop.index.current}</span></header>
        <p class="board-note">${state.xiDecision === "accept"
          ? "Composition validée. Le match en direct démarre avec ce onze ; aucun autre changement n'est conseillé."
          : "La composition actuelle est déjà la meilleure option du jour."}</p>
        ${changed ? `<div class="board-actions"><button class="btn link" data-act="xi-reset">Revenir à la composition d'origine</button></div>` : ""}
      </section>`;
  }
  keepFocus(() => setHTML($("#xi-board"), board));

  // Effectif complet, par ligne
  const agentNs = agentView ? LG.agentPitch(LG.lg.run.plan.lineup).filter((s) => s.p).map((s) => s.p.n) : null;
  const inProp = new Set(agentNs || prop.proposed), inCur = new Set(prop.current);
  const rows = ["G", "D", "M", "A"].map((line) => {
    const ps = M.PLAYERS.filter((p) => p.line === line)
      .sort((a, b) => (inProp.has(b.n) - inProp.has(a.n)) || b.forme - a.forme);
    return `<li class="res-group">${LINE_NAME[line]}</li>` + ps.map((p) => {
      const entering = inProp.has(p.n) && !inCur.has(p.n), leaving = inCur.has(p.n) && !inProp.has(p.n);
      const chip = entering ? `<span class="chip ok">Entre</span>` : leaving ? `<span class="chip out">Sort</span>`
        : inProp.has(p.n) ? `<span class="chip ok">Titulaire</span>` : `<span class="chip">Banc</span>`;
      const risk = M.injuryRisk(p).level;
      const lvl = formeLevel(p.forme);
      return `<li>
        <a class="res-row ${lvl}" href="#/joueuse/${p.n}" data-focus="ro-${p.n}">
          ${avatar(p.n, entering ? "in" : leaving ? "out" : "home", 34)}
          <span class="who"><b>${esc(p.name)}</b><small>${p.pos} · niveau ${p.niveau}</small></span>
          <span class="meter"><span class="bar ${lvl}" style="--v:${p.forme}"><i></i></span>${RISK_TEXT[risk] ? `<small class="risk ${risk}">${RISK_TEXT[risk]}</small>` : ""}</span>
          <span class="val">${p.forme}</span>
          ${chip}
        </a></li>`;
    }).join("");
  }).join("");
  keepFocus(() => {
    setHTML($("#roster"), rows);
    syncListHover("#roster", "ro-", state.hoverN, false);
  });
}

async function decideXI(decision) {
  const prop = M.proposeXI();
  if (decision === "accept" || decision === "reset") {
    M.setStartingXI(decision === "accept" ? prop.proposed : M.DEFAULT_XI);
    // Le match en direct repart de cette composition : changements et alertes passés sont effacés.
    Object.assign(state, { subs: [], snoozed: new Map(), decisions: [], announced: new Set(), pinned: null });
  }
  state.xiDecision = decision === "reset" ? null : decision;
  if (decision === "accept") {
    const ins = prop.changes.map((c) => `n°${c.in.n}`);
    toast(ins.length ? `Composition validée : ${ins.join(" et ")} titulaire${ins.length > 1 ? "s" : ""}.` : "Composition validée.");
  } else if (decision === "keep") toast("Composition actuelle conservée.");
  else toast("Composition d'origine rétablie.");
  refresh(true);
  // Le bouton cliqué a disparu avec l'ancienne carte : le focus clavier reprend sur son titre.
  if (!document.activeElement || document.activeElement === document.body) $("#xi-title")?.focus();
  if (decision === "reset") return;
  const res = await sendLineupFeedback(prop, decision);
  if (!res.ok) toast("La décision n'a pas pu être envoyée au backend. Elle reste appliquée ici.");
}

// ---------------------------------------------------------------- dialogue « Détails »
function openWhy(reco) {
  const tr = M.traceFor(reco);
  $("#why-body").innerHTML = `
    <header class="why-head">
      <h2 id="why-title">Pourquoi sortir la n°${reco.out.n} à la ${reco.minute}e ?</h2>
      <p class="meta">Relais conseillé : n°${reco.in.n} · ${esc(M.POS_LABEL[reco.out.pos])}</p>
    </header>
    <div class="why-summary">
      <p>${esc(reco.reason)}</p>
      <p>La tendance sur les 10 dernières minutes et l'élévation cardiaque confirment une baisse d'intensité individuelle, indépendante du rythme collectif.</p>
    </div>
    <details class="why-tech">
      <summary>Journal d'analyse &amp; trace technique (${tr.latency.replace(".", ",")} s)</summary>
      <div class="why-tech-body">
        <ol class="steps">${tr.steps.map((s) => `
          <li><div class="step-head"><b>${esc(s.agent)}</b><span class="model">${esc(s.model)}</span></div>
            ${s.text ? `<p>${esc(s.text)}</p>` : ""}${s.code ? `<pre><code>${esc(s.code)}</code></pre>` : ""}</li>`).join("")}
        </ol>
        <p class="why-foot">Exécution ${esc(tr.id)} · ${tr.cost.replace(".", ",")} € · ${LIVE_API && reco.trace_url
          ? `<a href="${esc(reco.trace_url)}" target="_blank" rel="noopener">Ouvrir dans Langfuse</a>`
          : `Données de démonstration (lien Langfuse disponible avec <code>?api</code>).`}</p>
      </div>
    </details>`;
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
    else if (a === "pin") { state.pinned = Number(out); refresh(true); }
    else if (a === "xi-accept" || a === "xi-keep" || a === "xi-reset") {
      // Le 2e clic d'un double-clic tomberait sur la carte redessinée : on l'ignore.
      if (e.detail > 1 || performance.now() < decideLockUntil) return;
      decideLockUntil = performance.now() + LOCK_MS;
      decideXI(a.slice(3));
    }
    else if (a === "lg-approve" || a === "lg-reject") {
      if (e.detail > 1 || performance.now() < decideLockUntil) return;
      decideLockUntil = performance.now() + LOCK_MS;
      decideAgent(a.slice(3));
    }
    else if (a === "star") {
      const n = Number(act.dataset.n);
      state.starred.has(n) ? state.starred.delete(n) : state.starred.add(n);
      act.setAttribute("aria-pressed", String(state.starred.has(n)));
      act.textContent = state.starred.has(n) ? "★ Surveillé" : "☆ Surveiller";
    }
    return;
  }
  const xiTab = e.target.closest("[data-xiview]");
  if (xiTab) {
    state.xiView = xiTab.dataset.xiview;
    renderPrematch();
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
if (!("closedBy" in HTMLDialogElement.prototype)) {
  const dlg = $("#why");
  const outside = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dlg.addEventListener("pointerdown", (e) => { pressedOutside = outside(e); });
  dlg.addEventListener("pointerup", (e) => { if (pressedOutside && outside(e)) dlg.close(); });
}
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
function resetMatch(pause = false) {
  Object.assign(state, {
    clock: 0,
    ...(pause ? { playing: false } : {}),
    subs: [], snoozed: new Map(), decisions: [], announced: new Set(), pinned: null,
  });
  renderReplayControls();
  renderClock();
}

$("#restart").addEventListener("click", () => {
  resetMatch(false);
  refresh(true);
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
  if (v === "avant-match") return { view: "prematch" };
  return { view: "match" };
}

function mount() {
  state.route = parseRoute();
  const r = state.route;
  document.body.dataset.view = r.view;
  const replay = $(".replay");
  if (replay) replay.hidden = r.view === "prematch";
  if (r.view === "prematch") {
    resetMatch(true);
  }
  document.querySelectorAll("[data-nav]").forEach((a) => {
    const on = a.dataset.nav === (r.view === "player" ? "squad" : r.view);
    on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  });
  state.pinned = null;
  state.hoverN = null;
  if (r.view === "player") mountPlayer(r.n, r.raw);
  else if (r.view === "squad") mountSquad();
  else if (r.view === "prematch") mountPrematch();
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
  else if (v === "prematch") renderPrematch();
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
  const cls = allUp ? "ok" : (LIVE_API ? "down" : "demo");
  const text = allUp ? "Services OK" : (LIVE_API ? "Hors ligne" : "Mode démo");
  const sys = $("#sys");
  if (sys) {
    sys.className = `sys ${cls}`;
    $("span", sys).textContent = text;
  }
  const dot = $(".dot-ok", gear);
  if (dot) dot.className = `dot-ok ${cls}`;
  $("#mode-note").textContent = (LIVE_API
    ? "Les décisions du staff sont envoyées au backend."
    : "Interface sur données simulées. Ajoutez ?api à l'adresse pour envoyer les décisions au backend.")
    + (realMatch() ? " Suivi positions : Metrica Sports (données anonymisées)." : "");
}

M.useRealMatch(await loadMatch());
// Dernier plan Load Guard de la session : on reprend son état réel (un autre poste a pu décider).
LG.restore();
if (LG.lg.run) {
  state.xiView = "agent";
  if (LG.lg.state === "approved") applyApproved(false);
  const id = LG.lg.run.plan_id;
  getPlan(id).then((r) => syncPlanState(r, id));
}
$("#seek").max = M.MATCH_MINUTES * 60;
window.addEventListener("hashchange", mount);
mount();
renderReplayControls();
renderClock();
services();
requestAnimationFrame(frame);
