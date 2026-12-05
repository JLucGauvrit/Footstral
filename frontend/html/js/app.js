import * as M from "./mock.js";
import { seriesChart, sparkline, bindChartHover } from "./charts.js";
import { pitchSVG, lineupSVG } from "./pitch.js";
import { avatar } from "./avatar.js";
import {
  sendFeedback, checkServices, fetchDistanceForecast, setTimestralCheckpoint, timestralCheckpoint, LIVE_API,
  runLoadGuard, getLatestLoadGuard, getPlan, decidePlan, getBacktest,
} from "./api.js";
import * as LG from "./loadguard.js";
import { loadMatch, realMatch } from "./match.js";
import { mountSoccerMonCardio } from "./cardio.js";

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pct = (v) => `${Math.round(v)}%`;
const STATUS = {
  ok: { label: "OK", cls: "ok" },
  watch: { label: "Watch", cls: "watch" },
  out: { label: "Take off", cls: "out" },
};
const SNOOZE_MIN = 5;
const LOCK_MS = 600;       // anti double-click delay after a decision

// Only rewrites the HTML when it changed: elements under the pointer survive.
function setHTML(el, html) {
  if (el && el._html !== html) { el.innerHTML = html; el._html = html; }
}
let pointerHeld = false;   // no view refresh during a click
let seeking = false;       // the user is holding the replay slider
let decideLockUntil = 0;

const state = {
  clock: 50 * 60,          // match seconds; the demo starts at the 50th minute
  playing: false,
  speed: 10,
  subs: [],                // { out, in, minute }
  snoozed: new Map(),      // no. -> { from, until }: window during which the alert is ignored
  pinned: null,            // no. of the player shown on the substitution card
  hoverN: null,            // player hovered on the pitch
  decisions: [],           // { minute, out, in, decision }
  starred: new Set([32]),
  announced: new Set(),
  route: { view: "match" },
  xiView: "current",       // lineup shown before the match: agent or current
  liveTab: "reserve",
  squadSort: { key: "forme", dir: 1 },
  minute: -1,
  snap: null,
};

// ---------------------------------------------------------------- computation
function snapshot(minute) {
  const lineup = M.lineupAt(minute, state.subs);
  const states = lineup.map((e) => M.playerState(e, minute));
  const recos = M.recommendations(states, minute, state.subs, state.snoozed);
  return { minute, states, recos, byN: Object.fromEntries(states.map((s) => [s.player.n, s])) };
}
const minuteNow = () => Math.min(M.MATCH_MINUTES, Math.floor(state.clock / 60));

// To the second: the score changes when the ball enters the goal on the pitch.
function score(seconds) {
  const s = { home: 0, away: 0 };
  M.GOALS.filter((g) => (g.time ?? g.minute * 60) <= seconds).forEach((g) => { s[g.side] += 1; });
  return s;
}

// ---------------------------------------------------------------- top bar
function renderTop() {
  const m = state.snap.minute;
  const sc = score(state.clock);
  const prematch = state.route.view === "prematch";
  setHTML($("#score"), prematch ? `
    <span class="team-wrap"><img class="club-crest" src="img/fulham.svg" alt="" width="17" height="22"><span class="team">${M.TEAMS.home.short}</span></span>
    <span class="score-vs">VS</span>
    <span class="team-wrap"><span class="team team-away">${M.TEAMS.away.short}</span><img class="club-crest away" src="img/tottenham.svg" alt="" width="14" height="22"></span>
    <span class="minute prematch-tag">Pre-match</span>` : `
    <span class="team-wrap"><img class="club-crest" src="img/fulham.svg" alt="" width="17" height="22"><span class="team">${M.TEAMS.home.short}</span></span>
    <span class="goals">${sc.home}<i>:</i>${sc.away}</span>
    <span class="team-wrap"><span class="team team-away">${M.TEAMS.away.short}</span><img class="club-crest away" src="img/tottenham.svg" alt="" width="14" height="22"></span>
    <span class="minute">${m}'</span>`);
  const alerts = state.snap.recos.length;
  const bell = $("#bell");
  if (!bell) return;
  bell.setAttribute("aria-label", alerts ? `${alerts} substitution alert${alerts > 1 ? "s" : ""}` : "No alerts");
  const badge = $(".badge", bell);
  badge.hidden = !alerts;
  badge.textContent = alerts ? String(alerts) : "";
}

// ---------------------------------------------------------------- replay and timeline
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
  btn.textContent = state.playing ? "Pause" : "Play";
  btn.setAttribute("aria-pressed", String(state.playing));
  document.querySelectorAll("[data-speed]").forEach((b) => {
    b.setAttribute("aria-pressed", String(Number(b.dataset.speed) === state.speed));
  });
}

// Events placed on the timeline: goals, first alerts, substitutions, snoozed alerts.
let marksKey = "";
function renderMarks() {
  const key = JSON.stringify([state.subs, state.decisions.length, M.startingXI()]);
  if (key === marksKey) return;
  marksKey = key;
  const ev = [];
  M.GOALS.forEach((g) => ev.push({ m: g.minute, cls: g.side === "home" ? "goal" : "goal-away", label: `${M.TEAMS[g.side].short} goal, ${g.minute}'` }));
  const seen = new Set();
  for (let m = 0; m <= M.MATCH_MINUTES; m++) {
    for (const e of M.lineupAt(m, state.subs)) {
      if (e.player.pos === "GB" || seen.has(e.player.n)) continue;
      if (M.playerState(e, m).status === "out") {
        seen.add(e.player.n);
        ev.push({ m, cls: "alert", label: `Alert #${e.player.n}, ${m}'` });
      }
    }
  }
  state.subs.forEach((s) => ev.push({ m: s.minute, cls: "sub", label: `Substitution #${s.out} ⇄ #${s.in}, ${s.minute}'` }));
  state.decisions.filter((d) => d.decision === "snooze")
    .forEach((d) => ev.push({ m: d.minute, cls: "snooze", label: `Alert #${d.out} snoozed, ${d.minute}'` }));
  $("#marks").innerHTML = ev.map((e) =>
    `<span class="mark ${e.cls}" style="--x:${e.m / M.MATCH_MINUTES}" title="${esc(e.label)}"></span>`).join("");
}

