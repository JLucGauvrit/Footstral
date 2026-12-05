// Graphiques SVG sans dépendance : historique avec dégradé, zone critique sous seuil, cône de prévision et inspection au survol.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
let gradSeq = 0;

function layout(o) {
  const W = o.width || 640, H = o.height || 240;
  const L = 12, R = 42, T = 22, B = 28;
  const cy = (y) => Math.max(o.yMin, Math.min(o.yMax, y));
  const sx = (x) => L + ((x - o.xMin) / (o.xMax - o.xMin)) * (W - L - R);
  const sy = (y) => T + (1 - (cy(y) - o.yMin) / (o.yMax - o.yMin)) * (H - T - B);
  return { W, H, L, R, T, B, cy, sx, sy };
}

/**
 * history  : [{x, y}]
 * forecast : [{x, q10, q50, q90}] (le premier point est « maintenant »)
 */
export function seriesChart(o) {
  const { W, H, L, R, T, B, sx, sy } = layout(o);
  const pt = (x, y) => `${sx(x).toFixed(1)},${sy(y).toFixed(1)}`;
  const gid = `hist-grad-${++gradSeq}`;
  let s = `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${esc(o.label)}">`;
  s += `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0%" stop-color="#2ec27e" stop-opacity="0.22"/>`
    + `<stop offset="100%" stop-color="#2ec27e" stop-opacity="0.01"/>`
    + `</linearGradient></defs>`;

  if (o.threshold != null && o.threshold > o.yMin) {
    const ty = sy(o.threshold);
    const by = sy(o.yMin);
    s += `<rect class="zone-crit" x="${L}" y="${ty.toFixed(1)}" width="${W - L - R}" height="${Math.max(0, by - ty).toFixed(1)}"/>`;
  }

  for (const y of o.yTicks) {
    s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${sy(y)}" y2="${sy(y)}"/>`;
    s += `<text class="tick" x="${W - R + 7}" y="${sy(y) + 4}" text-anchor="start">${esc(o.yFmt ? o.yFmt(y) : y)}</text>`;
  }
  for (const x of o.xTicks.filter((v) => v >= o.xMin && v <= o.xMax)) {
    s += `<text class="tick" x="${sx(x)}" y="${H - 8}" text-anchor="middle">${esc(o.xFmt ? o.xFmt(x) : x)}</text>`;
  }
  if (o.threshold != null) {
    s += `<line class="thr" x1="${L}" x2="${W - R}" y1="${sy(o.threshold)}" y2="${sy(o.threshold)}"/>`;
    s += `<text class="thr-label" x="${L + 6}" y="${sy(o.threshold) - 6}">${esc(o.thresholdLabel || "Seuil")}</text>`;
  }
  if (o.forecast && o.forecast.length > 1) {
    const up = o.forecast.map((p) => pt(p.x, p.q90));
    const lo = [...o.forecast].reverse().map((p) => pt(p.x, p.q10));
    s += `<polygon class="cone" points="${[...up, ...lo].join(" ")}"/>`;
    s += `<polyline class="median" points="${o.forecast.map((p) => pt(p.x, p.q50)).join(" ")}"/>`;
  }
  if (o.history && o.history.length) {
    const linePts = o.history.map((p) => pt(p.x, p.y)).join(" ");
    if (o.history.length > 1) {
      const first = o.history[0], last = o.history[o.history.length - 1];
      const baseY = sy(o.yMin).toFixed(1);
      const areaPts = `${sx(first.x).toFixed(1)},${baseY} ${linePts} ${sx(last.x).toFixed(1)},${baseY}`;
      s += `<polygon class="hist-area" fill="url(#${gid})" points="${areaPts}"/>`;
    }
    s += `<polyline class="hist" points="${linePts}"/>`;
  }
  if (o.nowX != null) {
    s += `<line class="now" x1="${sx(o.nowX)}" x2="${sx(o.nowX)}" y1="${T - 6}" y2="${H - B}"/>`;
    const anchor = sx(o.nowX) > W - R - 80 ? "end" : "start";
    s += `<text class="now-label" x="${sx(o.nowX) + (anchor === "start" ? 5 : -5)}" y="${T - 10 + 8}" text-anchor="${anchor}">${esc(o.nowLabel || "Maintenant")}</text>`;
  }
  if (o.crossing) {
    s += `<circle class="cross" cx="${sx(o.crossing.x)}" cy="${sy(o.crossing.y)}" r="4.5"/>`;
    if (o.crossing.label) {
      const anchor = sx(o.crossing.x) > W - R - 110 ? "end" : "middle";
      s += `<text class="cross-label" x="${sx(o.crossing.x)}" y="${sy(o.crossing.y) + 19}" text-anchor="${anchor}">${esc(o.crossing.label)}</text>`;
    }
  }
  s += `<g class="hover-layer" hidden><line class="hover-line" y1="${T}" y2="${H - B}"/><circle class="hover-dot" r="3.5"/></g>`;
  return s + "</svg>";
}

