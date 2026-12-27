import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clock, dayLine, minutesOf, minuteText } from "./model";
import type { DayColumn, DayResult, ShadowFacts, Span } from "./types";
import { tr, tx } from "@/lib/i18n";

const W = 1000;

/** Height of the sun over one day. Drag over it, or use the arrow keys, to move the clock. */
export function DayChart({ day, shadow, spans, onTime }: { day: DayResult; shadow?: ShadowFacts; spans?: Span[]; onTime?: (hhmm: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<number | null>(null);
  const H = 148;
  const [top, foot] = [14, 24];
  const most = Math.max(20, Math.ceil((day.highest.elevation + 6) / 10) * 10, (shadow?.high ?? 0) + 4);
  const least = -8;
  const y = (el: number) => top + ((most - Math.max(least, el)) / (most - least)) * (H - top - foot);
  const x = (m: number) => (m / 1440) * W;
  const line = dayLine(day.path);
  const d = line.map(([m, el], i) => `${i ? "L" : "M"}${x(m).toFixed(1)} ${y(el).toFixed(1)}`).join("");
  const now = minutesOf(day.local);
  const at = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1439, Math.round(((e.clientX - r.left) / r.width) * 1440)));
  };
  const height = (m: number) => {
    const i = Math.max(1, line.findIndex(([t]) => t >= m));
    const [[a, p], [b, q]] = [line[i - 1], line[i]];
    return p + ((q - p) * (m - a)) / (b - a || 1);
  };
  const key = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 60, PageDown: -60 }[e.key];
    if (!step || !onTime) return;
    e.preventDefault();
    e.stopPropagation();
    onTime(minuteText(Math.max(0, Math.min(1439, Math.round(now) + step * (e.shiftKey ? 10 : 1)))));
  };
  const shown = over ?? now;
  return (
    <div dir="ltr" ref={box} className={`relative touch-none select-none ${onTime ? "cursor-ew-resize" : ""}`} style={{ height: H }} data-testid="day-chart"
      {...(onTime ? { role: "slider", tabIndex: 0, "aria-label": tr("Time of day"), "aria-valuemin": 0, "aria-valuemax": 1439, "aria-valuenow": Math.round(now), "aria-valuetext": tr("{0}, sun {1}° high", clock(day.local), day.elevation.toFixed(1)), onKeyDown: key } : { role: "img", "aria-label": tr("Height of the sun over the day") })}
      onPointerDown={(e) => { if (!onTime || e.button) return; e.currentTarget.setPointerCapture(e.pointerId); onTime(minuteText(at(e))); }}
      onPointerMove={(e) => { const m = at(e); setOver(m); if (onTime && e.buttons & 1) onTime(minuteText(m)); }}
      onPointerLeave={() => setOver(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
        <defs><clipPath id="sun-day"><rect width={W} height={y(0)} /></clipPath></defs>
        {shadow?.low != null && shadow.high != null && <rect x={0} width={W} y={y(shadow.high)} height={Math.max(2, y(shadow.low) - y(shadow.high))} fill="#ff4d4d" fillOpacity={0.22} />}
        {spans?.map((s) => <rect key={s.from} x={x(minutesOf(s.from))} width={Math.max(3, x(minutesOf(s.to)) - x(minutesOf(s.from)))} y={top - 6} height={H - top - foot + 6} fill="#ff4d4d" fillOpacity={0.55} />)}
        <path d={`${d}L${W} ${y(0)}L0 ${y(0)}Z`} fill="#f2d94e" fillOpacity={0.13} clipPath="url(#sun-day)" />
        <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="#574244" vectorEffect="non-scaling-stroke" />
        <path d={d} fill="none" stroke="#f2d94e" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        <line x1={x(shown)} x2={x(shown)} y1={top - 8} y2={H - foot} stroke="#f3ece4" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg bg-warn" style={{ left: `${(shown / 1440) * 100}%`, top: y(height(shown)) }} />
      <span className="pointer-events-none absolute -top-1 rounded bg-bg/90 px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap tabular-nums" style={shown > 1080 ? { right: `calc(${100 - (shown / 1440) * 100}% + 8px)` } : { left: `calc(${(shown / 1440) * 100}% + 8px)` }}>
        {tx("{0}, sun {1}° {2}", minuteText(shown), over === null && !spans ? day.elevation.toFixed(1) : height(shown).toFixed(1), height(shown) < 0 ? tr("(below the horizon)") : tr("high"))}
      </span>
      {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => <span key={h} className="pointer-events-none absolute bottom-0 text-xs text-muted tabular-nums" style={h === 24 ? { right: 0 } : h ? { left: `${(h / 24) * 100}%`, transform: "translateX(-50%)" } : { left: 0 }}>{String(h).padStart(2, "0")}</span>)}
    </div>
  );
}

