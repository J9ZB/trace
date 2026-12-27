import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { Map as MlMap } from "maplibre-gl";
import { Lightbulb, Loader2 } from "lucide-react";
import { BASES, type Base } from "@/components/baseMap";
import { loadWorld } from "@/components/WorldMap";
import { SendClue } from "@/features/practice/SendClue";
import type { ClueValues } from "@/features/practice/types";
import { get, project } from "@/lib/api";
import { errorMessage, plural } from "@/lib/format";
import { KIND, halvesOf, judge } from "./clues";
import { CountryPanel } from "./CountryPanel";
import { CountryView } from "./CountryView";
import { NearPanel } from "./NearPanel";
import { skyPicture, type SkyPicture } from "./satellite";
import { SkyPanel, dayText } from "./SkyPanel";
import { useWhere, useWhereState, type Question } from "./store";
import type { DayWeather, NearResult } from "./types";
import { Weather } from "./Weather";
import { WhereMap } from "./WhereMap";
import { tr, tx } from "@/lib/i18n";

const QUESTIONS: [Question, string, string][] = [
  ["country", tr("Country"), tr("Find the country from signs, sockets, traffic or phone numbers")],
  ["near", tr("Nearby places"), tr("Find a spot where these places are close together")],
  ["sky", tr("Past weather"), tr("Weather and satellite picture of a day")],
];

