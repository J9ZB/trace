import { tr } from "./i18n";

/** Small map helpers on a sphere (good to about 0.5 %). For drawing only: every measured value comes from the backend. */

const R = 6_371_008.8;
const rad = Math.PI / 180;

export type LonLat = [number, number];

export function destination([lon, lat]: LonLat, bearing: number, metres: number): LonLat {
  const d = metres / R;
  const [b, p] = [bearing * rad, lat * rad];
  const p2 = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(b));
  const dl = Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(p2));
  return [lon + dl / rad, p2 / rad]; // not wrapped, so a line over the date line stays one piece
}

export function circle(centre: LonLat, metres: number, steps = 96): LonLat[] {
  return Array.from({ length: steps + 1 }, (_, i) => destination(centre, ((i % steps) * 360) / steps, metres));
}

/** Longitude and latitude to 0..1 web map units (y grows to the south). */
export function toUnit([lon, lat]: LonLat): [number, number] {
  return [lon / 360 + 0.5, 0.5 - Math.asinh(Math.tan(lat * rad)) / (2 * Math.PI)];
}

/** Metres on the ground per web map unit at this latitude (web map projection, sphere of 6378137 m). */
export function unitMetres(lat: number): number {
  return 2 * Math.PI * 6378137 * Math.cos(lat * rad);
}

/** the eight directions, from north round by east */
export const COMPASS = [tr("N"), tr("NE"), tr("E"), tr("SE"), tr("S"), tr("SW"), tr("W"), tr("NW")];
export function compass(az: number): string {
  return COMPASS[Math.round((((az % 360) + 360) % 360) / 45) % 8];
}

export function formatDistance(m: number): string {
  return m < 1000 ? tr("{0} m", Math.round(m)) : tr("{0} km", (m / 1000).toFixed(m < 10_000 ? 2 : 1));
}

const A = 6378137;
const F = 1 / 298.257223563;
const B = A * (1 - F);

/**
 * Distance on the WGS84 ellipsoid (Vincenty 1975) and the direction at the first point, for lines that are still being
 * drawn. Saved lines carry the backend's values (pyproj). Two points almost opposite each other on the globe do not
 * settle: those get the value on a sphere.
 */
export function measureLine([lon1, lat1]: LonLat, [lon2, lat2]: LonLat): { m: number; bearing: number } {
  const L = (((((lon2 - lon1) % 360) + 540) % 360) - 180) * rad;
  const [u1, u2] = [Math.atan((1 - F) * Math.tan(lat1 * rad)), Math.atan((1 - F) * Math.tan(lat2 * rad))];
  const [s1, c1, s2, c2] = [Math.sin(u1), Math.cos(u1), Math.sin(u2), Math.cos(u2)];
  let l = L;
  for (let i = 0; i < 100; i++) {
    const [sl, cl] = [Math.sin(l), Math.cos(l)];
    const sinS = Math.hypot(c2 * sl, c1 * s2 - s1 * c2 * cl);
    if (sinS === 0) return { m: 0, bearing: 0 };
    const cosS = s1 * s2 + c1 * c2 * cl;
    const s = Math.atan2(sinS, cosS);
    const sinA = (c1 * c2 * sl) / sinS;
    const cos2A = 1 - sinA * sinA;
    const cosM = cos2A ? cosS - (2 * s1 * s2) / cos2A : 0;
    const C = (F / 16) * cos2A * (4 + F * (4 - 3 * cos2A));
    const next = L + (1 - C) * F * sinA * (s + C * sinS * (cosM + C * cosS * (2 * cosM * cosM - 1)));
    if (Math.abs(next - l) < 1e-12) {
      const k = (cos2A * (A * A - B * B)) / (B * B);
      const a = 1 + (k / 16384) * (4096 + k * (-768 + k * (320 - 175 * k)));
      const b = (k / 1024) * (256 + k * (-128 + k * (74 - 47 * k)));
      const d = b * sinS * (cosM + (b / 4) * (cosS * (2 * cosM * cosM - 1) - (b / 6) * cosM * (4 * sinS * sinS - 3) * (4 * cosM * cosM - 3)));
      return { m: B * a * (s - d), bearing: (Math.atan2(c2 * sl, c1 * s2 - s1 * c2 * cl) / rad + 360) % 360 };
    }
    l = next;
  }
  const p = (x: number) => x * rad;
  const h = Math.sin(p(lat2 - lat1) / 2) ** 2 + Math.cos(p(lat1)) * Math.cos(p(lat2)) * Math.sin(L / 2) ** 2;
  const y = Math.sin(L) * Math.cos(p(lat2));
  return { m: 2 * R * Math.asin(Math.min(1, Math.sqrt(h))), bearing: (Math.atan2(y, Math.cos(p(lat1)) * Math.sin(p(lat2)) - Math.sin(p(lat1)) * Math.cos(p(lat2)) * Math.cos(L)) / rad + 360) % 360 };
}

/** The shortest way over the globe as a line to draw. Longitudes run on over the date line, so it stays one piece. */
export function shortestWay(a: LonLat, b: LonLat): LonLat[] {
  const { m, bearing } = measureLine(a, b);
  const steps = Math.min(64, Math.ceil(m / 40_000));
  const end: LonLat = [b[0] + 360 * Math.round((a[0] - b[0]) / 360), b[1]];
  const out: LonLat[] = [a];
  for (let i = 1; i < steps; i++) {
    const p = destination(a, bearing, (m * i) / steps);
    // the sphere ends a little beside the exact end point: spread that over the line
    const s = destination(a, bearing, m);
    out.push([p[0] + ((end[0] - s[0]) * i) / steps, p[1] + ((end[1] - s[1]) * i) / steps]);
  }
  out.push(end);
  return out;
}

/** "12.2 m", "19,290.99 m", "1,234.6 km": exact while it is useful to be exact. */
export function formatLength(m: number): string {
  const f = (v: number, d: number) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  if (m < 1000) return tr("{0} m", f(m, 1));
  return m < 100_000 ? tr("{0} m", f(m, 2)) : tr("{0} km", f(m / 1000, 1));
}

export function formatArea(m2: number): string {
  const f = (v: number, d: number) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  return m2 < 100_000 ? `${f(m2, 1)} m²` : `${f(m2 / 1e6, m2 < 1e8 ? 3 : 1)} km²`;
}

export const formatDecimal = (lat: number, lon: number) => `${lat.toFixed(6)}, ${lon.toFixed(6)}`;

/** 25°17'07.4"N 51°31'51.6"E */
export function formatDms(lat: number, lon: number): string {
  const one = (v: number, sign: string) => {
    const t = Math.round(Math.abs(v) * 36_000); // tenths of a second, so 59.96" never shows as 60.0"
    const [d, m, s] = [Math.floor(t / 36_000), Math.floor((t % 36_000) / 600), (t % 600) / 10];
    return `${d}°${String(m).padStart(2, "0")}'${s.toFixed(1).padStart(4, "0")}"${sign}`;
  };
  return `${one(lat, lat < 0 ? "S" : "N")} ${one(lon, lon < 0 ? "W" : "E")}`;
}
