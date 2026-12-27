import { useState } from "react";
import { useSize } from "./Plot";
import { niceTicks } from "./scale";
import { tr } from "@/lib/i18n";

export interface Series {
  name: string;
  color: string;
  y: (number | null)[];
}

interface Props {
  x: number[];
  series: Series[];
  fmtX: (x: number) => string;
  fmtY: (y: number) => string;
  height?: number;
  minSpan?: number;
  logX?: boolean;
  marks?: { x: number; y: number; label: string }[];
  label: string;
  onPick?: (x: number) => void;
}

/** Small line chart with crosshair. Missing values leave a gap. */
export function LineChart({ x, series, fmtX, fmtY, height = 150, minSpan = 0, logX = false, marks = [], label, onPick }: Props) {
  const [box, { w }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const all = series.flatMap((s) => s.y).filter((v): v is number => v !== null);
  const L = 52;
  const [top, bottom] = [8, height - 20];
  const map = (v: number) => (logX ? Math.log10(Math.max(v, 20)) : v);
  const [a, b] = [map(x[0] ?? 0), map(x[x.length - 1] ?? 1)];
  let lo = all.reduce((m, v) => Math.min(m, v), Infinity);
  let hi = all.reduce((m, v) => Math.max(m, v), -Infinity);
  const pad = Math.max((hi - lo) * 0.08, (minSpan - (hi - lo)) / 2, 1e-9);
  lo -= pad;
  hi += pad;
  const px = (v: number) => L + ((map(v) - a) / (b - a || 1)) * (w - L - 8);
  const py = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  const path = (s: Series) => {
    // one point per pixel, the highest, so narrow peaks stay visible
    let d = "";
    let pen = false;
    let at = NaN;
    let best = 0;
    const flush = () => {
      if (Number.isNaN(at)) return;
      d += `${pen ? "L" : "M"}${at} ${py(best).toFixed(1)}`;
      pen = true;
      at = NaN;
    };
    for (let i = 0; i < x.length; i++) {
      const v = s.y[i];
      if (v === null) {
        flush();
        pen = false;
        continue;
      }
      const k = Math.round(px(x[i]));
      if (k === at) best = Math.max(best, v);
      else {
        flush();
        at = k;
        best = v;
      }
    }
    flush();
    return d;
  };
  // leave out names that would run into an earlier one
  const named: { x: number; y: number; w: number }[] = [];
  const tags = marks.map((m) => {
    const t = { x: Math.min(w - 30, px(m.x) + 5), y: Math.max(12, py(m.y) - 5), w: m.label.length * 6 };
    const free = named.every((n) => t.x > n.x + n.w || n.x > t.x + t.w || Math.abs(t.y - n.y) > 11);
    if (free) named.push(t);
    return free ? t : null;
  });
  const pick = (e: React.PointerEvent) => {
    const u = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let [i, j] = [0, x.length - 1];
    while (j - i > 1) {
      const m = (i + j) >> 1;
      if (px(x[m]) < u) i = m;
      else j = m;
    }
    return Math.abs(px(x[i]) - u) < Math.abs(px(x[j]) - u) ? i : j;
  };
  const xt = logX ? [50, 200, 1000, 5000, 20000].filter((v) => v <= x[x.length - 1]) : niceTicks(x[0], x[x.length - 1], Math.max(2, Math.floor(w / 80)));
  return (
    <div dir="ltr" ref={box} className="relative">
      {series.length > 1 && (
        <div className="mb-1 flex gap-4 text-xs text-muted">
          {series.map((s) => (
            <span key={s.name} className="flex items-center gap-1.5">
              <span className="h-0.5 w-4" style={{ background: s.color }} /> {s.name}
            </span>
          ))}
        </div>
      )}
      {w > 80 && all.length > 1 && (
        <svg
          width={w}
          height={height}
          role="img"
          aria-label={label}
          className={onPick ? "cursor-pointer" : ""}
          onPointerMove={(e) => setHover(pick(e))}
          onPointerLeave={() => setHover(null)}
          onClick={(e) => onPick?.(x[pick(e as unknown as React.PointerEvent)])}
        >
          {niceTicks(lo, hi, 4).map((v) => (
            <g key={v}>
              <line x1={L} x2={w - 8} y1={py(v)} y2={py(v)} stroke="var(--color-line)" />
              <text x={L - 6} y={py(v) + 3} textAnchor="end" fontSize="10" fill="var(--color-muted)">
                {fmtY(v)}
              </text>
            </g>
          ))}
          {xt.map((v) => (
            <text key={v} x={Math.min(w - 20, Math.max(L + 8, px(v)))} y={height - 5} textAnchor="middle" fontSize="10" fill="var(--color-muted)">
              {fmtX(v)}
            </text>
          ))}
          {series.map((s) => (
            <path key={s.name} d={path(s)} fill="none" stroke={s.color} strokeWidth={1.6} strokeLinejoin="round" />
          ))}
          {marks.map((m, i) => (
            <g key={m.x}>
              <circle cx={px(m.x)} cy={py(m.y)} r={3} fill="var(--color-fg)" />
              {tags[i] && (
                <text x={tags[i].x} y={tags[i].y} fontSize="10" fill="var(--color-fg)">
                  {m.label}
                </text>
              )}
            </g>
          ))}
          {hover !== null && <line x1={px(x[hover])} x2={px(x[hover])} y1={top} y2={bottom} stroke="var(--color-muted)" strokeDasharray="3 3" />}
        </svg>
      )}
      {hover !== null && x[hover] !== undefined && (
        <div className="pointer-events-none absolute top-1 z-10 rounded border border-line-strong bg-bg px-2 py-1 text-xs whitespace-nowrap tabular-nums" style={px(x[hover]) > w / 2 ? { right: w - px(x[hover]) + 8 } : { left: px(x[hover]) + 8 }}>
          <div className="text-muted">{fmtX(x[hover])}</div>
          {series.map((s) => (
            <div key={s.name}>
              {series.length > 1 ? `${s.name}: ` : ""}
              {s.y[hover] === null ? tr("no value") : fmtY(s.y[hover]!)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
