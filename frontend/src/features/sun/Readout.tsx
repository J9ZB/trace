import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { errorMessage, plural } from "@/lib/format";
import { formatDecimal, type LonLat } from "@/lib/geo";
import { Calendar, DayChart, spanText } from "./charts";
import { about, clock, stretches } from "./model";
import { direction } from "./SunDial";
import type { DayResult, Inputs, ManyDays, OneDay, PlacesResult, Question, ShadowFacts } from "./types";
import { tr, tx } from "@/lib/i18n";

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

const km = (n: number) => tr("{0} km", n.toLocaleString("en-US", { maximumFractionDigits: 0 }));
/** "between 29.9° and 32.4°" */
const range = (s: ShadowFacts) => (s.low === null || s.high === null ? "" : tr("between {0}° and {1}°", s.low.toFixed(1), s.high.toFixed(1)));
const from = (s: ShadowFacts) => [s.height !== null && tr("the sun {0}° high ({1})", s.height.toFixed(1), range(s)), s.sun_direction !== null && tr("the sun at {0}, give or take {1}°", direction(s.sun_direction), s.direction_error?.toFixed(0))].filter(Boolean).join(tr(" and "));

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
    head = up ? tr("{0}° high", day.elevation.toFixed(1)) : tr("Below the horizon");
    text = (
      <>
        <p>{tx("The sun stands at {0}.", direction(day.azimuth))}</p>
        {day.shadow_direction !== null && day.shadow_ratio !== null && <p>{tx("Shadows point to {0}. A 1 m tall object casts a shadow of {1}.", direction(day.shadow_direction), day.shadow_ratio < 100 ? tr("{0} m", day.shadow_ratio.toFixed(2)) : tr("more than 100 m"))}</p>}
        <p className="text-muted">{tx("{0}{1}. Highest at {2}, {3}°.", day.rise.length ? tr("Up at {0}", day.rise.map(clock).join(", ")) : day.highest.elevation > 0 ? tr("It does not rise that day") : tr("It stays below the horizon all day"), day.set.length ? tr(", down at {0}", day.set.map(clock).join(", ")) : "", clock(day.highest.local), day.highest.elevation.toFixed(1))}</p>
      </>
    );
    ({ method, warnings } = day);
  } else if (question === "times" && times?.kind === "day") {
    head = times.times.length ? times.times.map((t) => clock(t.best)).join(tr(" or ")) : tr("No time fits");
    text = times.times.length ? (
      <>
        {times.times.map((t) => <p key={t.from}>{tx("{0} the highest point: {1} to {2}, a window of {3}.", t.morning ? tr("Before") : tr("After"), clock(t.from), clock(t.to), about(t.minutes))}</p>)}
        {times.times.length > 1 && <p className="text-muted">{tr("Enter the direction of the shadow to tell them apart.")}</p>}
      </>
    ) : times.nearest && <p>{tx("The closest is {0}, with the sun {1}° high at {2}. Check the day, the place and the marks.", clock(times.nearest.local), times.nearest.elevation.toFixed(1), direction(times.nearest.azimuth))}</p>;
    text = <>{text}<p className="text-muted">{tx("From {0}.", from(times.shadow))}</p></>;
    if (day) chart = <DayChart day={day} shadow={times.shadow} spans={times.times} onTime={onTime} />;
    ({ method, caveats } = times);
  } else if (question === "times" && times?.kind === "days") {
    head = times.possible ? tr("{0} possible", plural(times.possible, "day")) : tr("No day fits");
    text = <><p>{times.possible ? tr("Out of {0}. The red marks show which clock time it would have been on each day.", times.days.length) : tr("On none of these days does the sun reach this position while it is up.")}</p><p className="text-muted">{tx("From {0}.", from(times.shadow))}</p></>;
    chart = <Calendar days={times.days} onPick={onDay} />;
    ({ method, caveats } = times);
  } else if (question === "places" && places) {
    head = places.empty ? tr("Nowhere fits") : tr("Inside the red");
    const p = places.here;
    text = (
      <>
        <p>{places.empty ? tr("At that moment the sun stands like this nowhere on Earth.") : places.shadow.height !== null ? tr("The sun stood like this only there. The ring lies {0} around the point under the sun and is about {1} wide.", km(places.radius_km ?? 0), km(places.width_km)) : tr("The sun stood in this direction only there.")}</p>
        {p && here && <p data-testid="place-fits" className={p.fits ? "font-semibold" : ""}>{formatDecimal(here[1], here[0])} {p.fits ? tr("fits.") : tr("does not fit: {0}° off.", p.off_deg)} <span className="font-normal text-muted">{tx("The sun was {0}° high there, at {1}.", p.elevation.toFixed(1), direction(p.azimuth))}</span></p>}
        <p className="text-muted">{tx("From {0}.", from(places.shadow))}</p>
      </>
    );
    ({ method, caveats, warnings } = places);
  }

  const days = times?.kind === "days" ? stretches(times.days) : [];
  return (
    <section className="max-h-[52%] shrink-0 overflow-y-auto border-t border-line bg-bg px-6 py-5" aria-label={tr("Result")} data-testid="sun-result">
      {problem ? <p className="py-3 text-[15px] text-muted">{problem}</p> : err ? <p className="py-3 text-[15px] text-danger" role="alert">{err}</p> : !head ? (
        <p className="flex items-center gap-2 py-3 text-[15px] text-muted">{waiting && <Loader2 className="h-4 w-4 animate-spin" />} {waiting ? tr("Computing") : tr("Choose the place: search for it, or click the map.")}</p>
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
          <summary className="cursor-pointer hover:text-fg">{question === "day" ? tr("How this is computed") : tr("Indicator, not proof: method and limits")}</summary>
          <div className="mt-2 max-w-3xl space-y-1.5"><p>{method}.</p>{caveats.length > 0 && <ul className="list-disc space-y-1 ps-5">{caveats.map((c) => <li key={c}>{c}</li>)}</ul>}</div>
        </details>
      )}
      {!problem && days.length > 0 && (
        <details className="mt-2 text-[13px] text-muted">
          <summary className="cursor-pointer hover:text-fg">{tr("Show the days as a list")}</summary>
          <table className="mt-2 text-start tabular-nums"><thead><tr><th className="py-1 pe-6 font-medium">{tr("Days")}</th><th className="pe-6 font-medium">{tr("On the first day")}</th><th className="font-medium">{tr("On the last day")}</th></tr></thead>
            <tbody>{days.map((d) => <tr key={d.from} className="border-t border-line"><td className="py-1.5 pe-6">{d.from === d.to ? d.from : tr("{0} to {1}", d.from, d.to)}</td><td className="pe-6">{spanText(d.first)}</td><td>{spanText(d.last)}</td></tr>)}</tbody>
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
    return { saw: tr("Sun at {0} on {1} at {2} ({3})", at, v.date, v.time, v.tz), means: tr("Sun {0}° high at {1}.{2}", day.elevation.toFixed(1), direction(day.azimuth), day.shadow_direction !== null ? tr(" Shadows point to {0}.", direction(day.shadow_direction)) : ""), source: tr("Trace, Sun page. {0}", day.method) };
  const r = times ?? places;
  if (!r) return { saw: "", means: "", source: "" };
  const saw = tr("A shadow that gives {0}", from(r.shadow));
  const source = tr("Trace, Sun page (indicator). {0}", r.method);
  if (times?.kind === "day") return { saw, source, means: times.times.length ? tr("At {0} on {1} this was {2} ({3}).", at, v.date, times.times.map((t) => tr("{0} to {1}", clock(t.from), clock(t.to))).join(tr(" or ")), v.tz) : tr("No time on {0} fits at {1}.", v.date, at) };
  if (times?.kind === "days") return { saw, source, means: tr("At {0}, possible on: {1} ({2} to {3} checked).", at, stretches(times.days).map((d) => (d.from === d.to ? d.from : tr("{0} to {1}", d.from, d.to))).join("; ") || tr("none of the days"), v.date, v.dateTo) };
  const p = places?.here;
  return { saw, source, means: tr("At {0} {1} ({2}) this is only possible in a band about {3} wide.{4}", v.date, v.time, v.tz, km(places?.width_km ?? 0), p ? ` ${at} ${p.fits ? tr("lies inside it") : tr("does not: {0}° off", p.off_deg)}.` : "") };
}
