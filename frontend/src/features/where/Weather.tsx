import { ArrowUp } from "lucide-react";
import { ErrorState, Loading } from "@/components/ui";
import { dayText } from "./SkyPanel";
import type { DayWeather } from "./types";

/** One day hour by hour, read from left to right like the sky itself. */
export function Weather({ data, error, waiting }: { data: DayWeather | undefined; error: unknown; waiting: boolean }) {
  if (waiting) return <Loading label="Asking NASA about the weather" />;
  if (error) return <ErrorState error={error} />;
  if (!data) return null;
  const most = Math.max(1, ...data.hours.map((h) => h.rain ?? 0));
  const cell = "px-0 py-1 text-center text-[12px] font-normal tabular-nums";
  const none = <span className="text-faint" title="Not known">?</span>;
  const head = (t: string, unit: string) => <th scope="row" className="w-[104px] pe-3 text-start text-[12px] font-normal whitespace-nowrap text-muted">{t} <span className="text-faint">{unit}</span></th>;
  return (
    <div className="p-5" data-testid="weather">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="title text-[26px] !leading-none">{dayText(data.date)}</h2>
        <p className="text-[13.5px]" data-testid="weather-summary">{data.summary.join(". ")}.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] table-fixed border-collapse">
          <caption className="sr-only">Weather hour by hour, clock of {data.city}</caption>
          <thead><tr className="border-b border-line"><th className="w-[104px] text-start text-[12px] font-normal text-muted">Hour</th>{data.hours.map((h, i) => <th key={i} scope="col" className={cell}>{h.hour.slice(0, 2)}</th>)}</tr></thead>
          <tbody>
            <tr>{head("Temperature", "°C")}{data.hours.map((h, i) => <td key={i} className={cell}>{h.temp === null ? none : Math.round(h.temp)}</td>)}</tr>
            <tr>{head("Cloud", "%")}{data.hours.map((h, i) => <td key={i} className={cell}>{h.cloud === null ? none : <><span className="mx-px block h-4 rounded-sm" style={{ background: `color-mix(in srgb, #b8a59f ${h.cloud}%, #2c2122)` }} /><span className="text-[11px] text-muted">{Math.round(h.cloud)}</span></>}</td>)}</tr>
            <tr>{head("Rain", "mm")}{data.hours.map((h, i) => <td key={i} className={`${cell} align-bottom`}>{h.rain === null ? none : h.rain < 0.05 ? <span className="text-faint">0</span> : <><span className="mx-px block rounded-t-sm bg-accent" style={{ height: Math.max(2, (h.rain / most) * 28) }} /><span className="text-[11px]">{h.rain.toFixed(1)}</span></>}</td>)}</tr>
            <tr>{head("Wind", "km/h")}{data.hours.map((h, i) => <td key={i} className={cell}>{h.wind === null ? none : <>{h.wind_from !== null && <ArrowUp className="mx-auto h-3.5 w-3.5 text-muted" style={{ transform: `rotate(${h.wind_from + 180}deg)` }} aria-label={`from ${Math.round(h.wind_from)} degrees`} />}<span>{Math.round(h.wind * 3.6)}</span></>}</td>)}</tr>
          </tbody>
        </table>
      </div>
      <p className="mt-3 max-w-[100ch] text-xs leading-relaxed text-muted">Arrows show where the wind blows to; flags and smoke point the same way. Hours by the clock of {data.city} ({data.zone}). {data.method}</p>
    </div>
  );
}
