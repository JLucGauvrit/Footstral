// Graphiques SVG sans dépendance : historique, prévision en cône, seuil.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/**
 * history  : [{x, y}]
 * forecast : [{x, q10, q50, q90}] (le premier point est « maintenant »)
 */
export function seriesChart(o) {
  const W = o.width || 640, H = o.height || 240;
  const L = 40, R = 16, T = 22, B = 28;
  const cy = (y) => Math.max(o.yMin, Math.min(o.yMax, y));
  const sx = (x) => L + ((x - o.xMin) / (o.xMax - o.xMin)) * (W - L - R);
  const sy = (y) => T + (1 - (cy(y) - o.yMin) / (o.yMax - o.yMin)) * (H - T - B);
  const pt = (x, y) => `${sx(x).toFixed(1)},${sy(y).toFixed(1)}`;
  let s = `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${esc(o.label)}">`;

  for (const y of o.yTicks) {
    s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${sy(y)}" y2="${sy(y)}"/>`;
    s += `<text class="tick" x="${L - 7}" y="${sy(y) + 4}" text-anchor="end">${esc(o.yFmt ? o.yFmt(y) : y)}</text>`;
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
    s += `<polyline class="hist" points="${o.history.map((p) => pt(p.x, p.y)).join(" ")}"/>`;
  }
  if (o.nowX != null) {
    s += `<line class="now" x1="${sx(o.nowX)}" x2="${sx(o.nowX)}" y1="${T - 6}" y2="${H - B}"/>`;
    const anchor = sx(o.nowX) > W - 90 ? "end" : "start";
    s += `<text class="now-label" x="${sx(o.nowX) + (anchor === "start" ? 5 : -5)}" y="${T - 10 + 8}" text-anchor="${anchor}">${esc(o.nowLabel || "Maintenant")}</text>`;
  }
  if (o.crossing) {
    s += `<circle class="cross" cx="${sx(o.crossing.x)}" cy="${sy(o.crossing.y)}" r="5"/>`;
    if (o.crossing.label) {
      const anchor = sx(o.crossing.x) > W - 120 ? "end" : "middle";
      s += `<text class="cross-label" x="${sx(o.crossing.x)}" y="${sy(o.crossing.y) + 20}" text-anchor="${anchor}">${esc(o.crossing.label)}</text>`;
    }
  }
  return s + "</svg>";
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