export function WherePage() {
  // places and clues of another project are dropped before the first look
  useState(() => useWhere.getState().tag !== project.tag && useWhere.getState().set({}));
  const v = useWhereState();
  const set = useWhere((s) => s.set);
  const [params, setParams] = useSearchParams();
  const [map, setMap] = useState<MlMap | null>(null);
  const [base, setBase] = useState<Base>("satellite");
  const [near, setNear] = useState<NearResult | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [picture, setPicture] = useState<SkyPicture | null>(null);
  const [pictureError, setPictureError] = useState("");
  const [loading, setLoading] = useState(false);
  const [shown, setShown] = useState(true);
  const [asked, setAsked] = useState<{ lat: number; lon: number; date: string } | null>(null);
  const [clue, setClue] = useState<Partial<ClueValues> | null>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const weather = useQuery({
    queryKey: ["where-weather", asked],
    queryFn: () => get<DayWeather>(`/api/where/weather?${new URLSearchParams({ lat: String(asked!.lat), lon: String(asked!.lon), on: asked!.date })}`),
    enabled: !!asked,
    retry: false,
    staleTime: Infinity,
  });
  const forget = () => {
    running.current?.abort();
    setLoading(false);
    setPicture(null);
    setPictureError("");
    setAsked(null);
  };
  const place = (lat: number, lon: number, move: boolean) => {
    forget();
    set({ lat: +lat.toFixed(6), lon: +lon.toFixed(6) });
    if (move) map?.jumpTo({ center: [lon, lat], zoom: 6.5 });
  };
  const show = async (date = v.date) => {
    const { lat, lon, satellite, wide } = useWhere.getState().v;
    if (lat === null || lon === null) return;
    forget();
    set({ date });
    setAsked({ lat, lon, date });
    const run = new AbortController();
    running.current = run;
    setLoading(true);
    try {
      const p = await skyPicture(lat, lon, date, satellite, wide, run.signal);
      if (run.signal.aborted) return;
      setPicture(p);
      setShown(true);
      map?.fitBounds([p.corners[3], p.corners[1]], { padding: 20, animate: false });
    } catch (e) {
      if (run.signal.aborted) return;
      setPictureError(errorMessage(e));
    }
    setLoading(false);
  };

  // opened from another page with a place or a question
  useEffect(() => {
    const q = params.get("q");
    const [lat, lon] = [params.get("lat"), params.get("lon")];
    if (q === null && lat === null) return;
    if (QUESTIONS.some(([k]) => k === q)) set({ question: q as Question });
    if (lat !== null && lon !== null && Number.isFinite(+lat) && Number.isFinite(+lon)) place(+lat, +lon, true);
    setParams({}, { replace: true });
    // read once for every address
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);
  useEffect(() => {
    const g = chosen !== null ? near?.groups[chosen] : undefined;
    if (!map || !g) return;
    const all = [g, ...g.near];
    map.fitBounds([[Math.min(...all.map((p) => p.lon)), Math.min(...all.map((p) => p.lat))], [Math.max(...all.map((p) => p.lon)), Math.max(...all.map((p) => p.lat))]], { padding: 120, maxZoom: 18, animate: false });
  }, [map, near, chosen]);
  // the map is new after every change of question
  useEffect(() => {
    if (map && useWhere.getState().v.question === "sky" && v.lat !== null) map.jumpTo({ center: [v.lon!, v.lat], zoom: 6.5 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map]);
  const ask = (question: Question) => {
    setChosen(null);
    set({ question });
  };
  const w = weather.data;

  return (
    <div className="flex h-full min-w-0">
      <div className="flex w-[392px] shrink-0 flex-col overflow-y-auto border-e border-line bg-bg" data-testid="where-panel">
        <h1 className="sr-only">{tr("Find location")}</h1>
        <div className="border-b border-line p-5 pb-3" role="radiogroup" aria-label={tr("What do you want to know?")}>
          {QUESTIONS.map(([q, title, sub]) => (
            <button key={q} role="radio" aria-checked={v.question === q} onClick={() => ask(q)} className="group block w-full py-2 text-start">
              <span className={`title block text-[32px] !leading-none transition-colors ${v.question === q ? "!text-accent" : "!text-faint group-hover:!text-fg"}`}>{title}</span>
              {v.question === q && <span className="mt-1.5 block text-[13px] text-muted">{sub}</span>}
            </button>
          ))}
        </div>
        {v.question === "country" ? <CountryPanel /> : v.question === "near" ? <NearPanel map={map} result={near} chosen={chosen} onResult={(r) => { setNear(r); setChosen(null); }} onChoose={setChosen} /> : <SkyPanel busy={loading || weather.isFetching} onPlace={place} onShow={(d) => void show(d)} />}
        {v.question === "country" && v.clues.length > 0 && <div className="px-5 pb-5"><button className="btn btn-sm" onClick={() => void countryClue()}><Lightbulb className="h-3.5 w-3.5" />{tr(" Use as a clue in an exercise")}</button></div>}
        {v.question === "sky" && w && <div className="px-5 pb-5"><button className="btn btn-sm" onClick={() => setClue({ saw: tr("The weather on {0}", dayText(w.date)), means: `${w.summary.join(". ")}.`, checked: tr("NASA POWER, a square of about 50 km") })}><Lightbulb className="h-3.5 w-3.5" />{tr(" Use as a clue in an exercise")}</button></div>}
      </div>
      {v.question === "country" ? <div className="min-w-0 flex-1"><CountryView /></div> : (
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1 overflow-hidden bg-well">
            <WhereMap key={v.question} base={base} place={v.question === "sky" && v.lat !== null ? [v.lon!, v.lat] : null} groups={v.question === "near" ? near?.groups ?? [] : []} chosen={chosen} picture={v.question === "sky" && shown ? picture : null} onChoose={setChosen} onMap={setMap}
              onClick={([lon, lat]) => v.question === "sky" && place(lat, lon, false)} />
            <div className="absolute end-3 top-3 z-20 flex rounded-md border border-line-strong bg-panel p-0.5" role="radiogroup" aria-label={tr("Map")}>
              {BASES.map((b) => <button key={b.v} role="radio" aria-checked={base === b.v} className={`rounded px-2.5 py-1.5 text-xs font-medium ${base === b.v ? "bg-raised text-fg" : "text-muted hover:text-fg"}`} onClick={() => setBase(b.v)}>{b.l}</button>)}
            </div>
            {v.question === "sky" && (loading || pictureError || picture) && (
              <div className="absolute start-3 top-3 z-20 max-w-[420px] rounded-md border border-line-strong bg-panel px-3 py-2 text-[13px]" role="status" data-testid="sky-status">
                {loading ? <span className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />{tr(" Loading the satellite picture")}</span> : pictureError ? <span className="text-danger">{pictureError}</span> : <label className="flex items-center gap-2"><input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} />{tx(" Satellite picture of {0} {1}", dayText(asked?.date ?? v.date), <span className="text-muted">{tr("NASA GIBS")}</span>)}</label>}
              </div>
            )}
          </div>
          {v.question === "sky" && asked && <div className="max-h-[320px] shrink-0 overflow-y-auto border-t border-line"><Weather data={w} error={weather.error} waiting={weather.isFetching} /></div>}
        </div>
      )}
      {clue && <SendClue start={clue} onClose={() => setClue(null)} />}
    </div>
  );

  async function countryClue() {
    const shapes = await loadWorld().catch(() => []);
    const fit = judge(v.clues, halvesOf(shapes)).filter((r) => r.state === "fits").map((r) => r.country.name);
    const list = fit.length > 12 ? tr("{0} and {1} more", fit.slice(0, 12).join(", "), fit.length - 12) : fit.join(", ");
    setClue({ saw: v.clues.map((c) => `${KIND[c.kind]}: ${c.label}${c.sure ? "" : tr(" (maybe)")}`).join("; "), means: fit.length ? tr("Fits {0}: {1}", plural(fit.length, "place"), list) : tr("No place fits every clue"), checked: tr("Trace's country tables") });
  }
}
