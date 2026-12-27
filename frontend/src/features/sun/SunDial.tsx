import { clock, minutesOf } from "./model";
import type { DayResult } from "./types";
import { tr } from "@/lib/i18n";

const R = 132;
const PAD = 40;
const rad = Math.PI / 180;
/** The sky from above: the edge is the horizon, the middle is straight up. North is at the top, like on the map. */
const put = (az: number, el: number): [number, number] => {
  const r = (R * (90 - Math.max(-6, Math.min(90, el)))) / 90;
  return [r * Math.sin(az * rad), -r * Math.cos(az * rad)];
};

/** Drawn on the place itself, so its shadow line can be laid next to a shadow on the satellite picture. */
export function SunDial({ day }: { day: DayResult }) {
  const up = day.elevation > -0.3;
  const sky = day.path.filter((p) => p.elevation > -0.8);
  const hours = sky.filter((p) => p.local.slice(14, 16) === "00");
  const [sx, sy] = put(day.azimuth, day.elevation);
  // as long as the real shadow of an object 34 px tall, up to the edge
  const long = Math.min(R, 34 * (day.shadow_ratio ?? 99));
  const [dx, dy] = day.shadow_direction === null ? [0, 0] : [long * Math.sin(day.shadow_direction * rad), -long * Math.cos(day.shadow_direction * rad)];
  // the sun's way can be cut in two around midnight in the far north and south
  const parts: string[] = [];
  let last = -99;
  for (const p of sky) {
    const at = minutesOf(p.local);
    const [x, y] = put(p.azimuth, p.elevation);
    if (at - last > 11 || at < last) parts.push(`M${x.toFixed(1)} ${y.toFixed(1)}`);
    else parts.push(`L${x.toFixed(1)} ${y.toFixed(1)}`);
    last = at;
  }
  const size = 2 * (R + PAD);
  const edge = (iso: string) => {
    const at = minutesOf(iso);
    return day.path.reduce((a, b) => (Math.abs(minutesOf(b.local) - at) < Math.abs(minutesOf(a.local) - at) ? b : a));
  };
  return (
    <svg direction="ltr" width={size} height={size} viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`} className="pointer-events-none overflow-visible select-none" data-testid="sundial" role="img"
      aria-label={up ? tr("The sun stands {0}° high at {1}°", day.elevation.toFixed(1), day.azimuth.toFixed(1)) : tr("The sun is below the horizon")}>
      <circle r={R} fill="#0b0909" fillOpacity={0.34} />
      <circle r={R} fill="none" stroke="#0b0909" strokeWidth={5} strokeOpacity={0.55} />
      <circle r={R} fill="none" stroke="#f3ece4" strokeWidth={1.5} />
      {Array.from({ length: 36 }, (_, i) => {
        const long = i % 9 === 0 ? 10 : i % 3 === 0 ? 6 : 3;
        const [s, c] = [Math.sin(i * 10 * rad), -Math.cos(i * 10 * rad)];
        return <line key={i} x1={s * R} y1={c * R} x2={s * (R - long)} y2={c * (R - long)} stroke="#f3ece4" strokeWidth={1.2} />;
      })}
      {["N", "E", "S", "W"].map((l, i) => {
        const [x, y] = [Math.sin(i * 90 * rad) * (R + 14), -Math.cos(i * 90 * rad) * (R + 14)];
        return <text key={l} x={x} y={y} className="font-display" fontSize={19} fontWeight={800} textAnchor="middle" dominantBaseline="central" fill="#f3ece4" stroke="#0b0909" strokeWidth={4} paintOrder="stroke">{l}</text>;
      })}
      <path d={parts.join("")} fill="none" stroke="#0b0909" strokeOpacity={0.6} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
      <path d={parts.join("")} fill="none" stroke="#f2d94e" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
      {hours.map((p) => {
        const [x, y] = put(p.azimuth, p.elevation);
        const h = Number(p.local.slice(11, 13));
        const k = Math.hypot(x, y) || 1;
        // not on the sun, and not on the letters at the edge
        const letter = k > R - 14 && Math.min(Math.abs(x), Math.abs(y)) < 20;
        const named = h % 3 === 0 && !letter && Math.hypot(x - sx, y - sy) > 24;
        return (
          <g key={p.local}>
            <circle cx={x} cy={y} r={3} fill="#f2d94e" stroke="#0b0909" strokeWidth={1.5} />
            {named && <text x={x * (1 + 15 / k)} y={y * (1 + 15 / k)} fontSize={12} fontWeight={600} textAnchor="middle" dominantBaseline="central" fill="#f3ece4" stroke="#0b0909" strokeWidth={3.5} paintOrder="stroke">{h}</text>}
          </g>
        );
      })}
      {[...day.rise.map((t) => [t, true] as const), ...day.set.map((t) => [t, false] as const)].map(([t, rise]) => {
        const [x, y] = put(edge(t).azimuth, 0);
        const k = (R + (Math.abs(y) < 16 ? 30 : 12)) / R; // past the letters E and W
        return <text key={`${t}${rise}`} x={x * k} y={y * k} fontSize={12} fontWeight={600} textAnchor={x > 0 ? "start" : "end"} dominantBaseline="central" fill="#f2d94e" stroke="#0b0909" strokeWidth={4} paintOrder="stroke">{clock(t)}</text>;
      })}
      {up && day.shadow_direction !== null && (
        <g strokeLinecap="round">
          <line x2={dx} y2={dy} stroke="#f3ece4" strokeWidth={9} />
          <line x2={dx} y2={dy} stroke="#0b0909" strokeWidth={5.5} />
        </g>
      )}
      {up && (
        <g>
          <line x1={0} y1={0} x2={sx} y2={sy} stroke="#f2d94e" strokeWidth={1.5} strokeDasharray="3 4" />
          <circle cx={sx} cy={sy} r={12} fill="#f2d94e" stroke="#0b0909" strokeWidth={2.5} />
          {Array.from({ length: 8 }, (_, i) => <line key={i} x1={sx + Math.cos(i * 45 * rad) * 15} y1={sy + Math.sin(i * 45 * rad) * 15} x2={sx + Math.cos(i * 45 * rad) * 19} y2={sy + Math.sin(i * 45 * rad) * 19} stroke="#f2d94e" strokeWidth={2.5} strokeLinecap="round" />)}
        </g>
      )}
      <circle r={5.5} fill="#ff4d4d" stroke="#0b0909" strokeWidth={2} />
    </svg>
  );
}

const POINTS = [tr("N"), tr("NNE"), tr("NE"), tr("ENE"), tr("E"), tr("ESE"), tr("SE"), tr("SSE"), tr("S"), tr("SSW"), tr("SW"), tr("WSW"), tr("W"), tr("WNW"), tr("NW"), tr("NNW")];
/** With brackets, because "110.6° E" reads like a longitude. */
export const direction = (az: number) => `${az.toFixed(1)}° (${POINTS[Math.round((((az % 360) + 360) % 360) / 22.5) % 16]})`;