/** Active l'inspection au survol sur un conteneur `.chart-box` sans recréer les écouteurs. */
export function bindChartHover(box, opts) {
  if (!box) return;
  box._chartOpts = opts;
  if (box._hoverBound) return;
  box._hoverBound = true;

  let tip = box.querySelector(".chart-tip");
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "chart-tip";
    tip.hidden = true;
    box.append(tip);
  }

  const hide = () => {
    const hl = box.querySelector(".hover-layer");
    if (hl) hl.setAttribute("hidden", "");
    tip.hidden = true;
  };

  box.addEventListener("pointermove", (e) => {
    const o = box._chartOpts;
    const svg = box.querySelector("svg.chart");
    if (!o || !svg) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const { W, L, R, sx, sy } = layout(o);
    const vx = ((e.clientX - rect.left) / rect.width) * W;
    if (vx < L || vx > W - R) { hide(); return; }
    const xRaw = o.xMin + ((vx - L) / (W - L - R)) * (o.xMax - o.xMin);

    const pts = [];
    for (const h of o.history || []) pts.push({ x: h.x, y: h.y, kind: "obs" });
    for (const f of o.forecast || []) {
      if (pts.length && f.x === pts[pts.length - 1].x) continue;
      pts.push({ x: f.x, y: f.q50, q10: f.q10, q90: f.q90, kind: "fc" });
    }
    if (!pts.length) { hide(); return; }

    let best = pts[0], bd = Math.abs(pts[0].x - xRaw);
    for (const p of pts) {
      const d = Math.abs(p.x - xRaw);
      if (d < bd) { bd = d; best = p; }
    }

    const cx = sx(best.x), cyPos = sy(best.y);
    const hl = svg.querySelector(".hover-layer");
    if (hl) {
      const line = hl.querySelector(".hover-line");
      const dot = hl.querySelector(".hover-dot");
      line.setAttribute("x1", cx.toFixed(1));
      line.setAttribute("x2", cx.toFixed(1));
      dot.setAttribute("cx", cx.toFixed(1));
      dot.setAttribute("cy", cyPos.toFixed(1));
      hl.removeAttribute("hidden");
    }

    const xTxt = o.xFmt ? o.xFmt(best.x) : String(best.x);
    const unit = o.unit || "";
    if (best.kind === "fc") {
      tip.textContent = `${xTxt} · prév. ${Math.round(best.y)}${unit} (${Math.round(best.q10)}–${Math.round(best.q90)})`;
    } else {
      tip.textContent = `${xTxt} · ${Math.round(best.y)}${unit}`;
    }
    tip.hidden = false;
  });

  box.addEventListener("pointerleave", hide);
}

/** Petite courbe pour les tableaux : historique + cône. */
export function sparkline({ history, forecast, yMin = 0, yMax = 100, threshold, label }) {
  const W = 96, H = 26, P = 2;
  const xs = [...history.map((p) => p.x), ...forecast.map((p) => p.x)];
  const xMin = Math.min(...xs), xMax = Math.max(...xs);
  const sx = (x) => P + ((x - xMin) / (xMax - xMin)) * (W - 2 * P);
  const sy = (y) => P + (1 - (Math.max(yMin, Math.min(yMax, y)) - yMin) / (yMax - yMin)) * (H - 2 * P);
  const pt = (x, y) => `${sx(x).toFixed(1)},${sy(y).toFixed(1)}`;
  let s = `<svg viewBox="0 0 ${W} ${H}" class="spark" role="img" aria-label="${esc(label)}">`;
  if (threshold != null) s += `<line class="thr" x1="0" x2="${W}" y1="${sy(threshold)}" y2="${sy(threshold)}"/>`;
  const up = forecast.map((p) => pt(p.x, p.q90));
  const lo = [...forecast].reverse().map((p) => pt(p.x, p.q10));
  s += `<polygon class="cone" points="${[...up, ...lo].join(" ")}"/>`;
  s += `<polyline class="median" points="${forecast.map((p) => pt(p.x, p.q50)).join(" ")}"/>`;
  s += `<polyline class="hist" points="${history.map((p) => pt(p.x, p.y)).join(" ")}"/>`;
  return s + "</svg>";
}
