// Player portrait: local photo in img/players/<n>.jpg with an SVG fallback when unavailable.
const KIT = { home: "#249661", out: "#e5484d", in: "#249661" };

export function avatar(n, kind = "home", size = 36) {
  const kit = KIT[kind] || KIT.home;
  const fallback = `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#191e26"/><text x="20" y="25" text-anchor="middle" fill="${kit}" font-family="sans-serif" font-weight="700" font-size="15">${n}</text></svg>`
  )}`;
  return `<img class="avatar ${kind}" src="img/players/${n}.jpg" alt="" width="${size}" height="${size}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${fallback}'">`;
}
