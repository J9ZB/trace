import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CloudSun, Loader2, Search } from "lucide-react";
import { PlaceSearch } from "@/components/PlaceSearch";
import { ErrorState, Field } from "@/components/ui";
import { get, post } from "@/lib/api";
import { errorMessage, plural } from "@/lib/format";
import { useWhere, useWhereState, type DayWish } from "./store";
import type { FoundDays, Satellite } from "./types";

export const WINDS = [["", "Any"], ["0", "North"], ["45", "North-east"], ["90", "East"], ["135", "South-east"], ["180", "South"], ["225", "South-west"], ["270", "West"], ["315", "North-west"]] as const;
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
      <PlaceSearch label="Place" lat={v.lat} lon={v.lon} testid="sky-place" onFound={(lat, lon) => onPlace(lat, lon, true)} />
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (v.lat !== null && v.date && !busy) onShow(); }}>
        <div className="grid grid-cols-2 gap-1.5">
          <Field label="Day"><input type="date" className="input" aria-label="Day" min="2001-01-01" max={today} value={v.date} onChange={(e) => set({ date: e.target.value })} /></Field>
          <Field label="Picture width">
            <select className="input" aria-label="Picture width" value={v.wide} onChange={(e) => set({ wide: Number(e.target.value) })}><option value={3}>City and around</option><option value={8}>Region</option><option value={20}>Several countries</option></select>
          </Field>
        </div>
        <Field label="Satellite">
          <select className="input" aria-label="Satellite" value={v.satellite} onChange={(e) => set({ satellite: e.target.value })}>{sats.data?.map((s) => <option key={s.key} value={s.key}>{s.name}, {s.when}</option>)}</select>
        </Field>
        <button className="btn btn-primary btn-lg w-full" disabled={v.lat === null || !v.date || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CloudSun className="h-4 w-4" />} Show the sky</button>
        <p className="text-xs leading-relaxed text-muted">{v.lat === null ? "Choose a place first. " : ""}NASA gets the day and a rounded position, never your files.{sat ? ` ${sat.name} has pictures since ${dayText(sat.first)}.` : ""}</p>
      </form>
      <Days onOpen={onShow} />
    </div>
  );
}

function Days({ onOpen }: { onOpen: (date: string) => void }) {
  const { lat, lon, wish, date } = useWhereState();
  const set = useWhere((s) => s.set);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [found, setFound] = useState<{ key: string; r: FoundDays } | null>(null);
  const key = JSON.stringify([lat, lon, wish]);
  const change = (w: Partial<DayWish>) => set({ wish: { ...wish, ...w } });
  const [low, high] = [number(wish.min), number(wish.max)];
  const why = lat === null ? "Choose a place first." : Number.isNaN(low) || Number.isNaN(high) ? "The temperature must be a number." : !(wish.sky || wish.rain || wish.wind || low !== null || high !== null) ? "Say what the weather was like." : "";
  const run = async () => {
    setBusy(true);
    setProblem("");
    try {
      setFound({ key, r: await post<FoundDays>("/api/where/days", { lat, lon, first: wish.first, last: wish.last, hour_from: wish.from, hour_to: wish.to, sky: wish.sky, rain: wish.rain, wind_from: number(wish.wind), temp_min: low, temp_max: high }) });
    } catch (e) {
      setFound(null);
      setProblem(errorMessage(e));
    }
    setBusy(false);
  };
  const r = found?.key === key ? found.r : null;
  const hour = (k: "from" | "to", label: string) => <Field label={label}><select className="input" aria-label={label} value={wish[k]} onChange={(e) => change({ [k]: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select></Field>;
  return (
    <form className="space-y-3 border-t border-line pt-5" onSubmit={(e) => { e.preventDefault(); if (!why && !busy) void run(); }}>
      <h2 className="text-[15px] font-semibold">Which day looked like this?</h2>
      <div className="grid grid-cols-2 gap-x-1.5 gap-y-3">
        <Field label="First day"><input type="date" className="input" aria-label="First day" min="2001-01-01" value={wish.first} onChange={(e) => change({ first: e.target.value })} /></Field>
        <Field label="Last day"><input type="date" className="input" aria-label="Last day" min="2001-01-01" value={wish.last} onChange={(e) => change({ last: e.target.value })} /></Field>
        {hour("from", "From hour")}
        {hour("to", "To hour")}
        <Field label="Sky"><select className="input" aria-label="Sky" value={wish.sky} onChange={(e) => change({ sky: e.target.value as DayWish["sky"] })}><option value="">Any</option><option value="clear">Clear</option><option value="cloudy">Cloudy</option></select></Field>
        <Field label="Rain"><select className="input" aria-label="Rain" value={wish.rain} onChange={(e) => change({ rain: e.target.value as DayWish["rain"] })}><option value="">Any</option><option value="rain">Raining</option><option value="dry">Dry</option></select></Field>
        <Field label="Wind comes from"><select className="input" aria-label="Wind comes from" value={wish.wind} onChange={(e) => change({ wind: e.target.value })}>{WINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Temperature, °C"><span className="flex items-center gap-1.5"><input className="input" inputMode="decimal" aria-label="Lowest temperature" placeholder="Low" value={wish.min} onChange={(e) => change({ min: e.target.value })} /><input className="input" inputMode="decimal" aria-label="Highest temperature" placeholder="High" value={wish.max} onChange={(e) => change({ max: e.target.value })} /></span></Field>
      </div>
      <button className="btn w-full" disabled={!!why || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Find the days</button>
      {why && <p className="text-xs text-muted">{why}</p>}
      {problem && <p className="text-[13px] text-danger" role="alert">{problem}</p>}
      {r && (
        <div>
          <p className="text-[13px]" data-testid="days-count"><b>{r.days.length ? `${plural(r.days.length, "day")} ${r.days.length === 1 ? "fits" : "fit"}` : "No day fits"}</b><span className="text-muted">, {plural(r.looked_at, "day")} looked at{r.looked_at < r.asked ? `. For the other ${r.asked - r.looked_at}, NASA has no such data yet` : ""}</span></p>
          <ul className="mt-2" data-testid="days-list">
            {r.days.map((d) => (
              <li key={d.date} className="border-b border-line">
                <button type="button" className={`flex w-full items-baseline gap-2 px-2 py-2 text-start hover:bg-raised ${date === d.date ? "bg-raised" : ""}`} onClick={() => onOpen(d.date)}>
                  <span className="flex-1 text-[14px] font-medium">{dayText(d.date)}</span>
                  <span className="text-xs text-muted tabular-nums">{d.temp !== null ? `${Math.round(d.temp)} °C, ` : ""}{d.cloud !== null ? `${Math.round(d.cloud)}% cloud, ` : ""}{d.rain} mm</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}
