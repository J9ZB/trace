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

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export function compass(az: number): string {
  return COMPASS[Math.round((((az % 360) + 360) % 360) / 45) % 8];
}

export function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10_000 ? 2 : 1)} km`;
}