// ---------------------------------------------------------------- substitution card
function subCard(p, kind, value) {
  return `
    <a class="sub-card ${kind}" href="#/player/${p.n}">
      <div class="sub-card-top">
        <span class="sub-dir">${kind === "out" ? "Off" : "On"}</span>
        <b class="sub-metric">${value.text}</b>
      </div>
      <div class="sub-card-who">
        ${avatar(p.n, kind, 34)}
        <span class="sub-who"><b>${esc(p.name)}</b><small>#${p.n} · ${esc(M.posShort(p.pos))}</small></span>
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
      ? `${tired.length} exhausted · ${done >= M.MAX_SUBS ? "limit reached" : "no fresh sub"}`
      : "No substitution advised";
    return `
      <section class="panel board calm compact" aria-label="Suggested substitutions">
        <h2>Substitutions</h2>
        <span class="meta">${status} · ${done}/${M.MAX_SUBS}</span>
      </section>`;
  }
  const r = recos.find((x) => x.out.n === state.pinned) || recos[0];
  state.pinned = r.out.n;
  const delta = Math.round(r.in.forme - r.reserve);
  const picks = recos.length > 1
    ? `<div class="board-picks" role="group" aria-label="Pending alerts">${recos.map((x) =>
      `<button type="button" class="pick-btn" data-act="pin" data-out="${x.out.n}" aria-pressed="${x.out.n === r.out.n}">#${x.out.n}</button>`).join("")}</div>`
    : "";
  return `
    <section class="panel board alert" aria-label="Suggested substitution">
      <header class="panel-head">
        <h2>Suggested substitution <span class="board-min">${r.minute}'</span></h2>
        ${picks}
      </header>
      <div class="sub-pair">
        ${subCard(r.out, "out", { text: `${r.reserve}%`, v: r.reserve })}
        <div class="sub-mid" aria-hidden="true"><span class="sub-arrow">→</span>${delta > 0 ? `<span class="sub-delta">+${delta}</span>` : ""}</div>
        ${subCard(r.in, "in", { text: `${r.in.forme}/100`, v: r.in.forme })}
      </div>
      <p class="board-eta">${M.etaPhrase(r.eta, { html: true })}${r.trend ? ` <span class="board-sep">·</span> <span class="range">${esc(r.trend)} pts / 10 min</span>` : ""}</p>
      <div class="board-actions">
        <button class="btn go" data-act="accept" data-out="${r.out.n}">Confirm</button>
        <button class="btn ghost" data-act="snooze" data-out="${r.out.n}">Snooze ${SNOOZE_MIN} min</button>
        <button class="btn link" data-act="why" data-out="${r.out.n}">Details</button>
      </div>
    </section>`;
}

function decisionsLine() {
  const d = state.decisions;
  if (!d.length) return "";
  const agreed = d.filter((x) => x.decision === "accept").length;
  return `${d.length} decision${d.length > 1 ? "s" : ""} · ${agreed} confirmed`;
}

// ---------------------------------------------------------------- match view
function mountMatch() {
  $("#view").innerHTML = `
    <div class="match-grid">
      <section class="panel pitch-panel">
        <header class="panel-head">
          <h2>Pitch · 4-3-3</h2><span id="match-meta" class="meta"></span>
          <label class="meta timestral-model">Timestral model
            <select id="timestral-checkpoint">
              <option value="28M">28M</option>
              <option value="123M">123M</option>
              <option value="209M">209M</option>
            </select>
          </label>
        </header>
        <div id="pitch" class="pitch-box"></div>
        <p class="legend">
          <span><i class="sw ok"></i>Good</span>
          <span><i class="sw watch"></i>Watch</span>
          <span><i class="sw out"></i>Critical</span>
          <span><i class="sw opp"></i>Tottenham</span>
        </p>
      </section>
      <div class="side">
        <div id="board"></div>
        <section class="panel reserve-panel">
          <header class="panel-head"><h2>Reserve · 11 on the pitch</h2><span class="meta">Threshold ${M.THRESHOLD}%</span></header>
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
  // pointerdown: the pitch is redrawn continuously, a "click" would lose its target.
  pitch.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const n = nearest(e);
    if (n !== null) location.hash = `#/player/${n}`;
  });
}

