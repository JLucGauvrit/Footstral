// Vrai match rejoué : positions des 22 joueurs et du ballon suivies par Metrica Sports
// (données d'exemple anonymisées, match 2), réduites à 5 images/s par frontend/tools/build_match.py.
// Notre équipe attaque toujours vers x = 105.

let meta = null;
let data = null;     // Int16Array : [image][entité][x, y] en décimètres
let stride = 0;

export async function loadMatch(base = "data/") {
  try {
    const [m, bin] = await Promise.all([
      fetch(`${base}match.json`).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
      fetch(`${base}match.bin`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(r.status))),
    ]);
    meta = m;
    data = new Int16Array(bin);
    stride = (m.entities.home + m.entities.away + m.entities.ball) * 2;
    return meta;
  } catch (err) {
    console.warn("Match réel indisponible, positions simulées.", err);
    return null;
  }
}

export const realMatch = () => meta;

function sample(frame, ent) {
  const i = frame * stride + ent * 2;
  const x = data[i];
  return x === meta.missing ? null : [x / meta.scale, data[i + 1] / meta.scale];
}

// Position interpolée entre deux images ; null si l'entité n'est pas sur le terrain.
function at(ent, seconds) {
  const f = Math.max(0, Math.min(meta.frames - 1, seconds * meta.fps));
  const a = Math.floor(f), b = Math.min(meta.frames - 1, a + 1), u = f - a;
  const pa = sample(a, ent), pb = sample(b, ent);
  if (!pa || !pb) return pa || pb;
  return [pa[0] + (pb[0] - pa[0]) * u, pa[1] + (pb[1] - pa[1]) * u];
}

/** Position du poste `slot` (0–10, ordre de STARTERS) à `seconds` de jeu. */
export const homeAt = (slot, seconds) => at(slot, seconds);

/** Adversaires présents sur le terrain. */
export function awayAt(seconds) {
  const out = [];
  for (let j = 0; j < meta.entities.away; j++) {
    const p = at(meta.entities.home + j, seconds);
    if (p) out.push(p);
  }
  return out;
}

export const ballAtReal = (seconds) => at(meta.entities.home + meta.entities.away, seconds);
