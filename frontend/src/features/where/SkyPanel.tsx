import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CloudSun, Loader2, Search } from "lucide-react";
import { PlaceSearch } from "@/components/PlaceSearch";
import { ErrorState, Field } from "@/components/ui";
import { get, post, project } from "@/lib/api";
import { errorMessage, plural } from "@/lib/format";
import { useWhere, useWhereState, type DayWish } from "./store";
import type { FoundDays, Satellite } from "./types";
import { tr, tx } from "@/lib/i18n";

export const WINDS = [["", tr("Any")], ["0", tr("North")], ["45", tr("North-east")], ["90", tr("East")], ["135", tr("South-east")], ["180", tr("South")], ["225", tr("South-west")], ["270", tr("West")], ["315", tr("North-west")]] as const;
const number = (t: string) => (t.trim() === "" ? null : Number(t.replace(",", ".")));
export const dayText = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

interface Props { busy: boolean; onPlace: (lat: number, lon: number, move: boolean) => void; onShow: (date?: string) => void }

export function SkyPanel({ busy, onPlace, onShow }: Props) {
  const v = useWhereState();
  const set = useWhere((s) => s.set);
  const sats = useQuery({ queryKey: ["where-satellites"], queryFn: () => get<Satellite[]>("/api/where/satellites"), staleTime: Infinity });
  if (sats.error) return <ErrorState error={sats.error} onRetry={() => void sats.refetch()} />;
  const today = new Date().toISOString().slice(0, 10);
  const sat = sats.data?.find((s) => s.key === v.satellite);
  return (
    <div className="space-y-5 p-5">
      <PlaceSearch label={tr("Place")} lat={v.lat} lon={v.lon} testid="sky-place" onFound={(lat, lon) => onPlace(lat, lon, true)} />
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (v.lat !== null && v.date && !busy) onShow(); }}>
        <div className="grid grid-cols-2 gap-1.5">
          <Field label={tr("Day")}><input type="date" className="input" aria-label={tr("Day")} min="2001-01-01" max={today} value={v.date} onChange={(e) => set({ date: e.target.value })} /></Field>
          <Field label={tr("Picture width")}>
            <select className="input" aria-label={tr("Picture width")} value={v.wide} onChange={(e) => set({ wide: Number(e.target.value) })}><option value={3}>{tr("City and around")}</option><option value={8}>{tr("Region")}</option><option value={20}>{tr("Several countries")}</option></select>
          </Field>
        </div>
        <Field label={tr("Satellite")}>
          <select className="input" aria-label={tr("Satellite")} value={v.satellite} onChange={(e) => set({ satellite: e.target.value })}>{sats.data?.map((s) => <option key={s.key} value={s.key}>{s.name}, {s.when}</option>)}</select>
        </Field>
        <button className="btn btn-primary btn-lg w-full" disabled={v.lat === null || !v.date || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CloudSun className="h-4 w-4" />}{tr(" Show the sky")}</button>
        <p className="text-xs leading-relaxed text-muted">{tx("{0}NASA gets the day and a rounded position, never your files.{1}", v.lat === null ? tr("Choose a place first. ") : "", sat ? tr(" {0} has pictures since {1}.", sat.name, dayText(sat.first)) : "")}</p>
      </form>
      <Days onOpen={onShow} />
    </div>
  );
}

