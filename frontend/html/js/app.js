import * as M from "./mock.js";
import { seriesChart, sparkline } from "./charts.js";
import { pitchSVG } from "./pitch.js";
import { sendFeedback, checkServices, LIVE_API } from "./api.js";

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pct = (v) => `${Math.round(v)} %`;
const STATUS = {
  ok: { label: "OK", cls: "ok" },
  watch: { label: "À surveiller", cls: "watch" },
  out: { label: "À sortir", cls: "out" },
};
const SPEEDS = [10, 30, 60];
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
  speed: 30,
  subs: [],                // { out, in, minute }
  snoozed: new Map(),      // n° -> { from, until } : fenêtre où l'alerte est ignorée
  pinned: null,            // n° de la joueuse affichée sur la carte de changement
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

function score(minute) {
  const s = { home: 0, away: 0 };
  M.GOALS.filter((g) => g.minute <= minute).forEach((g) => { s[g.side] += 1; });
  return s;
}

// ---------------------------------------------------------------- bandeau et lecture
function renderTop() {
  const m = state.snap.minute;
  const sc = score(m);
  $("#score").innerHTML = `
    <span class="team">${M.TEAMS.home.short}</span>
    <span class="goals">${sc.home}<i>–</i>${sc.away}</span>
    <span class="team">${M.TEAMS.away.short}</span>
    <span class="minute">${m}'</span>`;
  const alerts = state.snap.recos.length;
  const tab = $('[data-nav="match"]');
  tab.dataset.alerts = alerts || "";
  tab.setAttribute("aria-label", alerts ? `Match en direct, ${alerts} alerte${alerts > 1 ? "s" : ""}` : "Match en direct");
}

