// Terrain vu de dessus (105 × 68 m), joueuses colorées par niveau de réserve.
import { ballAt, homePosition, awayPositions } from "./mock.js";

const MARKINGS = `
  <rect class="turf" x="0" y="0" width="105" height="68"/>
  ${Array.from({ length: 7 }, (_, i) => `<rect class="stripe" x="${i * 15}" y="0" width="7.5" height="68"/>`).join("")}
  <g class="lines">
    <rect x="0.5" y="0.5" width="104" height="67"/>
    <line x1="52.5" y1="0.5" x2="52.5" y2="67.5"/>
    <circle cx="52.5" cy="34" r="9.15"/>
    <rect x="0.5" y="13.85" width="16.5" height="40.3"/>
    <rect x="88" y="13.85" width="16.5" height="40.3"/>
    <rect x="0.5" y="24.85" width="5.5" height="18.3"/>
    <rect x="99" y="24.85" width="5.5" height="18.3"/>
  </g>`;

/** states : états des joueuses de l'équipe à la minute entière ; t : minute continue. */
export function pitchSVG(states, t) {
  let s = `<svg viewBox="-1 -1 107 70" class="pitch" role="img" aria-label="Positions des joueuses sur le terrain">${MARKINGS}`;
  for (const [x, y] of awayPositions(t)) {
    s += `<circle class="opp" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="1.5"/>`;
  }
  const labels = [];
  for (const st of states) {
    const [x, y] = homePosition(st, t);
    const n = st.player.n;
    s += `<g class="pl ${st.status}" data-n="${n}">`;
    if (st.status !== "ok") s += `<circle class="halo" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="3.4"/>`;
    s += `<circle class="dot" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="2.1"/>`;
    s += `<text class="num" x="${x.toFixed(2)}" y="${(y + 0.85).toFixed(2)}">${n}</text></g>`;
    if (st.status === "out") labels.push({ x, y, n, r: Math.round(st.reserve) });
  }
  for (const l of labels) {
    const above = l.y > 10;
    const ly = above ? l.y - 6.5 : l.y + 8.5;
    s += `<g class="callout" data-n="${l.n}"><line x1="${l.x}" y1="${above ? l.y - 3 : l.y + 3}" x2="${l.x}" y2="${above ? ly + 1 : ly - 3.2}"/>`;
    s += `<rect x="${l.x - 7.5}" y="${ly - 3.4}" width="15" height="4.6" rx="0.8"/>`;
    s += `<text x="${l.x}" y="${ly}">n°${l.n} · ${l.r} %</text></g>`;
  }
  const [bx, by] = ballAt(t);
  s += `<circle class="ball" cx="${bx.toFixed(2)}" cy="${by.toFixed(2)}" r="0.9"/>`;
  return s + "</svg>";
}