function Days({ onOpen }: { onOpen: (date: string) => void }) {
  const { lat, lon, wish, date, days: found } = useWhereState();
  const set = useWhere((s) => s.set);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const setFound = (days: { key: string; r: FoundDays } | null) => set({ days });
  const key = JSON.stringify([lat, lon, wish]);
  const change = (w: Partial<DayWish>) => set({ wish: { ...wish, ...w } });
  const [low, high] = [number(wish.min), number(wish.max)];
  const why = lat === null ? tr("Choose a place first.") : Number.isNaN(low) || Number.isNaN(high) ? tr("The temperature must be a number.") : !(wish.sky || wish.rain || wish.wind || low !== null || high !== null) ? tr("Choose the weather.") : "";
  const run = async () => {
    setBusy(true);
    setProblem("");
    const from = project.tag;
    try {
      const r = await post<FoundDays>("/api/where/days", { lat, lon, first: wish.first, last: wish.last, hour_from: wish.from, hour_to: wish.to, sky: wish.sky, rain: wish.rain, wind_from: number(wish.wind), temp_min: low, temp_max: high });
      if (from === project.tag) setFound({ key, r }); // else another project was opened meanwhile
    } catch (e) {
      if (from === project.tag) setFound(null);
      setProblem(errorMessage(e));
    }
    setBusy(false);
  };
  const r = found?.key === key ? found.r : null;
  const hour = (k: "from" | "to", label: string) => <Field label={label}><select className="input" aria-label={label} value={wish[k]} onChange={(e) => change({ [k]: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select></Field>;
  return (
    <form className="space-y-3 border-t border-line pt-5" onSubmit={(e) => { e.preventDefault(); if (!why && !busy) void run(); }}>
      <h2 className="text-[15px] font-semibold">{tr("Find days with this weather")}</h2>
      <div className="grid grid-cols-2 gap-x-1.5 gap-y-3">
        <Field label={tr("First day")}><input type="date" className="input" aria-label={tr("First day")} min="2001-01-01" value={wish.first} onChange={(e) => change({ first: e.target.value })} /></Field>
        <Field label={tr("Last day")}><input type="date" className="input" aria-label={tr("Last day")} min="2001-01-01" value={wish.last} onChange={(e) => change({ last: e.target.value })} /></Field>
        {hour("from", tr("From hour"))}
        {hour("to", tr("To hour"))}
        <Field label={tr("Sky")}><select className="input" aria-label={tr("Sky")} value={wish.sky} onChange={(e) => change({ sky: e.target.value as DayWish["sky"] })}><option value="">{tr("Any")}</option><option value="clear">{tr("Clear")}</option><option value="cloudy">{tr("Cloudy")}</option></select></Field>
        <Field label={tr("Rain")}><select className="input" aria-label={tr("Rain")} value={wish.rain} onChange={(e) => change({ rain: e.target.value as DayWish["rain"] })}><option value="">{tr("Any")}</option><option value="rain">{tr("Raining")}</option><option value="dry">{tr("Dry")}</option></select></Field>
        <Field label={tr("Wind comes from")}><select className="input" aria-label={tr("Wind comes from")} value={wish.wind} onChange={(e) => change({ wind: e.target.value })}>{WINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label={tr("Temperature, °C")}><span className="flex items-center gap-1.5"><input className="input" inputMode="decimal" aria-label={tr("Lowest temperature")} placeholder={tr("Low")} value={wish.min} onChange={(e) => change({ min: e.target.value })} /><input className="input" inputMode="decimal" aria-label={tr("Highest temperature")} placeholder={tr("High")} value={wish.max} onChange={(e) => change({ max: e.target.value })} /></span></Field>
      </div>
      <button className="btn w-full" disabled={!!why || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}{tr(" Find the days")}</button>
      {why && <p className="text-xs text-muted">{why}</p>}
      {problem && <p className="text-[13px] text-danger" role="alert">{problem}</p>}
      {r && (
        <div>
          <p className="text-[13px]" data-testid="days-count"><b>{r.days.length ? tr("{0} possible", plural(r.days.length, "day")) : tr("No day fits")}</b><span className="text-muted">{tx(", {0} looked at{1}", plural(r.looked_at, "day"), r.looked_at < r.asked ? tr(". For the other {0}, NASA has no such data yet", r.asked - r.looked_at) : "")}</span></p>
          <ul className="mt-2" data-testid="days-list">
            {r.days.map((d) => (
              <li key={d.date} className="border-b border-line">
                <button type="button" className={`flex w-full items-baseline gap-2 px-2 py-2 text-start hover:bg-raised ${date === d.date ? "bg-raised" : ""}`} onClick={() => onOpen(d.date)}>
                  <span className="flex-1 text-[14px] font-medium">{dayText(d.date)}</span>
                  <span className="text-xs text-muted tabular-nums">{tx("{0}{1}{2} mm", d.temp !== null ? `${Math.round(d.temp)} °C, ` : "", d.cloud !== null ? tr("{0}% cloud, ", Math.round(d.cloud)) : "", d.rain)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}