// Halo and label only on the player the mouse is hovering.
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
    if (meta) meta.textContent = `${done}/${M.MAX_SUBS} subs · ${realMatch() ? "Tracked match" : "Simulation"}`;
    setHTML($("#board"), boardHTML(snap.recos));
    const rank = { out: 0, watch: 1, ok: 2 };
    const rows = [...snap.states].sort((a, b) => rank[a.status] - rank[b.status] || a.reserve - b.reserve);
    setHTML($("#squad"), rows.map((s) => {
      const kit = s.player.n === state.pinned && snap.recos.length ? "out" : "home";
      const eta = s.status === "ok" ? "" : M.formatEta(s.eta).main;
      return `<li>
        <a class="res-row ${s.status}" href="#/player/${s.player.n}" data-focus="row-${s.player.n}">
          <span class="res-num">${s.player.n}</span>
          ${avatar(s.player.n, kit, 30)}
          <span class="who"><b>${esc(s.player.name)}</b><small>${M.posShort(s.player.pos)}${s.entered ? ` · on ${s.entered}'` : ""}${state.starred.has(s.player.n) ? " · ★" : ""}</small></span>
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

// ---------------------------------------------------------------- player view
function mountPlayer(n, raw = String(n)) {
  const p = M.byN[n];
  if (!p) { $("#view").innerHTML = `<section class="panel"><p class="empty">No player #${esc(raw)}. <a href="#/squad">See the squad</a>.</p></section>`; return; }
  const fs = M.formeSeries(p);
  const formeOpts = {
    width: 520, height: 190, xMin: -13, xMax: 7, yMin: 20, yMax: 100,
    history: fs.history, forecast: fs.forecast, nowX: 0, nowLabel: "This morning",
    yTicks: [40, 60, 80, 100], xTicks: [-13, -7, 0, 7],
    xFmt: (x) => (x === 0 ? "D" : x > 0 ? `D+${x}` : `D${x}`),
    unit: "/100",
    label: `Morning form over 14 days and 7-day forecast for #${n}`,
  };
  const formeChart = seriesChart(formeOpts);
  $("#view").innerHTML = `
    <div class="player">
      <header class="panel player-head">
        <a class="back" href="#/match">← Live</a>
        ${avatar(p.n, "home", 64)}
        <div class="id">
          <h1>${esc(p.name)} <span class="shirt">#${p.n}</span></h1>
          <p>${esc(M.POS_LABEL[p.pos])} · ${M.posShort(p.pos)} · ref. ${p.code} · ${p.starter ? "starter" : "substitute"}</p>
        </div>
        <div id="player-status" class="head-status"></div>
        <button class="btn ghost star" data-act="star" data-n="${p.n}" aria-pressed="${state.starred.has(p.n)}">${state.starred.has(p.n) ? "★ Watched" : "☆ Watch"}</button>
      </header>
      <div class="player-grid">
        <section class="panel live">
          <header class="panel-head"><h2 id="live-title">During the match</h2>
            <div class="tabs" role="tablist" aria-label="Displayed indicator">
              <button role="tab" data-tab="reserve" aria-selected="${state.liveTab === "reserve"}">Reserve</button>
              <button role="tab" data-tab="hr" aria-selected="${state.liveTab === "hr"}">SoccerMon heart rate</button>
              <button role="tab" data-tab="distance" aria-selected="${state.liveTab === "distance"}">Distance</button>
            </div></header>
          <div id="live-chart" class="chart-box"></div>
          <p id="live-caption" class="caption"></p>
          <div id="live-cardio" hidden></div>
        </section>
        <aside class="side" id="player-side"></aside>
        <section class="panel morning">
          <header class="panel-head"><h2>Form this morning</h2><span class="meta">Questionnaire and load · 7-day forecast</span></header>
          <div class="morning-grid">
            <div class="forme-score"><span class="big">${p.forme}</span><small>/100</small></div>
            <ul class="factors">${M.wellnessFactors(p).map((f) => `
              <li class="${f.flag ? "flag" : ""}"><span>${f.label}</span><b>${f.value}</b>${f.flag ? `<em>concern</em>` : ""}</li>`).join("")}</ul>
            <div id="morning-chart" class="chart-box small">${formeChart}</div>
          </div>
        </section>
      </div>
    </div>`;
}

// Timestral distance forecast (backend): one request at a time, only the latest one requested counts.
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
    dist.error = err.message || "backend unreachable";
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
  if (!st) return empty(`Subbed off at ${sub.minute}': no forecast off the pitch.`);
  if (!realMatch()) return empty("Metrica tracking not loaded: no real distance to forecast.");

  const slot = M.metricaSlot(st);
  const asOfS = end * 60;
  const fresh = dist.key === requestDistance(slot, asOfS);
  const d = dist.data?.slot === slot && dist.data?.checkpoint === timestralCheckpoint ? dist.data : null;
  if (!d) return empty(fresh && dist.error ? `Forecast unavailable: ${esc(dist.error)}` : "Timestral forecast in progress…");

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
    label: `Distance per 30 s window for #${n} and Timestral forecast`,
  }));
  $("#live-caption").innerHTML = `Distance over the last 30 seconds: <b>${Math.round(lastObs.y)} m</b>. `
    + `Shaded area: Timestral-${esc(d.checkpoint)} forecast (q10–q90) over ${d.horizon_s / 60} min, `
    + `computed in ${Math.round(d.latency_ms)} ms.${fresh ? "" : " Updating…"}`;
}