function renderClock() {
  const total = Math.floor(state.clock);
  const mm = String(Math.floor(total / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  $("#clock").textContent = `${mm}:${ss}`;
  const range = $("#seek");
  if (!seeking) range.value = total;
}

function renderReplayControls() {
  const btn = $("#play");
  btn.textContent = state.playing ? "Pause" : "Lecture";
  btn.setAttribute("aria-pressed", String(state.playing));
  document.querySelectorAll("[data-speed]").forEach((b) => {
    b.setAttribute("aria-pressed", String(Number(b.dataset.speed) === state.speed));
  });
}

// ---------------------------------------------------------------- carte de changement
const kit = (n, cls) => `<span class="kit ${cls}" aria-hidden="true">${n}</span>`;

function subRow(p, kind, value, level) {
  const label = kind === "out" ? "Sort" : "Entre";
  return `
    <a class="sub-row ${kind}" href="#/joueuse/${p.n}">
      <span class="sub-dir">${label}</span>
      ${kit(p.n, kind)}
      <span class="sub-who"><b>${esc(p.name)}</b><small>${esc(M.POS_LABEL[p.pos])}</small></span>
      <span class="sub-val"><b>${value.text}</b><span class="bar ${level}" style="--v:${Math.round(value.v)}"><i></i></span></span>
    </a>`;
}

function boardHTML(recos, { compact = false } = {}) {
  if (!recos.length) {
    const outfield = state.snap.states.filter((s) => s.player.pos !== "GB");
    const tired = outfield.filter((s) => s.status === "out");
    const done = state.subs.filter((x) => x.minute <= state.snap.minute).length;
    const watch = [...outfield].sort((a, b) => a.reserve - b.reserve)[0];
    let note = "Aucun changement conseillé pour l'instant.";
    if (tired.length) {
      const why = done >= M.MAX_SUBS ? `les ${M.MAX_SUBS} changements sont faits` : "plus de remplaçante disponible";
      note = `${tired.length} joueuse${tired.length > 1 ? "s" : ""} à bout, mais ${why}.`;
    } else if (watch && !compact) {
      note += ` La plus entamée : <a href="#/joueuse/${watch.player.n}">n°${watch.player.n}</a>, réserve ${pct(watch.reserve)}.`;
    }
    return `
      <section class="board calm" aria-label="Changements conseillés">
        <header class="board-top"><h2>Changements</h2><span class="board-count muted">${done}/${M.MAX_SUBS} faits</span></header>
        <p class="board-note">${note}</p>
      </section>`;
  }
  const r = recos.find((x) => x.out.n === state.pinned) || recos[0];
  if (!compact) state.pinned = r.out.n;
  const formeLevel = r.in.forme >= 75 ? "ok" : r.in.forme >= 60 ? "watch" : "out";
  return `
    <section class="board alert" aria-label="Changement conseillé">
      <header class="board-top">
        <h2>Changement conseillé</h2>
        <span class="board-min">${r.minute}'</span>
        ${recos.length > 1 ? `<span class="board-count">+${recos.length - 1} autre${recos.length > 2 ? "s" : ""} alerte${recos.length > 2 ? "s" : ""}</span>` : ""}
      </header>
      <div class="sub-pair">
        ${subRow(r.out, "out", { text: `Réserve ${r.reserve} %`, v: r.reserve }, "out")}
        ${subRow(r.in, "in", { text: `Forme ${r.in.forme}`, v: r.in.forme }, formeLevel)}
      </div>
      <p class="board-eta">${M.etaPhrase(r.eta, { html: true })}</p>
      ${compact ? "" : `<p class="board-reason">${esc(r.detail)}</p>`}
      <div class="board-actions">
        <button class="btn primary" data-act="accept" data-out="${r.out.n}">Valider le changement</button>
        <button class="btn" data-act="snooze" data-out="${r.out.n}">Ignorer ${SNOOZE_MIN} min</button>
        <button class="btn link" data-act="why" data-out="${r.out.n}">Pourquoi ?</button>
      </div>
    </section>`;
}

function decisionsHTML() {
  const d = state.decisions;
  const agreed = d.filter((x) => x.decision === "accept").length;
  return `
    <header class="panel-head"><h2>Décisions du staff</h2>
      <span class="meta">${d.length ? `Accord avec l'IA : ${agreed} sur ${d.length}` : "Chaque décision devient un score Langfuse"}</span></header>
    ${d.length ? `<ul class="log">${[...d].sort((a, b) => b.minute - a.minute).map((x) => `
      <li><span class="log-min">${x.minute}'</span>
        <span>n°${x.out} ⇄ n°${x.in}</span>
        <span class="chip ${x.decision === "accept" ? "ok" : "watch"}">${x.decision === "accept" ? "Validé" : "Ignoré"}</span></li>`).join("")}</ul>`
    : `<p class="empty">Validez ou ignorez une alerte : la décision s'affiche ici.</p>`}`;
}

// ---------------------------------------------------------------- vue match
function mountMatch() {
  $("#view").innerHTML = `
    <div class="match-grid">
      <section class="panel pitch-panel">
        <header class="panel-head"><h2>Terrain</h2><span class="meta">Positions GPS rejouées · cliquez une joueuse pour sa fiche</span></header>
        <div id="pitch"></div>
        <p class="legend">
          <span><i class="sw ok"></i>Réserve correcte</span>
          <span><i class="sw watch"></i>À surveiller</span>
          <span><i class="sw out"></i>À sortir</span>
          <span><i class="sw opp"></i>Adversaire</span>
        </p>
      </section>
      <div class="side">
        <div id="board"></div>
        <section class="panel">
          <header class="panel-head"><h2>Réserve des joueuses</h2><span class="meta">Seuil ${M.THRESHOLD} % · tri par urgence</span></header>
          <ol id="squad" class="squad-list"></ol>
        </section>
        <section class="panel" id="decisions"></section>
      </div>
    </div>`;
  // pointerdown : le terrain est redessiné en continu, un « click » perdrait sa cible.
  $("#pitch").addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const g = e.target.closest("[data-n]");
    if (g) location.hash = `#/joueuse/${g.dataset.n}`;
  });
}

