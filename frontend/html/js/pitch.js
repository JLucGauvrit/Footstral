// Terrain vu de dessus (105 × 68 m). Tracé réglementaire, jauge circulaire de réserve et étiquette tactique au survol.
import { ballAt, homePosition, awayPositions } from "./mock.js";

const STRIPES = Array.from({ length: 10 }, (_, i) =>
  `<rect x="${i * 10.5}" y="0" width="10.5" height="68" fill="${i % 2 ? "#1b442c" : "#173c26"}"/>`).join("");

const MARKINGS = `
  <rect x="-4" y="-4" width="113" height="76" fill="#0e2618"/>
  ${STRIPES}
  <rect class="goal-net" x="-2.2" y="30.34" width="2.2" height="7.32"/>
  <rect class="goal-net" x="105" y="30.34" width="2.2" height="7.32"/>
  <g class="lines">
    <rect x="0" y="0" width="105" height="68"/>
    <line x1="52.5" y1="0" x2="52.5" y2="68"/>
    <circle cx="52.5" cy="34" r="9.15"/>
    <circle class="spot" cx="52.5" cy="34" r="0.38"/>
    <rect x="0" y="13.84" width="16.5" height="40.32"/>
    <rect x="88.5" y="13.84" width="16.5" height="40.32"/>
    <rect x="0" y="24.84" width="5.5" height="18.32"/>
    <rect x="99.5" y="24.84" width="5.5" height="18.32"/>
    <circle class="spot" cx="11" cy="34" r="0.35"/>
    <circle class="spot" cx="94" cy="34" r="0.35"/>
    <path d="M 16.5 26.69 A 9.15 9.15 0 0 1 16.5 41.31"/>
    <path d="M 88.5 26.69 A 9.15 9.15 0 0 0 88.5 41.31"/>
    <path d="M 1 0 A 1 1 0 0 1 0 1"/>
    <path d="M 0 67 A 1 1 0 0 1 1 68"/>
    <path d="M 104 0 A 1 1 0 0 0 105 1"/>
    <path d="M 105 67 A 1 1 0 0 0 104 68"/>
  </g>`;

const f2 = (v) => v.toFixed(2);
const ARC_R = 2.55;
const ARC_CIRC = 2 * Math.PI * ARC_R;
const shortName = (name = "") => {
  const parts = name.trim().split(/\s+/);
  if (parts.length <= 1) return name.toUpperCase();
  return (parts.slice(-2).join(" ").length <= 10 ? parts.slice(-2).join(" ") : parts[parts.length - 1]).toUpperCase();
};

