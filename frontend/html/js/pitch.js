// Terrain vu de dessus (105 × 68 m). La joueuse « focalisée » (survolée, sinon la plus
// entamée) est mise en avant : halo, étiquette et liens vers ses partenaires proches.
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
    s += `<circle class="opp" cx="${f2(x)}" cy="${f2(y)}" r="1.35"/>`;
  }
  const pos = states.map((st) => ({ st, p: homePosition(st, t) }));
  const focus = pos.find((o) => o.st.player.n === focusN);

  if (focus) {
    const near = pos.filter((o) => o !== focus)
      .map((o) => ({ o, d: Math.hypot(o.p[0] - focus.p[0], o.p[1] - focus.p[1]) }))
      .sort((a, b) => a.d - b.d).slice(0, 4);
    for (const { o } of near) {
      s += `<line class="link" x1="${f2(focus.p[0])}" y1="${f2(focus.p[1])}" x2="${f2(o.p[0])}" y2="${f2(o.p[1])}"/>`;
    }
  }

  for (const { st, p: [x, y] } of pos) {
    const fresh = st.status === "ok" && st.reserve >= 85 ? " fresh" : "";
    const isFocus = focus && focus.st === st;
    s += `<g class="pl ${st.status}${fresh}${isFocus ? " focus" : ""}" data-n="${st.player.n}">`;
    if (isFocus) {
      s += `<circle class="aura" cx="${f2(x)}" cy="${f2(y)}" r="4.6" filter="url(#glow)"/>`;
      s += `<circle class="ring2" cx="${f2(x)}" cy="${f2(y)}" r="3.9"/>`;
    }
    s += `<circle class="ring" cx="${f2(x)}" cy="${f2(y)}" r="3.25"/>`;
    s += `<circle class="dot" cx="${f2(x)}" cy="${f2(y)}" r="2.55"/>`;
    s += `<text class="num" x="${f2(x)}" y="${f2(y + 0.85)}">${st.player.n}</text></g>`;
  }

  if (focus) {
    const [x, y] = focus.p;
    const w = 15.5, h = 5.2;
    const left = x - w - 5 > -3;              // étiquette à gauche si la place le permet
    const bx = left ? x - w - 5 : x + 5;
    const by = y - h / 2;
    s += `<g class="callout"><rect x="${f2(bx)}" y="${f2(by)}" width="${w}" height="${h}" rx="1"/>`;
    s += `<path d="M${f2(bx + w / 2 - 1.1)} ${f2(by + h)} L${f2(bx + w / 2)} ${f2(by + h + 1.2)} L${f2(bx + w / 2 + 1.1)} ${f2(by + h)} Z"/>`;
    s += `<text x="${f2(bx + w / 2)}" y="${f2(by + 3.55)}">n°${focus.st.player.n} · ${Math.round(focus.st.reserve)} %</text></g>`;
  }

  const [bx, by] = ballAt(t);
  s += `<circle class="ball" cx="${f2(bx)}" cy="${f2(by)}" r="0.85"/>`;
  return s + "</svg>";
}