function updatePlayer(n) {
  const p = M.byN[n];
  if (!p) return;
  const snap = state.snap;
  const st = snap.byN[n];
  const sub = state.subs.find((s) => (s.out === n || s.in === n));
  keepFocus(() => {
    let status = `<span class="chip">On the bench</span>`;
    if (st) status = `<span class="chip ${STATUS[st.status].cls}">${STATUS[st.status].label}</span><span class="head-val">Reserve ${pct(st.reserve)}</span>`;
    else if (sub && sub.out === n && sub.minute <= snap.minute) status = `<span class="chip">Subbed off at ${sub.minute}'</span>`;
    setHTML($("#player-status"), status);

    const entered = st ? st.entered : (sub && sub.out === n ? 0 : null);
    const end = st ? snap.minute : (sub && sub.out === n ? Math.min(sub.minute, snap.minute) : null);
    const showCardio = state.liveTab === "hr";
    const cardio = $("#live-cardio");
    $("#live-title").textContent = showCardio ? "Sensor replay" : "During the match";
    $("#live-chart").hidden = showCardio;
    $("#live-caption").hidden = showCardio;
    cardio.hidden = !showCardio;
    if (showCardio) {
      if (!cardio._cardio) mountSoccerMonCardio(cardio, { minute: snap.minute, totalMinutes: M.MATCH_MINUTES });
      else cardio._cardio.sync(snap.minute);
    } else if (entered === null || end === null) {
      setHTML($("#live-chart"), `<p class="empty">Not on the pitch yet.</p>`);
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
        threshold: M.THRESHOLD, thresholdLabel: `Threshold ${M.THRESHOLD}%`,
        crossing,
        yTicks: [0, 25, 50, 75, 100],
        xTicks: [0, 15, 30, 45, 60, 75, 90, 105],
        xFmt: (x) => `${x}'`,
        unit: "%",
        label: `Reserve of #${n} and simulated forecast`,
      };
      const liveBox = $("#live-chart");
      setHTML(liveBox, seriesChart(liveOpts));
      bindChartHover(liveBox, liveOpts);
      if (!st) $("#live-caption").textContent = `Subbed off at ${sub.minute}'.`;
      else $("#live-caption").innerHTML = `Reserve <b>${pct(st.reserve)}</b> of their usual intensity. ${M.etaPhrase(st.eta, { html: true })}. Shaded area: simulated range (q10–q90).`;
    }

    const recos = snap.recos.filter((r) => r.out.n === n);
    setHTML($("#player-side"), st
      ? boardHTML(recos)
      : `<section class="panel board calm"><header class="panel-head"><h2>Substitutions</h2></header><p class="board-note">${sub && sub.in === n ? `Will come on at ${sub.minute}'.` : "Not on the pitch."}</p></section>`);
  });
}

