import { useState } from "react";
import { useSize } from "@/features/audio/Plot";
import { niceTicks } from "@/features/audio/scale";
import { COMPASS, compass, formatDistance } from "@/lib/geo";
import { colourOf, type Viewpoint } from "./types";
import { tr, tx } from "@/lib/i18n";
import { serverText } from "@/lib/serverText";

const NAMES = [...COMPASS, COMPASS[0]];
const [L, TOP, BOTTOM] = [46, 10, 24];

interface Props {
  /** the filled one */
  main: Viewpoint;
  others: Viewpoint[];
  hover: number | null;
  onHover: (azimuth: number | null) => void;
  /** a drawn skyline, [azimuth, angle] */
  photo?: [number, number][];
  height?: number;
}

/** The skyline all around one place: compass direction across, angle above level upwards. */
export function HorizonChart({ main, others, hover, onHover, photo, height = 210 }: Props) {
  const [box, { w }] = useSize<HTMLDivElement>();
  const [inside, setInside] = useState(false);
  const h = main.horizon!;
  const drawn = [main, ...others].filter((v) => v.horizon);
  let lo = 0;
  let hi = 1;
  for (const v of drawn) for (const a of v.horizon!.angle_deg) { lo = Math.min(lo, a); hi = Math.max(hi, a); }
  for (const [, a] of photo ?? []) { lo = Math.min(lo, a); hi = Math.max(hi, a); }
  hi += (hi - lo) * 0.12;
  const base = height - BOTTOM;
  const px = (az: number) => L + (az / 360) * (w - L - 8);
  const py = (a: number) => base - ((a - lo) / (hi - lo)) * (base - TOP);
  const line = (v: Viewpoint) => {
    const y = v.horizon!.angle_deg;
    let d = "";
    for (let i = 0; i <= y.length; i++) d += `${i ? "L" : "M"}${px(i * v.horizon!.step_deg).toFixed(1)} ${py(y[i % y.length]).toFixed(1)}`;
    return d;
  };
  const colour = colourOf(main.label);
  const at = hover === null ? null : Math.round(hover / h.step_deg) % h.angle_deg.length;
  let shape = "";
  photo?.forEach(([az, a], i) => (shape += `${i && Math.abs(az - photo[i - 1][0]) < 5 ? "L" : "M"}${px(az).toFixed(1)} ${py(a).toFixed(1)}`));

  return (
    <div dir="ltr" ref={box} className="relative w-full" style={{ height }} data-testid="horizon-chart">
      {w > 80 && (
        <svg
          width={w}
          height={height}
          role="img"
          aria-label={main.description ? serverText(main.description) : tr("Horizon")}
          onPointerMove={(e) => {
            setInside(true);
            const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
            onHover(Math.min(359.75, Math.max(0, ((x - L) / (w - L - 8)) * 360)));
          }}
          onPointerLeave={() => { setInside(false); onHover(null); }}
        >
          {niceTicks(lo, hi, 4).map((v) => (
            <g key={v}>
              <line x1={L} x2={w - 8} y1={py(v)} y2={py(v)} stroke="var(--color-line)" />
              <text x={L - 7} y={py(v) + 4} textAnchor="end" fontSize="11" fill="var(--color-muted)">{Number(v.toFixed(2))}°</text>
            </g>
          ))}
          {NAMES.map((n, i) => (
            <g key={i}>
              <line x1={px(i * 45)} x2={px(i * 45)} y1={TOP} y2={base} stroke="var(--color-line)" strokeDasharray={i % 2 ? "2 4" : undefined} />
              {(i % 2 === 0 || w > 500) && <text x={px(i * 45)} y={height - 7} textAnchor={i === 0 ? "start" : i === 8 ? "end" : "middle"} fontSize={i % 2 ? 11 : 13} fontWeight={i % 2 ? 400 : 600} fill={i % 2 ? "var(--color-muted)" : "var(--color-fg)"}>{n}</text>}
            </g>
          ))}
          <path d={`${line(main)}L${px(360)} ${base}L${px(0)} ${base}Z`} fill={colour} opacity={0.18} />
          {others.filter((v) => v.horizon).map((v) => <path key={v.id} d={line(v)} fill="none" stroke={colourOf(v.label)} strokeWidth={1.3} opacity={0.85} />)}
          <path d={line(main)} fill="none" stroke={colour} strokeWidth={1.8} strokeLinejoin="round" />
          {shape && <path d={shape} fill="none" stroke="var(--color-fg)" strokeWidth={2} strokeDasharray="5 3" />}
          <circle cx={px(h.stats.max_azimuth)} cy={py(h.stats.max_deg)} r={3.5} fill={colour} stroke="var(--color-panel)" />
          <text x={Math.min(w - 60, Math.max(L + 30, px(h.stats.max_azimuth)))} y={py(h.stats.max_deg) - 7} textAnchor="middle" fontSize="11" fill="var(--color-fg)">{h.stats.max_deg.toFixed(1)}°</text>
          {at !== null && <line x1={px(at * h.step_deg)} x2={px(at * h.step_deg)} y1={TOP} y2={base} stroke="var(--color-fg)" strokeDasharray="3 3" />}
        </svg>
      )}
      {at !== null && inside && (
        <div className="pointer-events-none absolute top-2 rounded border border-line-strong bg-bg px-2 py-1 text-xs whitespace-nowrap tabular-nums" style={at * h.step_deg > 180 ? { right: w - px(at * h.step_deg) + 8 } : { left: px(at * h.step_deg) + 8 }}>
          <div className="font-medium">{tx("{0} {1}° · {2}° up", compass(at * h.step_deg), (at * h.step_deg).toFixed(1), h.angle_deg[at].toFixed(2))}</div>
          <div className="text-muted">{tx("{0} away, {1} m above sea level", formatDistance(h.distance_m[at]), Math.round(h.height_m[at]))}</div>
        </div>
      )}
    </div>
  );
}