export function pitchSVG(states, t, focusN) {
  let s = `<svg viewBox="-4 -4 113 76" class="pitch" role="img" aria-label="Positions des joueurs sur le terrain">${MARKINGS}`;
  for (const [x, y] of awayPositions(t)) {
    s += `<circle class="opp" cx="${f2(x)}" cy="${f2(y)}" r="1.45"/>`;
  }
  const pos = states.map((st) => ({ st, p: homePosition(st, t) }));
  const focus = pos.find((o) => o.st.player.n === focusN);

  for (const { st, p: [x, y] } of pos) {
    const fresh = st.status === "ok" && st.reserve >= 85 ? " fresh" : "";
    const isFocus = focus && focus.st === st;
    const pct = Math.max(0, Math.min(100, st.reserve)) / 100;
    const dash = (pct * ARC_CIRC).toFixed(2);
    s += `<g class="pl ${st.status}${fresh}${isFocus ? " focus" : ""}" data-n="${st.player.n}">`;
    if (isFocus) {
      s += `<circle class="ring2" cx="${f2(x)}" cy="${f2(y)}" r="3.15"/>`;
    }
    s += `<circle class="track" cx="${f2(x)}" cy="${f2(y)}" r="${ARC_R}"/>`;
    s += `<circle class="arc" cx="${f2(x)}" cy="${f2(y)}" r="${ARC_R}" stroke-dasharray="${dash} ${ARC_CIRC.toFixed(2)}" transform="rotate(-90 ${f2(x)} ${f2(y)})"/>`;
    s += `<circle class="dot" cx="${f2(x)}" cy="${f2(y)}" r="2"/>`;
    s += `<text class="num" x="${f2(x)}" y="${f2(y + 0.68)}">${st.player.n}</text></g>`;
  }

  const [ballX, ballY] = ballAt(t);
  s += `<circle class="ball" cx="${f2(ballX)}" cy="${f2(ballY)}" r="0.85"/>`;

  // Étiquette tactique centrée au-dessus du joueur survolé (en dessous si près du bord haut).
  if (focus) {
    const [x, y] = focus.p;
    const label = `${shortName(focus.st.player.name)} · ${Math.round(focus.st.reserve)} %`;
    const w = Math.max(21, label.length * 1.38 + 3.2), h = 5.2, gap = 4.5, tip = 1.1;
    const above = y - gap - h > -3.5;
    const bx = Math.max(-3.5, Math.min(108.5 - w, x - w / 2));
    const by = above ? y - gap - h : y + gap;
    const edge = above ? by + h : by;
    const point = above ? edge + tip : edge - tip;
    s += `<g class="callout"><rect x="${f2(bx)}" y="${f2(by)}" width="${w.toFixed(1)}" height="${h}" rx="0.8"/>`;
    s += `<rect class="callout-accent ${focus.st.status}" x="${f2(bx)}" y="${f2(by)}" width="1.1" height="${h}" rx="0.4"/>`;
    s += `<path d="M${f2(x - 1.1)} ${f2(edge)} L${f2(x)} ${f2(point)} L${f2(x + 1.1)} ${f2(edge)} Z"/>`;
    s += `<text x="${f2(bx + w / 2 + 0.4)}" y="${f2(by + 3.45)}">${label}</text></g>`;
  }
  return s + "</svg>";
}

/**
 * Composition sur le terrain (avant match) : chaque poste du 4-3-3 avec sa joueuse,
 * la jauge de forme du matin et, en surbrillance, les postes que la proposition change.
 * `players` : [{ n, x, y, forme, level, label, changed }].
 */
export function lineupSVG(players) {
  let s = `<svg viewBox="-4 -4 113 76" class="pitch lineup" role="group" aria-label="Composition de départ sur le terrain">${MARKINGS}`;
  for (const pl of players) {
    const { x, y } = pl;
    const dash = (Math.max(0, Math.min(100, pl.forme)) / 100 * ARC_CIRC).toFixed(2);
    // Sans n° de l'effectif (joueur vu seulement par l'agent) : pas de fiche à ouvrir.
    const link = pl.n != null ? ` data-n="${pl.n}" tabindex="0" role="link"` : ` role="img"`;
    s += `<g class="pl ${pl.level}${pl.changed ? " focus changed" : ""}"${link} aria-label="${pl.aria}">`;
    if (pl.changed) {
      s += `<circle class="ring2" cx="${f2(x)}" cy="${f2(y)}" r="3.15"/>`;
    }
    s += `<circle class="focus-ring" cx="${f2(x)}" cy="${f2(y)}" r="3.15"/>`;
    s += `<circle class="track" cx="${f2(x)}" cy="${f2(y)}" r="${ARC_R}"/>`;
    s += `<circle class="arc" cx="${f2(x)}" cy="${f2(y)}" r="${ARC_R}" stroke-dasharray="${dash} ${ARC_CIRC.toFixed(2)}" transform="rotate(-90 ${f2(x)} ${f2(y)})"/>`;
    s += `<circle class="dot" cx="${f2(x)}" cy="${f2(y)}" r="2"/>`;
    s += `<text class="num" x="${f2(x)}" y="${f2(y + 0.68)}">${pl.num ?? pl.n}</text>`;
    s += `<text class="pl-label" x="${f2(x)}" y="${f2(y + 5.4)}">${pl.label}</text></g>`;
  }
  return s + "</svg>";
}
