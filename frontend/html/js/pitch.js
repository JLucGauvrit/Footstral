// Terrain vu de dessus (105 × 68 m). La joueuse survolée est mise en avant : halo et étiquette.
import { ballAt, homePosition, awayPositions } from "./mock.js";

const STRIPES = Array.from({ length: 10 }, (_, i) =>
  `<rect x="${i * 10.5}" y="0" width="10.5" height="68" fill="${i % 2 ? "#1b4a32" : "#174129"}"/>`).join("");

const MARKINGS = `
  <defs>
    <radialGradient id="vig" cx="50%" cy="50%" r="72%">
      <stop offset="55%" stop-color="#000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000" stop-opacity=".42"/>
    </radialGradient>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.1"/></filter>
  </defs>
  <rect x="-4" y="-4" width="113" height="76" fill="#123222"/>
  ${STRIPES}
  <rect x="0" y="0" width="105" height="68" fill="url(#vig)"/>
  <g class="lines">
    <rect x="0" y="0" width="105" height="68"/>
    <line x1="52.5" y1="0" x2="52.5" y2="68"/>
    <circle cx="52.5" cy="34" r="9.15"/>
    <rect x="0" y="13.85" width="16.5" height="40.3"/>
    <rect x="88.5" y="13.85" width="16.5" height="40.3"/>
    <rect x="0" y="24.85" width="5.5" height="18.3"/>
    <rect x="99.5" y="24.85" width="5.5" height="18.3"/>
  </g>`;

const f2 = (v) => v.toFixed(2);

export function pitchSVG(states, t, focusN) {
  let s = `<svg viewBox="-4 -4 113 76" class="pitch" role="img" aria-label="Positions des joueuses sur le terrain">${MARKINGS}`;
  for (const [x, y] of awayPositions(t)) {
    s += `<circle class="opp" cx="${f2(x)}" cy="${f2(y)}" r="1.5"/>`;
  }
  const pos = states.map((st) => ({ st, p: homePosition(st, t) }));
  const focus = pos.find((o) => o.st.player.n === focusN);

  for (const { st, p: [x, y] } of pos) {
    const fresh = st.status === "ok" && st.reserve >= 85 ? " fresh" : "";
    const isFocus = focus && focus.st === st;
    s += `<g class="pl ${st.status}${fresh}${isFocus ? " focus" : ""}" data-n="${st.player.n}">`;
    if (isFocus) {
      s += `<circle class="aura" cx="${f2(x)}" cy="${f2(y)}" r="3.7" filter="url(#glow)"/>`;
      s += `<circle class="ring2" cx="${f2(x)}" cy="${f2(y)}" r="3.15"/>`;
    }
    s += `<circle class="ring" cx="${f2(x)}" cy="${f2(y)}" r="2.55"/>`;
    s += `<circle class="dot" cx="${f2(x)}" cy="${f2(y)}" r="2"/>`;
    s += `<text class="num" x="${f2(x)}" y="${f2(y + 0.7)}">${st.player.n}</text></g>`;
  }

  const [ballX, ballY] = ballAt(t);
  s += `<circle class="ball" cx="${f2(ballX)}" cy="${f2(ballY)}" r="0.85"/>`;

  // Étiquette centrée au-dessus de la joueuse survolée (en dessous si elle est collée au bord haut).
  if (focus) {
    const [x, y] = focus.p;
    const w = 15.5, h = 5.2, gap = 4.4, tip = 1.2;
    const above = y - gap - h > -3.5;
    const bx = Math.max(-3.5, Math.min(108.5 - w, x - w / 2));
    const by = above ? y - gap - h : y + gap;
    const edge = above ? by + h : by;
    const point = above ? edge + tip : edge - tip;
    s += `<g class="callout"><rect x="${f2(bx)}" y="${f2(by)}" width="${w}" height="${h}" rx="1"/>`;
    s += `<path d="M${f2(x - 1.1)} ${f2(edge)} L${f2(x)} ${f2(point)} L${f2(x + 1.1)} ${f2(edge)} Z"/>`;
    s += `<text x="${f2(bx + w / 2)}" y="${f2(by + 3.55)}">n°${focus.st.player.n} · ${Math.round(focus.st.reserve)} %</text></g>`;
  }
  return s + "</svg>";
}
