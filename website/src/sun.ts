/** Where the sun stands. The same formulas as backend/app/services/sun.py, in degrees. */
const rad = Math.PI / 180;
const sin = (d: number) => Math.sin(d * rad);
const cos = (d: number) => Math.cos(d * rad);
const wrap = (d: number) => ((d % 360) + 360) % 360;

function lift(h: number): number {
  if (h > 89.9) return 0;
  const at = Math.max(h, -1);
  const up = 1.02 / Math.tan((at + 10.3 / (at + 5.11)) * rad) / 60;
  return Math.max(up, 0) * Math.min(1, Math.max(0, (h + 3) / 2));
}

/** Direction and height of the sun for UTC seconds and a place. */
export function position(t: number, lat: number, lon: number): { azimuth: number; height: number } {
  const c = ((t + 69) / 86400 + 2440587.5 - 2451545) / 36525;
  const mean = wrap(280.46646 + c * (36000.76983 + 0.0003032 * c));
  const m = wrap(357.52911 + c * (35999.05029 - 0.0001537 * c));
  const e = 0.016708634 - c * (0.000042037 + 0.0000001267 * c);
  const centre = (1.914602 - c * (0.004817 + 0.000014 * c)) * sin(m) + (0.019993 - 0.000101 * c) * sin(2 * m) + 0.000289 * sin(3 * m);
  const r = (1.000001018 * (1 - e * e)) / (1 + e * cos(m + centre));
  const node = 125.04 - 1934.136 * c;
  const long = mean + centre - 0.00569 - 0.00478 * sin(node);
  const tilt = 23.4392911 - c * (0.0130042 + c * (1.64e-7 - 5.04e-7 * c)) + 0.00256 * cos(node);
  const ra = Math.atan2(cos(tilt) * sin(long), cos(long)) / rad;
  const dec = Math.asin(sin(tilt) * sin(long)) / rad;
  const ut = t / 86400 + 2440587.5 - 2451545;
  const sidereal = 280.46061837 + 360.98564736629 * ut + 0.000387933 * (ut / 36525) ** 2 - 0.00478 * sin(node) * cos(tilt);
  const ha = wrap(sidereal - ra) + lon;
  const up = sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(ha);
  const east = -cos(dec) * sin(ha);
  const north = cos(lat) * sin(dec) - sin(lat) * cos(dec) * cos(ha);
  let height = Math.atan2(up, Math.hypot(east, north)) / rad;
  height -= (0.002443 / r) * cos(height);
  return { azimuth: wrap(Math.atan2(east, north) / rad), height: height + lift(height) };
}

/** UTC seconds of a clock time in a timezone. */
export function utc(year: number, day: number, minutes: number, zone: string): number {
  const wall = Date.UTC(year, 0, day, 0, minutes);
  const ahead = (at: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
      .formatToParts(at).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - at;
  };
  // a second look, for the days when the clocks change
  return (wall - ahead(wall - ahead(wall))) / 1000;
}