function updateMatch() {
  const snap = state.snap;
  keepFocus(() => {
    setHTML($("#board"), boardHTML(snap.recos));
    const rank = { out: 0, watch: 1, ok: 2 };
    const rows = [...snap.states].sort((a, b) => rank[a.status] - rank[b.status] || a.reserve - b.reserve);
    setHTML($("#squad"), rows.map((s) => {
      const eta = M.formatEta(s.eta);
      const st = STATUS[s.status];
      return `<li>
        <a class="squad-row" href="#/joueuse/${s.player.n}" data-focus="row-${s.player.n}">
          <span class="num">${s.player.n}</span>
          <span class="who"><b>${esc(s.player.name)}</b><small>${s.player.pos}${s.entered ? ` · entrée ${s.entered}'` : ""}${state.starred.has(s.player.n) ? " · ★" : ""}</small></span>
          <span class="bar ${st.cls}" style="--v:${Math.round(s.reserve)}"><i></i></span>
          <span class="val">${pct(s.reserve)}</span>
          <span class="chip ${st.cls}">${st.label}</span>
          <span class="eta">${s.status === "ok" ? "" : esc(eta.main)}</span>
        </a></li>`;
    }).join(""));
    setHTML($("#decisions"), decisionsHTML());
  });
}

function drawPitch() {
  const el = $("#pitch");
  if (!el || !state.snap || (el._clock === state.clock && el._snap === state.snap)) return;
  el._clock = state.clock;
  el._snap = state.snap;
  el.innerHTML = pitchSVG(state.snap.states, state.clock / 60);
}

// ---------------------------------------------------------------- vue fiche joueuse
function mountPlayer(n, raw = String(n)) {
  const p = M.byN[n];
  if (!p) { $("#view").innerHTML = `<p class="empty">Aucune joueuse n°${esc(raw)}. <a href="#/effectif">Voir l'effectif</a>.</p>`; return; }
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
        <a class="back" href="#/match">← Match</a>
        <div class="jersey" aria-hidden="true">${p.n}</div>
        <div class="id">
          <h1>${esc(p.name)}</h1>
          <p>${esc(M.POS_LABEL[p.pos])} · ${p.pos} · réf. ${p.code} · ${p.starter ? "titulaire" : "remplaçante"}</p>
        </div>
        <div id="player-status" class="head-status"></div>
        <button class="btn star" data-act="star" data-n="${p.n}" aria-pressed="${state.starred.has(p.n)}">${state.starred.has(p.n) ? "★ Surveillée" : "☆ Surveiller"}</button>
      </header>
      <div class="player-grid">
        <section class="panel live">
          <header class="panel-head"><h2>Pendant le match</h2>
            <div class="tabs" role="tablist" aria-label="Indicateur affiché">
              <button role="tab" data-tab="reserve" aria-selected="${state.liveTab === "reserve"}">Réserve</button>
              <button role="tab" data-tab="hr" aria-selected="${state.liveTab === "hr"}">Cardio</button>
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

function updatePlayer(n) {
  const p = M.byN[n];
  if (!p) return;
  const snap = state.snap;
  const st = snap.byN[n];
  const sub = state.subs.find((s) => (s.out === n || s.in === n));
  keepFocus(() => {
    // Statut
    let status = `<span class="chip">Sur le banc</span>`;
    if (st) status = `<span class="chip ${STATUS[st.status].cls}">${STATUS[st.status].label}</span><span class="head-val">Réserve ${pct(st.reserve)}</span>`;
    else if (sub && sub.out === n && sub.minute <= snap.minute) status = `<span class="chip">Sortie à la ${sub.minute}e</span>`;
    setHTML($("#player-status"), status);

    // Courbe en direct
    const entered = st ? st.entered : (sub && sub.out === n ? 0 : null);
    const end = st ? snap.minute : (sub && sub.out === n ? Math.min(sub.minute, snap.minute) : null);
    if (entered === null || end === null) {
      setHTML($("#live-chart"), `<p class="empty">Pas encore entrée en jeu.</p>`);
      $("#live-caption").textContent = "";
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
        crossing = { x: q.x, y: M.THRESHOLD, label: `~${st.eta.mid} min` };
      }
      setHTML($("#live-chart"), seriesChart({
        width: 640, height: 250, xMin: 0, xMax: Math.max(M.MATCH_MINUTES, end + M.HORIZON),
        yMin: isHR ? 130 : 0, yMax: isHR ? 200 : 100,
        history: hist, forecast: fc, nowX: st ? end : null,
        threshold: isHR ? null : M.THRESHOLD, thresholdLabel: `Seuil ${M.THRESHOLD} %`,
        crossing,
        yTicks: isHR ? [140, 160, 180, 200] : [0, 25, 50, 75, 100],
        xTicks: [0, 15, 30, 45, 60, 75, 90, 105],
        xFmt: (x) => `${x}'`, yFmt: (y) => (isHR ? y : `${y}`),
        label: isHR ? `Fréquence cardiaque de la n°${n} et prévision` : `Réserve de la n°${n} et prévision Timestral`,
      }));
      if (!st) $("#live-caption").textContent = `Sortie à la ${sub.minute}e.`;
      else if (isHR) $("#live-caption").innerHTML = `Cardio actuel <b>${Math.round(st.hr)} bpm</b>. La zone ombrée est la fourchette prévue (q10–q90).`;
      else {
        $("#live-caption").innerHTML = `Réserve <b>${pct(st.reserve)}</b> de son intensité habituelle. ${M.etaPhrase(st.eta, { html: true })}. Zone ombrée : fourchette prévue par Timestral (q10–q90).`;
      }
    }

    // Panneau latéral
    const recos = snap.recos.filter((r) => r.out.n === n);
    setHTML($("#player-side"), st
      ? boardHTML(recos)
      : `<section class="board calm"><header class="board-top"><h2>Changements</h2></header><p class="board-note">${sub && sub.in === n ? `Entrera à la ${sub.minute}e.` : "Pas sur le terrain."}</p></section>`);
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
          <th scope="col">Poste</th>
          <th scope="col">Joueuse</th>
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
    const th = b.closest("th");
    th.setAttribute("aria-sort", b.dataset.sort === key ? (dir > 0 ? "ascending" : "descending") : "none");
  });
  const rows = [...M.PLAYERS].sort((a, b) => (val(a) - val(b)) * dir);
  keepFocus(() => {
    setHTML($("#squad-body"), rows.map((p) => {
      const w = p.wellness, fs = M.formeSeries(p);
      const st = state.snap.byN[p.n];
      const level = p.forme >= 75 ? "ok" : p.forme >= 60 ? "watch" : "out";
      return `<tr>
        <td class="num">${p.n}</td>
        <td>${p.pos}</td>
        <td><a href="#/joueuse/${p.n}" data-focus="sq-${p.n}">${esc(p.name)}</a>${state.starred.has(p.n) ? " ★" : ""}${p.starter ? "" : ` <small>banc</small>`}</td>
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
  const dlg = $("#why");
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
  dlg.showModal();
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
$("#seek").addEventListener("input", (e) => { state.clock = Number(e.target.value); renderClock(); refresh(); });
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
  if (r.view === "player") mountPlayer(r.n, r.raw);
  else if (r.view === "squad") mountSquad();
  else mountMatch();
  refresh(true);
  drawPitch();
  $("#view").focus({ preventScroll: true });
}

function refresh(force = false) {
  const m = minuteNow();
  if (!force && (m === state.minute || pointerHeld)) return;
  state.minute = m;
  state.snap = snapshot(m);
  renderTop();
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
function frame(now) {
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (state.playing) {
    state.clock = Math.min(state.clock + dt * state.speed, M.MATCH_MINUTES * 60);
    if (state.clock >= M.MATCH_MINUTES * 60) { state.playing = false; renderReplayControls(); }
    refresh();
  }
  if (now - lastDraw > 66) { lastDraw = now; drawPitch(); renderClock(); }
  requestAnimationFrame(frame);
}

async function services() {
  const res = await checkServices();
  $("#services").innerHTML = res.map((s) => `<li class="${s.ok ? "up" : "down"}">${s.label}<span class="sr"> : ${s.ok ? "joignable" : "injoignable"}</span></li>`).join("")
    + (LIVE_API ? "" : `<li class="demo">Données de démo</li>`);
}

$("#seek").max = M.MATCH_MINUTES * 60;
window.addEventListener("hashchange", mount);
mount();
renderReplayControls();
renderClock();
services();
requestAnimationFrame(frame);
