/*
 * Land zu Koordinaten, ohne Netz: Grenzen aus Natural Earth (gemeinfrei), vereinfacht von tools/laender.py nach laender.json
 * (in Europa auf etwa 400 m, Küsten gröber). Liegt ein Ort außerhalb aller Umrisse (Ufer, kleine Insel), zählt das nächste Land
 * bis NAH_KM. Die Datei lädt erst, wenn sie gebraucht wird, und liegt danach offline vor (sw.js).
 */
const NAH_KM = 15;
let laden = null, laender = null;

/** laender.json → [{ code, ringe: [{ x: Float64Array, y: Float64Array, w, s, o, n }], w, s, o, n }], kleine Länder zuerst */
function aufbereiten(roh) {
  return Object.entries(roh).map(([code, ringe]) => {
    const r = ringe.map((flach) => {
      const n = flach.length / 2, x = new Float64Array(n), y = new Float64Array(n);
      let vx = 0, vy = 0;
      let w = Infinity, o = -Infinity, s = Infinity, nord = -Infinity;
      for (let i = 0; i < n; i++) {
        vx += flach[2 * i]; vy += flach[2 * i + 1]; x[i] = vx / 1000; y[i] = vy / 1000;
        w = Math.min(w, x[i]); o = Math.max(o, x[i]); s = Math.min(s, y[i]); nord = Math.max(nord, y[i]);
      }
      return { x, y, w, o, s, n: nord };
    });
    const l = { code, ringe: r, w: Infinity, o: -Infinity, s: Infinity, n: -Infinity };
    for (const q of r) { l.w = Math.min(l.w, q.w); l.o = Math.max(l.o, q.o); l.s = Math.min(l.s, q.s); l.n = Math.max(l.n, q.n); }
    return l;
  }).sort((a, b) => (a.o - a.w) * (a.n - a.s) - (b.o - b.w) * (b.n - b.s)); // kleine zuerst: Enklaven (Vatikan, San Marino) gewinnen
}

/** Grenzen laden (einmal); schlägt es fehl, gibt landVon "" zurück und der nächste Aufruf versucht es erneut. */
export function laenderLaden() {
  laden ||= fetch(new URL("laender.json?v=1", import.meta.url)).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }).then((roh) => (laender = aufbereiten(roh))).catch((e) => { laden = null; throw e; });
  return laden;
}

const drin = (r, lon, lat) => {
  let innen = false;
  for (let i = 0, j = r.x.length - 1; i < r.x.length; j = i++) {
    if ((r.y[i] > lat) !== (r.y[j] > lat) && lon < ((r.x[j] - r.x[i]) * (lat - r.y[i])) / (r.y[j] - r.y[i]) + r.x[i]) innen = !innen;
  }
  return innen;
};

/** Abstand Punkt–Ring in km (näherungsweise, flach mit cos(Breite)). */
function abstand(r, lon, lat) {
  const k = Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (let i = 0, j = r.x.length - 1; i < r.x.length; j = i++) {
    const ax = (r.x[j] - lon) * k, ay = r.y[j] - lat, bx = (r.x[i] - lon) * k, by = r.y[i] - lat;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    best = Math.min(best, (ax + t * dx) ** 2 + (ay + t * dy) ** 2);
  }
  return Math.sqrt(best) * 111.2;
}

/** ISO-Code (z. B. "IT") oder "", wenn die Grenzen noch nicht geladen sind oder kein Land nah genug ist. */
export function landVon(lat, lon) {
  if (!laender || typeof lat !== "number" || typeof lon !== "number") return "";
  for (const l of laender) {
    if (lon < l.w || lon > l.o || lat < l.s || lat > l.n) continue;
    let innen = false;
    for (const r of l.ringe) if (lon >= r.w && lon <= r.o && lat >= r.s && lat <= r.n && drin(r, lon, lat)) innen = !innen;
    if (innen) return l.code;
  }
  const rand = NAH_KM / 111.2 / Math.max(0.2, Math.cos((lat * Math.PI) / 180)); // Grad Länge, großzügig
  let best = { code: "", km: NAH_KM };
  for (const l of laender) {
    if (lon < l.w - rand || lon > l.o + rand || lat < l.s - NAH_KM / 111.2 || lat > l.n + NAH_KM / 111.2) continue;
    for (const r of l.ringe) {
      if (lon < r.w - rand || lon > r.o + rand || lat < r.s - NAH_KM / 111.2 || lat > r.n + NAH_KM / 111.2) continue;
      const d = abstand(r, lon, lat);
      if (d < best.km) best = { code: l.code, km: d };
    }
  }
  return best.code;
}

/** Land samt Laden der Grenzen; ohne Grenzen (offline beim ersten Mal) "". */
export async function landSuchen(lat, lon) {
  try { await laenderLaden(); } catch (e) { return ""; }
  return landVon(lat, lon);
}

const namen = (() => { try { return new Intl.DisplayNames(["de"], { type: "region" }); } catch (e) { return null; } })();
/** „IT“ → „Italien“ (ohne Intl.DisplayNames: der Code). */
export const landName = (code) => { if (!code) return ""; try { return namen?.of(code) || code; } catch (e) { return code; } };
