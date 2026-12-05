// Portrait générique (buste en maillot), décliné par joueuse : teint et cheveux stables.
const SKIN = ["#f1cfb3", "#e0b896", "#c99a7c", "#a7765a", "#7d5440", "#5c3b2b"];
const HAIR = ["#2a1c15", "#4a2f1f", "#7a4b28", "#c8955a", "#151112", "#3b2a22"];
const KIT = { home: "#2f9d62", out: "#d9473d", in: "#2f9d62" };

export function avatar(n, kind = "home", size = 36) {
  const skin = SKIN[(n * 7) % SKIN.length];
  const hair = HAIR[(n * 5 + 2) % HAIR.length];
  const kit = KIT[kind] || KIT.home;
  const long = n % 3 !== 0; // cheveux attachés ou courts
  return `<svg class="avatar" viewBox="0 0 40 40" width="${size}" height="${size}" aria-hidden="true">
    ${long ? `<path d="M11.5 17 C11 26 14 28 20 28 C26 28 29 26 28.5 17 Z" fill="${hair}"/>` : ""}
    <rect x="17" y="22" width="6" height="7" rx="2" fill="${skin}" filter="brightness(.88)"/>
    <ellipse cx="20" cy="16.5" rx="6.6" ry="7.4" fill="${skin}"/>
    <path d="M13.2 15.8 C13 9.2 18 7.6 20.6 7.7 C25.5 7.9 27.4 11.4 26.8 15.8 C25 12.6 22 11.6 20 11.6 C17.6 11.6 15 12.8 13.2 15.8 Z" fill="${hair}"/>
    <path d="M4 40 C4.5 31.5 10 28.2 16 27.4 L20 30.6 L24 27.4 C30 28.2 35.5 31.5 36 40 Z" fill="${kit}"/>
    <path d="M16 27.4 L20 31.2 L24 27.4" fill="none" stroke="#f4f7f5" stroke-width="1.3" stroke-linejoin="round"/>
  </svg>`;
}
