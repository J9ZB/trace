import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { errorMessage, plural } from "@/lib/format";
import { formatDecimal, type LonLat } from "@/lib/geo";
import { Calendar, DayChart, spanText } from "./charts";
import { about, clock, stretches } from "./model";
import { direction } from "./SunDial";
import type { DayResult, Inputs, ManyDays, OneDay, PlacesResult, Question, ShadowFacts } from "./types";

interface Props {
  question: Question;
  waiting: boolean;
  problem: string;
  error: unknown;
  day: DayResult | null;
  times: OneDay | ManyDays | null;
  places: PlacesResult | null;
  here: LonLat | null;
  onTime: (hhmm: string) => void;
  onDay: (date: string, minutes: number | null) => void;
}

const km = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 0 })} km`;
/** "between 29.9° and 32.4°" */
const range = (s: ShadowFacts) => (s.low === null || s.high === null ? "" : `between ${s.low.toFixed(1)}° and ${s.high.toFixed(1)}°`);
const from = (s: ShadowFacts) => [s.height !== null && `the sun ${s.height.toFixed(1)}° high (${range(s)})`, s.sun_direction !== null && `the sun at ${direction(s.sun_direction)}, give or take ${s.direction_error?.toFixed(0)}°`].filter(Boolean).join(" and ");

/** The answer in words, with the picture of the day next to it. */
export function Readout({ question, waiting, problem, error, day, times, places, here, onTime, onDay }: Props) {
  let head: ReactNode = null;
  let text: ReactNode = null;
  let chart: ReactNode = day && question !== "places" ? <DayChart day={day} onTime={onTime} /> : null;
  let method = "";
  let caveats: string[] = [];
  let warnings: string[] = [];
  const err = error ? errorMessage(error) : "";

  if (question === "day" && day) {
    const up = day.elevation > -0.3;
    head = up ? `${day.elevation.toFixed(1)}° high` : "Below the horizon";
    text = (
      <>
        <p>The sun stands at {direction(day.azimuth)}.</p>
        {day.shadow_direction !== null && day.shadow_ratio !== null && <p>Shadows point to {direction(day.shadow_direction)}. Something 1 m tall throws {day.shadow_ratio < 100 ? `${day.shadow_ratio.toFixed(2)} m` : "more than 100 m"} of shadow.</p>}
        <p className="text-muted">{day.rise.length ? `Up at ${day.rise.map(clock).join(", ")}` : day.highest.elevation > 0 ? "It does not rise that day" : "It stays below the horizon all day"}{day.set.length ? `, down at ${day.set.map(clock).join(", ")}` : ""}. Highest at {clock(day.highest.local)}, {day.highest.elevation.toFixed(1)}°.</p>
      </>
    );
    ({ method, warnings } = day);
  } else if (question === "times" && times?.kind === "day") {
    head = times.times.length ? times.times.map((t) => clock(t.best)).join(" or ") : "No time fits";
    text = times.times.length ? (
      <>
        {times.times.map((t) => <p key={t.from}>{t.morning ? "Before" : "After"} the highest point: {clock(t.from)} to {clock(t.to)}, a window of {about(t.minutes)}.</p>)}
        {times.times.length > 1 && <p className="text-muted">Give the direction of the shadow to tell them apart.</p>}
      </>
    ) : times.nearest && <p>The closest is {clock(times.nearest.local)}, with the sun {times.nearest.elevation.toFixed(1)}° high at {direction(times.nearest.azimuth)}. Check the day, the place and the marks.</p>;
    text = <>{text}<p className="text-muted">From {from(times.shadow)}.</p></>;
    if (day) chart = <DayChart day={day} shadow={times.shadow} spans={times.times} onTime={onTime} />;
    ({ method, caveats } = times);
  } else if (question === "times" && times?.kind === "days") {
    head = times.possible ? `${plural(times.possible, "day")} possible` : "No day fits";
    text = <><p>{times.possible ? `Out of ${times.days.length}. The red marks show which clock time it would have been on each day.` : "On none of these days does the sun reach this position while it is up."}</p><p className="text-muted">From {from(times.shadow)}.</p></>;
    chart = <Calendar days={times.days} onPick={onDay} />;
    ({ method, caveats } = times);
  } else if (question === "places" && places) {
    head = places.empty ? "Nowhere fits" : "Inside the red";
    const p = places.here;
    text = (
      <>
        <p>{places.empty ? "At that moment the sun stands like this nowhere on Earth." : places.shadow.height !== null ? `The sun stood like this only there. The ring lies ${km(places.radius_km ?? 0)} around the point under the sun and is about ${km(places.width_km)} wide.` : "The sun stood in this direction only there."}</p>
        {p && here && <p data-testid="place-fits" className={p.fits ? "font-semibold" : ""}>{formatDecimal(here[1], here[0])} {p.fits ? "fits." : `does not fit: ${p.off_deg}° off.`} <span className="font-normal text-muted">The sun was {p.elevation.toFixed(1)}° high there, at {direction(p.azimuth)}.</span></p>}
        <p className="text-muted">From {from(places.shadow)}.</p>
      </>
    );
    ({ method, caveats, warnings } = places);
  }

  const days = times?.kind === "days" ? stretches(times.days) : [];
  return (
    <section className="max-h-[52%] shrink-0 overflow-y-auto border-t border-line bg-bg px-6 py-5" aria-label="Result" data-testid="sun-result">
      {problem ? <p className="py-3 text-[15px] text-muted">{problem}</p> : err ? <p className="py-3 text-[15px] text-danger" role="alert">{err}</p> : !head ? (
        <p className="flex items-center gap-2 py-3 text-[15px] text-muted">{waiting && <Loader2 className="h-4 w-4 animate-spin" />} {waiting ? "Computing" : "Choose the place: search for it, or click the map."}</p>
      ) : (
        <div className={`grid gap-x-10 gap-y-4 ${chart ? "xl:grid-cols-[340px_1fr]" : ""}`}>
          <div>
            <div className="title text-[46px] !leading-none tabular-nums" data-testid="sun-answer">{head}</div>
            <div className="mt-3 max-w-3xl space-y-1.5 text-[14px] leading-relaxed tabular-nums">{text}</div>
            {warnings.map((w) => <p key={w} className="mt-2 text-[13px] text-warn">{w}</p>)}
          </div>
          {chart && <div className="min-w-0 self-center">{chart}</div>}
        </div>
      )}
      {problem && chart && question === "times" && <div className="mt-2">{chart}</div>}
      {!problem && !err && head && (
        <details className="mt-4 text-[13px] text-muted">
          <summary className="cursor-pointer hover:text-fg">{question === "day" ? "How this is computed" : "An indicator, not proof. How it is computed and what can make it wrong"}</summary>
          <div className="mt-2 max-w-3xl space-y-1.5"><p>{method}.</p>{caveats.length > 0 && <ul className="list-disc space-y-1 pl-5">{caveats.map((c) => <li key={c}>{c}</li>)}</ul>}</div>
        </details>
      )}
      {!problem && days.length > 0 && (
        <details className="mt-2 text-[13px] text-muted">
          <summary className="cursor-pointer hover:text-fg">Show the days as a list</summary>
          <table className="mt-2 text-left tabular-nums"><thead><tr><th className="py-1 pr-6 font-medium">Days</th><th className="pr-6 font-medium">On the first day</th><th className="font-medium">On the last day</th></tr></thead>
            <tbody>{days.map((d) => <tr key={d.from} className="border-t border-line"><td className="py-1.5 pr-6">{d.from === d.to ? d.from : `${d.from} to ${d.to}`}</td><td className="pr-6">{spanText(d.first)}</td><td>{spanText(d.last)}</td></tr>)}</tbody>
          </table>
        </details>
      )}
    </section>
  );
}

/** The facts of a check as a clue, for you to change before it is saved. */
export function clueText(v: Inputs, day: DayResult | null, times: OneDay | ManyDays | null, places: PlacesResult | null): { saw: string; means: string; source: string } {
  const at = v.lat !== null && v.lon !== null ? formatDecimal(v.lat, v.lon) : "";
  if (v.question === "day" && day)
    return { saw: `Sun at ${at} on ${v.date} at ${v.time} (${v.tz})`, means: `Sun ${day.elevation.toFixed(1)}° high at ${direction(day.azimuth)}.${day.shadow_direction !== null ? ` Shadows point to ${direction(day.shadow_direction)}.` : ""}`, source: `Trace, Sun page. ${day.method}` };
  const r = times ?? places;
  if (!r) return { saw: "", means: "", source: "" };
  const saw = `A shadow that gives ${from(r.shadow)}`;
  const source = `Trace, Sun page (indicator). ${r.method}`;
  if (times?.kind === "day") return { saw, source, means: times.times.length ? `At ${at} on ${v.date} this was ${times.times.map((t) => `${clock(t.from)} to ${clock(t.to)}`).join(" or ")} (${v.tz}).` : `No time on ${v.date} fits at ${at}.` };
  if (times?.kind === "days") return { saw, source, means: `At ${at}, possible on: ${stretches(times.days).map((d) => (d.from === d.to ? d.from : `${d.from} to ${d.to}`)).join("; ") || "none of the days"} (${v.date} to ${v.dateTo} checked).` };
  const p = places?.here;
  return { saw, source, means: `At ${v.date} ${v.time} (${v.tz}) this is only possible in a band about ${km(places?.width_km ?? 0)} wide.${p ? ` ${at} ${p.fits ? "lies inside it" : `does not: ${p.off_deg}° off`}.` : ""}` };
}