// ---------------------------------------------------------------- squad view
function mountSquad() {
  $("#view").innerHTML = `
    <div class="squad-grid">
      <section class="panel squad-main">
        <header class="panel-head"><h2>Squad · pre-match</h2><span class="meta">Morning form (questionnaire + load) and 7-day Timestral forecast</span></header>
        <div class="table-wrap"><table class="squad-table">
          <thead><tr>
            <th scope="col"><button data-sort="n">No.</button></th>
            <th scope="col">Player</th>
            <th scope="col">Position</th>
            <th scope="col"><button data-sort="forme">Form</button></th>
            <th scope="col"><button data-sort="sleep">Sleep</button></th>
            <th scope="col"><button data-sort="sore">Soreness</button></th>
            <th scope="col"><button data-sort="acwr">A:C load</button></th>
            <th scope="col">7 days</th>
            <th scope="col">In match</th>
          </tr></thead>
          <tbody id="squad-body"></tbody>
        </table></div>
      </section>
      <div class="squad-side">
        <section class="panel" aria-labelledby="squad-cardio-title">
          <header class="panel-head"><h2 id="squad-cardio-title">BPM forecast 5 minutes ahead</h2></header>
          <div id="squad-cardio"></div>
        </section>
        <aside id="squad-stats" class="squad-side" aria-label="Team statistics"></aside>
      </div>
    </div>`;
  mountSoccerMonCardio($("#squad-cardio"), { minute: minuteNow(), totalMinutes: M.MATCH_MINUTES });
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

  const avgSleep = avg(players.map((p) => p.wellness.sleepH)).toFixed(1);
  const lowSleep = players.filter((p) => p.wellness.sleepH < 7).length;
  const highSore = players.filter((p) => p.wellness.soreness >= 4).length;
  const highAcwr = players.filter((p) => p.wellness.acwr > 1.3).length;

  const lines = [
    { key: "G", label: "Goalkeepers" },
    { key: "D", label: "Defence" },
    { key: "M", label: "Midfield" },
    { key: "A", label: "Attack" },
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
      <header class="panel-head"><h2>Group summary</h2><span class="meta">${players.length} players</span></header>
      <div class="kpi-row">
        <div class="kpi">
          <span class="kpi-label">Average form</span>
          <strong class="kpi-val ${avgForme >= 75 ? "ok" : avgForme >= 60 ? "watch" : "out"}">${avgForme}<span>/100</span></strong>
          <small class="kpi-sub">XI: ${avgStart} · Bench: ${avgBench}</small>
        </div>
        <div class="kpi">
          <span class="kpi-label">Average sleep</span>
          <strong class="kpi-val">${avgSleep}<span> h</span></strong>
          <small class="kpi-sub ${lowSleep ? "hot" : ""}">${lowSleep} under 7 h</small>
        </div>
      </div>
      <div class="dist-bar" aria-label="Form breakdown: ${okN} ready, ${watchN} to watch, ${outN} below par">
        <span class="dist-ok" style="flex:${okN}"></span>
        <span class="dist-watch" style="flex:${watchN}"></span>
        <span class="dist-out" style="flex:${outN}"></span>
      </div>
      <p class="dist-legend">
        <span><i class="sw ok"></i>${okN} ready</span>
        <span><i class="sw watch"></i>${watchN} watch</span>
        <span><i class="sw out"></i>${outN} tired</span>
      </p>
      <div class="stat-alerts">
        <span>Soreness ≥ 4/5: <b class="${highSore ? "hot" : ""}">${highSore}</b></span>
        <span>A:C load &gt; 1.3: <b class="${highAcwr ? "hot" : ""}">${highAcwr}</b></span>
      </div>
    </section>

    <section class="panel">
      <header class="panel-head"><h2>By line</h2><span class="meta">Morning form · live reserve</span></header>
      <ul class="line-list">${lines}</ul>
    </section>

    <section class="panel">
      <header class="panel-head"><h2>Watch list &amp; bench</h2><span class="meta">${doneSubs.length}/${M.MAX_SUBS} subs</span></header>
      <p class="mini-title">Pre-match signals</p>
      <ul class="mini-list">${flagged.map(({ p, flags }) => `
        <li><a href="#/player/${p.n}" data-focus="sq-f-${p.n}">
          <span class="mini-num">#${p.n}</span>
          <span class="mini-who"><b>${esc(p.name)}</b><small>${flags.length ? flags.map((f) => f.label.toLowerCase()).slice(0, 2).join(" · ") : "low form"}</small></span>
          <span class="chip ${p.forme < 60 ? "out" : "watch"}">${p.forme}</span>
        </a></li>`).join("")}</ul>
      <p class="mini-title">Fresh subs available</p>
      <ul class="mini-list">${availBench.length ? availBench.map((p) => `
        <li><a href="#/player/${p.n}" data-focus="sq-b-${p.n}">
          <span class="mini-num">#${p.n}</span>
          <span class="mini-who"><b>${esc(p.name)}</b><small>${M.posShort(p.pos)} · A:C ${p.wellness.acwr.toFixed(2)}</small></span>
          <span class="chip ok">${p.forme}</span>
        </a></li>`).join("") : `<li class="muted" style="padding:4px 0">No outfield player left.</li>`}</ul>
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
        <td><a class="who-cell" href="#/player/${p.n}" data-focus="sq-${p.n}">${avatar(p.n, "home", 32)}<span><b>${esc(p.name)}${state.starred.has(p.n) ? ` <i class="star-mark">★</i>` : ""}</b><small>${p.starter ? "starter" : "bench"}</small></span></a></td>
        <td class="muted">${M.posShort(p.pos)}</td>
        <td><span class="bar ${level}" style="--v:${p.forme}"><i></i></span> <b class="val">${p.forme}</b></td>
        <td class="mono ${w.sleepH < 7 ? "hot" : ""}">${w.sleepH} h</td>
        <td class="mono ${w.soreness >= 4 ? "hot" : ""}">${w.soreness}/5</td>
        <td class="mono ${w.acwr > 1.3 ? "hot" : ""}">${w.acwr.toFixed(2)}</td>
        <td>${sparkline({ history: fs.history.slice(-7), forecast: fs.forecast, yMin: 20, yMax: 100, threshold: 60, label: `Form of #${p.n}, past 7 days and forecast` })}</td>
        <td>${st ? `<span class="chip ${STATUS[st.status].cls}">${pct(st.reserve)}</span>` : `<span class="muted">—</span>`}</td>
      </tr>`;
    }).join(""));
    setHTML($("#squad-stats"), squadStatsHTML());
  });
  $("#squad-cardio")?._cardio?.sync(state.minute);
}

// ---------------------------------------------------------------- pre-match view
const LINE_NAME = { G: "Goalkeepers", D: "Defenders", M: "Midfielders", A: "Forwards" };
const RISK_TEXT = { high: "high injury risk", medium: "moderate risk", low: "" };
const formeLevel = (f) => (f >= 75 ? "ok" : f >= 60 ? "watch" : "out");

function mountPrematch() {
  $("#view").innerHTML = `
    <div class="match-grid prematch">
      <section class="panel pitch-panel">
        <header class="panel-head"><h2>Lineup · 4-3-3</h2>
          <div class="tabs" id="xi-tabs" role="tablist" aria-label="Displayed lineup" hidden>
            <button role="tab" id="xi-tab-agent" aria-controls="lineup" data-xiview="agent">Plan</button>
            <button role="tab" id="xi-tab-current" aria-controls="lineup" data-xiview="current">Current</button>
          </div></header>
        <div id="lineup" class="pitch-box" role="tabpanel"></div>
        <p class="legend" id="xi-legend"></p>
      </section>
      <div class="side">
        <section class="panel board lg" aria-labelledby="lg-title">
          <header class="panel-head"><h2 id="lg-title" tabindex="-1">Load &amp; playing time</h2><span class="meta">Pre-match caps</span></header>
          <form id="lg-form" class="lg-form">
            <label for="lg-question">Instructions for this match</label>
            <div class="lg-ask">
              <input id="lg-question" type="text" maxlength="300" value="${esc(LG.DEFAULT_QUESTION)}" autocomplete="off">
              <button class="btn ghost" id="lg-run" type="submit">Compute plan</button>
              <button class="btn ghost lg-force" id="lg-force" type="button" data-act="lg-force" title="Ignore the cache and run a full analysis again" hidden>↻</button>
            </div>
          </form>
          <div id="lg-status" aria-live="polite"></div>
          <p id="lg-elapsed" class="lg-elapsed" aria-hidden="true" hidden></p>
          <div id="lg-result"></div>
          <div id="lg-decide" class="lg-decide" hidden>
            <div class="board-actions">
              <button class="btn go" data-act="lg-approve">Approve plan</button>
              <button class="btn ghost" data-act="lg-reject">Reject</button>
            </div>
          </div>
        </section>
        <section class="panel reserve-panel">
          <header class="panel-head"><h2>Squad · ${M.PLAYERS.length} players</h2><span id="roster-meta" class="meta">Morning form</span></header>
          <ol id="roster" class="res-list match-list roster-list"></ol>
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
    if (g) location.hash = `#/player/${g.dataset.n}`;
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
  // "Resting" keeps its open/closed state when the result is redrawn.
  $("#lg-result").addEventListener("toggle", (e) => {
    if (e.target.matches("details.lg-rest")) LG.lg.restOpen = e.target.open;
    if (e.target.matches("details.lg-summary")) LG.lg.msgOpen = e.target.open;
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
const xiViews = () => (hasPlan() ? ["agent", "current"] : ["current"]);
const STATE_LABEL = { approved: "approved", rejected: "rejected", pending: "pending" };

/** Approved plan (here, on another device or before a reload): the live match starts with its XI. */
function applyApproved(announce) {
  const xi = LG.agentXI(LG.lg.run.plan.lineup);
  if (xi) {
    M.setStartingXI(xi);
    Object.assign(state, { subs: [], snoozed: new Map(), decisions: [], announced: new Set(), pinned: null });
  }
  if (announce) {
    toast(xi ? "Plan approved: the live match starts with the agent's XI."
      : "Plan approved. Some starters are not in the displayed squad: the live lineup does not change.");
  }
}

/** Plan state read from the server. 404: the plan no longer exists (database recreated, backend restarted). */
function syncPlanState(res, id) {
  const { lg } = LG;
  if (lg.run?.plan_id !== id) return;
  if (res.status === 404) {
    // The server restarted: keep the locally cached plan for the demo instead of clearing it.
    return;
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
  run.textContent = running ? "Computing…" : hasPlan() ? "Show plan" : "Compute plan";
  const forceBtn = $("#lg-force");
  if (forceBtn) {
    forceBtn.hidden = !hasPlan();
    forceBtn.disabled = running;
  }
  $("#lg-question").disabled = running;
  setHTML(status, LG.statusHTML());
  renderLGClock();
  keepFocus(() => setHTML($("#lg-result"), LG.resultHTML()));
  const decide = $("#lg-decide");
  decide.hidden = !(hasPlan() && lg.state === "pending" && !running);
  decide.querySelectorAll("button").forEach((b) => { b.disabled = lg.deciding; });
}

// Elapsed time stays outside the region announced to screen readers: it changes every second.
function renderLGClock() {
  const el = $("#lg-elapsed");
  if (!el) return;
  el.hidden = LG.lg.status !== "running";
  el.textContent = el.hidden ? "" : LG.elapsedText();
}

async function runAgent(force = false) {
  const { lg } = LG;
  if (lg.status === "running") return;
  const question = $("#lg-question")?.value.trim() || LG.DEFAULT_QUESTION;
  if (!force) {
    const hit = LG.cachedFor(question);
    if (hit) {
      Object.assign(lg, { status: "done", run: hit.run, state: hit.state || "pending", error: "", decisionError: "" });
      state.xiView = "agent";
      refresh(true);
      return;
    }
  }
  Object.assign(lg, { status: "running", startedAt: performance.now(), error: "", decisionError: "" });
  clearInterval(lgTimer);
  lgTimer = setInterval(renderLGClock, 1000);
  refresh(true);
  const res = await runLoadGuard(question, { force });
  clearInterval(lgTimer);
  if (res.ok && res.data && res.data.plan_id && res.data.plan && Array.isArray(res.data.plan.lineup)) {
    Object.assign(lg, { status: "done", run: res.data, state: res.data.state || "pending" });
    LG.save();
    state.xiView = "agent";
    toast(res.data.cached ? "Plan restored from cache." : "Plan ready: awaiting your approval.");
  } else {
    Object.assign(lg, { status: lg.run ? "done" : "error", error: res.error || "unexpected server response" });
    if (lg.run) toast(`New run failed (${lg.error}). The previous plan stays on screen.`);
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
  const res = await decidePlan(id, action, "");
  lg.deciding = false;
  if (lg.run?.plan_id !== id) { refresh(true); return; }   // another plan arrived in the meantime
  if (res.ok) {
    lg.state = res.data.state || (action === "approve" ? "approved" : "rejected");
    if (lg.state === "approved") applyApproved(true);
    else toast("Plan rejected: nothing is applied.");
  } else if (res.status === 409) {
    const cur = await getPlan(id);
    if (lg.run?.plan_id !== id) { refresh(true); return; }
    if (cur.ok && cur.data.state && cur.data.state !== lg.state) {
      lg.state = cur.data.state;
      if (lg.state === "approved") applyApproved(false);
    }
    lg.decisionError = `This plan has already been decided (${STATE_LABEL[lg.state] || lg.state}): a decision is final.`;
  } else if (res.status === 404) {
    syncPlanState(res, id);
    return;
  } else {
    lg.decisionError = `The decision was not saved (${res.error}). Try again.`;
  }
  LG.save();
  refresh(true);
  if (!document.activeElement || document.activeElement === document.body) $("#lg-title")?.focus();
}

function renderPrematch() {
  const box = $("#lineup");
  if (!box) return;
  const current = M.startingXI();
  if (!xiViews().includes(state.xiView)) state.xiView = "current";
  const agentView = state.xiView === "agent";
  const tabs = $("#xi-tabs");
  if (tabs) tabs.hidden = !hasPlan();
  document.querySelectorAll("[data-xiview]").forEach((t) => {
    const on = t.dataset.xiview === state.xiView;
    t.hidden = !xiViews().includes(t.dataset.xiview);
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
  });
  box.setAttribute("aria-labelledby", `xi-tab-${state.xiView}`);
  setHTML($("#xi-legend"), agentView
    ? `<span><i class="sw ok"></i>Green risk · 90 min</span><span><i class="sw watch"></i>Watch · 70 min</span>
       <span><i class="sw out"></i>Rest</span><span>Ring: planned minutes</span>`
    : `<span><i class="sw ok"></i>Form ≥ 75</span><span><i class="sw watch"></i>60 to 74</span>
       <span><i class="sw out"></i>Below 60</span>`);
  const rMeta = $("#roster-meta");
  if (rMeta) rMeta.textContent = agentView ? "Proposed plan · morning form" : "Current lineup · morning form";
  renderLG();

  setHTML(box, agentView ? lineupSVG(LG.pitchPlayers(LG.lg.run.plan.lineup)) : lineupSVG(current.map((n, i) => {
    const p = M.byN[n], slot = M.FORMATION[i];
    const off = p.pos !== slot.pos ? ` (${M.posShort(p.pos)})` : "";
    return {
      n, x: slot.slot[0], y: slot.slot[1], forme: p.forme, level: formeLevel(p.forme),
      changed: false,
      label: `${M.posShort(slot.pos)}${off} · ${p.forme}`,
      aria: `${p.name}, ${M.POS_LABEL[slot.pos]}, form ${p.forme}`,
    };
  })));

  // Full squad, in sync with the displayed tab (Plan or Current)
  const agentNs = agentView ? LG.agentPitch(LG.lg.run.plan.lineup).filter((s) => s.p).map((s) => s.p.n) : null;
  const inShown = new Set(agentView ? agentNs : current);
  const inBase = new Set(current);
  const rows = ["G", "D", "M", "A"].map((line) => {
    const ps = M.PLAYERS.filter((p) => p.line === line)
      .sort((a, b) => (inShown.has(b.n) - inShown.has(a.n)) || b.forme - a.forme);
    return `<li class="res-group">${LINE_NAME[line]}</li>` + ps.map((p) => {
      const entering = agentView && inShown.has(p.n) && !inBase.has(p.n);
      const leaving = agentView && inBase.has(p.n) && !inShown.has(p.n);
      const badge = entering ? `<span class="chip ok">In</span>`
        : leaving ? `<span class="chip out">Out</span>` : "";
      const roleTxt = inShown.has(p.n) ? "starter" : "bench";
      const risk = M.injuryRisk(p).level;
      const lvl = formeLevel(p.forme);
      return `<li>
        <a class="res-row ${lvl}${inShown.has(p.n) ? "" : " is-bench"}" href="#/player/${p.n}" data-focus="ro-${p.n}">
          <span class="res-num">${p.n}</span>
          ${avatar(p.n, entering ? "in" : leaving ? "out" : "home", 30)}
          <span class="who"><b>${esc(p.name)}</b><small>${M.posShort(p.pos)} · ${roleTxt}</small></span>
          <span class="meter"><span class="bar ${lvl}" style="--v:${p.forme}"><i></i></span>${RISK_TEXT[risk] ? `<small class="risk ${risk}">${RISK_TEXT[risk]}</small>` : ""}</span>
          <span class="val">${p.forme}</span>
          ${badge}
        </a></li>`;
    }).join("");
  }).join("");
  keepFocus(() => {
    const rosterEl = $("#roster");
    if (rosterEl) rosterEl.classList.toggle("no-badges", !agentView);
    setHTML(rosterEl, rows);
    syncListHover("#roster", "ro-", state.hoverN, false);
  });
}

// ---------------------------------------------------------------- "Details" dialog
function openWhy(reco) {
  const tr = M.traceFor(reco);
  $("#why-body").innerHTML = `
    <header class="why-head">
      <h2 id="why-title">Why take #${reco.out.n} off at ${reco.minute}'?</h2>
      <p class="meta">Suggested replacement: #${reco.in.n} · ${esc(M.POS_LABEL[reco.out.pos])}</p>
    </header>
    <div class="why-summary">
      <p>${esc(reco.reason)}</p>
      <p>The trend over the last 10 minutes and the rise in heart rate confirm a drop in individual intensity, independent of the team's tempo.</p>
    </div>
    <details class="why-tech">
      <summary>Analysis log &amp; technical trace (${tr.latency} s)</summary>
      <div class="why-tech-body">
        <ol class="steps">${tr.steps.map((s) => `
          <li><div class="step-head"><b>${esc(s.agent)}</b><span class="model">${esc(s.model)}</span></div>
            ${s.text ? `<p>${esc(s.text)}</p>` : ""}${s.code ? `<pre><code>${esc(s.code)}</code></pre>` : ""}</li>`).join("")}
        </ol>
        <p class="why-foot">Run ${esc(tr.id)} · €${tr.cost} · ${LIVE_API && reco.trace_url
          ? `<a href="${esc(reco.trace_url)}" target="_blank" rel="noopener">Open in Langfuse</a>`
          : `Demo data (Langfuse link available with <code>?api</code>).`}</p>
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
    // Confirming after seeking back rewrites the rest of the match: forget what came after.
    state.subs = state.subs.filter((s) => s.minute <= m && s.out !== reco.out.n && s.in !== reco.in.n);
    state.subs.push({ out: reco.out.n, in: reco.in.n, minute: m });
    state.decisions = state.decisions.filter((d) => d.minute <= m);
    toast(`Substitution confirmed: #${reco.out.n} off, #${reco.in.n} on (${m}').`);
  } else {
    state.snoozed.set(reco.out.n, { from: m, until: m + SNOOZE_MIN });
    toast(`Alert on #${reco.out.n} snoozed for ${SNOOZE_MIN} min.`);
  }
  state.decisions.push({ minute: m, out: reco.out.n, in: reco.in.n, decision });
  state.pinned = null;
  refresh(true);
  const res = await sendFeedback(reco, decision);
  if (!res.ok) toast("The decision could not be sent to the backend. It is still shown here.");
}

document.addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]");
  if (act) {
    const { act: a, out } = act.dataset;
    if (a === "accept" || a === "snooze") {
      // The 2nd click of a double-click would land on the next card: ignore it.
      if (e.detail > 1 || performance.now() < decideLockUntil) return;
      const r = findReco(out);
      if (r) { decideLockUntil = performance.now() + LOCK_MS; decide(r, a); }
    } else if (a === "why") { const r = findReco(out); if (r) openWhy(r); }
    else if (a === "pin") { state.pinned = Number(out); refresh(true); }
    else if (a === "lg-force") { runAgent(true); }
    else if (a === "lg-approve" || a === "lg-reject") {
      if (e.detail > 1 || performance.now() < decideLockUntil) return;
      decideLockUntil = performance.now() + LOCK_MS;
      decideAgent(a.slice(3));
    }
    else if (a === "star") {
      const n = Number(act.dataset.n);
      state.starred.has(n) ? state.starred.delete(n) : state.starred.add(n);
      act.setAttribute("aria-pressed", String(state.starred.has(n)));
      act.textContent = state.starred.has(n) ? "★ Watched" : "☆ Watch";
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

// Settings menu (service status)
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

// Keeps keyboard focus on the equivalent element after a refresh.
function keepFocus(fn) {
  const a = document.activeElement;
  const key = a && a.dataset && (a.dataset.focus || (a.dataset.act && `${a.dataset.act}`) || (a.dataset.tab && `tab-${a.dataset.tab}`));
  fn();
  if (!key || document.contains(a)) return;
  const next = document.querySelector(`[data-focus="${key}"]`) || document.querySelector(`[data-act="${key}"]`)
    || document.querySelector(`[data-tab="${key.replace("tab-", "")}"]`);
  if (next) next.focus();
}

// ---------------------------------------------------------------- routing and loop
// The former French routes (#/joueuse, #/effectif, #/avant-match) are still accepted.
function parseRoute() {
  if (location.hash && !location.hash.startsWith("#/")) return state.route;
  const [v, arg] = location.hash.replace(/^#\/?/, "").split("/");
  if ((v === "player" || v === "joueuse") && arg) {
    let raw = arg;
    try { raw = decodeURIComponent(arg); } catch { /* keep the segment as is */ }
    return { view: "player", n: Number(arg), raw };
  }
  if (v === "squad" || v === "effectif") return { view: "squad" };
  if (v === "prematch" || v === "avant-match") return { view: "prematch" };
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
    const more = fresh.length > 1 ? ` ${fresh.length - 1} more alert${fresh.length > 2 ? "s" : ""}.` : "";
    $("#announce").textContent = `Alert: #${r.out.n}, ${M.etaPhrase(r.eta).toLowerCase()}. Suggested substitution with #${r.in.n}.${more}`;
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
// Fallback when the browser suspends requestAnimationFrame (embedded view, background tab).
setInterval(() => { if (performance.now() - lastFrame > 200) step(performance.now()); }, 40);

async function services() {
  const res = await checkServices();
  $("#services").innerHTML = res.map((s) => `<li class="${s.ok ? "up" : "down"}"><i></i>${s.label}<span>${s.ok ? "reachable" : "unreachable"}</span></li>`).join("");
  const allUp = res.every((s) => s.ok);
  const cls = allUp ? "ok" : (LIVE_API ? "down" : "demo");
  const text = allUp ? "Services OK" : (LIVE_API ? "Offline" : "Demo mode");
  const sys = $("#sys");
  if (sys) {
    sys.className = `sys ${cls}`;
    $("span", sys).textContent = text;
  }
  const dot = $(".dot-ok", gear);
  if (dot) dot.className = `dot-ok ${cls}`;
  $("#mode-note").textContent = (LIVE_API
    ? "Staff decisions are sent to the backend."
    : "Interface running on simulated data. Add ?api to the URL to send decisions to the backend.")
    + (realMatch() ? " Position tracking: Metrica Sports (anonymised data)." : "");
}

M.useRealMatch(await loadMatch());
// Last Load Guard plan of the session: pick up its real state (another device may have decided).
LG.restore();
if (LG.lg.run) {
  state.xiView = "agent";
  if (LG.lg.state === "approved") applyApproved(false);
  const id = LG.lg.run.plan_id;
  getPlan(id).then((r) => syncPlanState(r, id));
} else {
  getLatestLoadGuard().then((r) => {
    if (r.ok && r.data?.available && r.data.result && !LG.lg.run) {
      Object.assign(LG.lg, { status: "done", run: r.data.result, state: r.data.result.state || "pending" });
      LG.save();
      state.xiView = "agent";
      if (LG.lg.state === "approved") applyApproved(false);
      refresh(true);
    }
  });
}
$("#seek").max = M.MATCH_MINUTES * 60;
window.addEventListener("hashchange", mount);
mount();
renderReplayControls();
renderClock();
services();
requestAnimationFrame(frame);