const MONTHS = [tr("Jan"), tr("Feb"), tr("Mar"), tr("Apr"), tr("May"), tr("Jun"), tr("Jul"), tr("Aug"), tr("Sep"), tr("Oct"), tr("Nov"), tr("Dec")];

/** One column per day, midnight at the top. Light is daytime, red is when the shadow fits. */
export function Calendar({ days, onPick }: { days: DayColumn[]; onPick: (date: string, minutes: number | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const n = days.length;
  const H = 190;
  const y = (m: number) => (m / 1440) * H;
  const index = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n)));
  };
  const months = days.flatMap((d, i) => (d.date.endsWith("-01") || i === 0 ? [{ i, l: d.date.endsWith("-01") ? MONTHS[Number(d.date.slice(5, 7)) - 1] : d.date.slice(5) }] : [])).filter((m, i, all) => i === 0 || (m.i - all[i - 1].i) / n > 0.05);
  const day = at === null ? null : days[at];
  const middle = (d: DayColumn) => (d.spans.length ? (d.spans[0][0] + d.spans[0][1]) / 2 : null);
  const key = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, PageDown: 30, PageUp: -30 }[e.key];
    if (step) {
      e.preventDefault();
      e.stopPropagation();
      setAt((v) => Math.max(0, Math.min(n - 1, (v ?? 0) + step)));
    } else if (e.key === "Enter" && day) onPick(day.date, middle(day));
  };
  return (
    <div dir="ltr" className="ps-11">
      <div ref={box} className="relative cursor-pointer select-none" style={{ height: H }} data-testid="sun-calendar" role="slider" tabIndex={0} aria-label={tr("Possible times for each day")} aria-valuemin={0} aria-valuemax={n - 1} aria-valuenow={at ?? 0}
        aria-valuetext={day ? `${day.date}: ${spanText(day.spans)}` : undefined} onKeyDown={key}
        onPointerMove={(e) => setAt(index(e))} onPointerLeave={() => setAt(null)} onClick={(e) => { const d = days[index(e as unknown as PointerEvent)]; onPick(d.date, middle(d)); }}>
        <svg viewBox={`0 0 ${n} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full rounded-sm" aria-hidden shapeRendering="crispEdges">
          <rect width={n} height={H} fill="#1a1315" />
          {days.map((d, i) => d.light.map(([a, b]) => <rect key={`${i}l${a}`} x={i} width={1.02} y={y(a)} height={y(b) - y(a)} fill="#574b46" />))}
          {days.map((d, i) => d.spans.map(([a, b]) => { const h = Math.max(2, y(b) - y(a)); return <rect key={`${i}s${a}`} x={i} width={1.02} y={(y(a) + y(b)) / 2 - h / 2} height={h} fill="#ff4d4d" />; }))}
          {at !== null && <rect x={at} width={Math.max(1, n / 500)} height={H} fill="#f3ece4" fillOpacity={0.45} />}
        </svg>
        {[0, 6, 12, 18, 24].map((h) => <span key={h} className="pointer-events-none absolute -start-11 w-9 -translate-y-1/2 text-end text-xs text-muted tabular-nums" style={{ top: y(h * 60) }}>{String(h).padStart(2, "0")}:00</span>)}
        {day && (
          <span className="pointer-events-none absolute top-1 z-10 rounded bg-bg/95 px-2 py-1 text-xs whitespace-nowrap tabular-nums" style={at! > n / 2 ? { right: `calc(${100 - (at! / n) * 100}% + 8px)` } : { left: `calc(${((at! + 1) / n) * 100}% + 8px)` }}>
            <b>{day.date}</b> {spanText(day.spans)}
          </span>
        )}
      </div>
      <div className="relative mt-1.5 h-4 text-xs text-muted">{months.map((m) => <span key={m.i} className="absolute whitespace-nowrap" style={{ left: `${(m.i / n) * 100}%` }}>{m.l}</span>)}</div>
      <div className="mt-2 flex gap-5 text-xs text-muted">
        <span className="flex items-center gap-1.5"><i className="h-3 w-3 rounded-sm bg-accent" />{tr(" The shadow fits")}</span>
        <span className="flex items-center gap-1.5"><i className="h-3 w-3 rounded-sm bg-[#574b46]" />{tr(" Daylight")}</span>
        <span className="flex items-center gap-1.5"><i className="h-3 w-3 rounded-sm border border-line-strong bg-[#1a1315]" />{tr(" Night")}</span>
        <span>{tr("Click a day to look at it alone.")}</span>
      </div>
    </div>
  );
}

export const spanText = (spans: [number, number][]) => (spans.length ? spans.map(([a, b]) => tr("{0} to {1}", minuteText(a), minuteText(b))).join(", ") : tr("no time fits"));
