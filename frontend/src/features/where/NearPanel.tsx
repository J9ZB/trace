import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { Map as MlMap } from "maplibre-gl";
import { ExternalLink, Loader2, MapPin, Plus, Search, X } from "lucide-react";
import { PlaceSearch } from "@/components/PlaceSearch";
import { ErrorState } from "@/components/ui";
import { ClueButton } from "@/features/practice/ClueButton";
import { get, post, project } from "@/lib/api";
import { errorMessage, plural } from "@/lib/format";
import { useWhere, useWhereState, type Thing } from "./store";
import type { NearResult } from "./types";
import { tr, tx } from "@/lib/i18n";
import { thingName } from "@/lib/serverText";

const LARGEST = 60_000;
export type Box = [number, number, number, number];
/** south, west, north, east of what the map shows */
export const boxOf = (m: MlMap): Box => {
  const b = m.getBounds();
  const round = 360 * Math.round(m.getCenter().lng / 360); // the map can be dragged around the world more than once
  return [Math.max(-85, b.getSouth()), b.getWest() - round, Math.min(85, b.getNorth()), b.getEast() - round];
};
/** the same rule as on the server */
export const areaOf = ([s, w, n, e]: Box) => (n - s) * 111.32 * (e - w) * 111.32 * Math.max(0, Math.cos(((s + n) / 2) * (Math.PI / 180)));
const metres = (m: number) => (m < 1000 ? tr("{0} m", Math.round(m)) : tr("{0} km", (m / 1000).toFixed(1)));

interface Props {
  map: MlMap | null;
  result: NearResult | null;
  chosen: number | null;
  onResult: (r: NearResult | null) => void;
  onChoose: (i: number) => void;
}

export function NearPanel({ map, result, chosen, onResult, onChoose }: Props) {
  const { things } = useWhereState();
  const set = useWhere((s) => s.set);
  const kinds = useQuery({ queryKey: ["where-things"], queryFn: () => get<{ key: string; name: string }[]>("/api/where/things"), staleTime: Infinity });
  const [box, setBox] = useState<Box | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (!map) return;
    const on = () => setBox(boxOf(map));
    on();
    map.on("moveend", on);
    return () => void map.off("moveend", on);
  }, [map]);
  const change = (i: number, v: Partial<Thing>) => {
    set({ things: things.map((t, k) => (k === i ? { ...t, ...v } : t)) });
    setProblem("");
  };
  const area = box ? areaOf(box) : Infinity;
  const empty = things.some((t) => !t.key && !t.name.trim());
  const far = things.slice(1).some((t) => !(Number(t.within) >= 1 && Number(t.within) <= 5000));
  const why = area > LARGEST ? tr("Zoom in further: the map shows too large an area to search.") : empty ? tr("Choose a type or enter a name in every row.") : far ? tr("The distance must be between 1 and 5,000 metres.") : "";
  const ask = async () => {
    if (!map) return;
    setBusy(true);
    setProblem("");
    onResult(null);
    const from = project.tag;
    try {
      const r = await post<NearResult>("/api/where/nearby", { box: boxOf(map), things: things.map((t) => ({ key: t.key, name: t.name.trim(), within_m: Number(t.within) || 200 })) });
      if (from === project.tag) onResult(r); // else another project was opened meanwhile
    } catch (e) {
      setProblem(errorMessage(e));
    }
    setBusy(false);
  };
  if (kinds.error) return <ErrorState error={kinds.error} onRetry={() => void kinds.refetch()} />;
  return (
    <div className="space-y-5 p-5">
      <PlaceSearch label={tr("Move the map to")} lat={null} lon={null} testid="near-place" hint={tr("The search covers what the map shows.")} onFound={(lat, lon) => map?.jumpTo({ center: [lon, lat], zoom: 12 })} />
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!why && !busy) void ask(); }}>
        {things.map((t, i) => (
          <fieldset key={i} className="border-t border-line pt-3">
            <legend className="sr-only">{tx("Place {0}", i + 1)}</legend>
            <div className="mb-1.5 flex min-h-8 items-center gap-2 text-[13px]">
              {i === 0 ? <span className="font-semibold">{tr("Find a")}</span> : (
                <><span className="font-semibold">{tr("within")}</span><input className="input w-20 !py-1 tabular-nums" inputMode="numeric" aria-label={tr("Metres to place {0}", i + 1)} value={t.within} onChange={(e) => change(i, { within: e.target.value.replace(/[^\d]/g, "").slice(0, 4) })} /><span>{tr("metres of a")}</span></>
              )}
              {things.length > 1 && i > 0 && <button type="button" className="btn btn-ghost btn-sm ms-auto" aria-label={tr("Remove place {0}", i + 1)} onClick={() => set({ things: things.filter((_, k) => k !== i) })}><X className="h-3.5 w-3.5" /></button>}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <select className="input" aria-label={tr("Type of place {0}", i + 1)} value={t.key} onChange={(e) => change(i, { key: e.target.value })}>
                <option value="">{tr("Anything named")}</option>
                {kinds.data?.map((k) => <option key={k.key} value={k.key}>{thingName(k.name)}</option>)}
              </select>
              <input className="input" dir="auto" aria-label={tr("Name of place {0}", i + 1)} maxLength={60} value={t.name} placeholder={t.key ? tr("Name (optional)") : tr("Name")} onChange={(e) => change(i, { name: e.target.value })} />
            </div>
          </fieldset>
        ))}
        {things.length < 4 && <button type="button" className="btn btn-sm" onClick={() => set({ things: [...things, { key: "", name: "", within: "200" }] })}><Plus className="h-3.5 w-3.5" />{tr(" Add another place")}</button>}
        <button className="btn btn-primary btn-lg w-full" disabled={!!why || busy || !map}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} {busy ? tr("Searching") : tr("Search this area")}</button>
        <p className="text-xs leading-relaxed text-muted" data-testid="near-area">{why || tr("{0} km² on the map. The area and your search are sent to a public OpenStreetMap server.", area < 1 ? tr("Less than 1") : Math.round(area).toLocaleString("en-US"))}</p>
        {problem && <p className="text-[13px] text-danger" role="alert">{problem}</p>}
      </form>
      {result && (
        <section className="border-t border-line pt-4">
          <h2 className="title text-[26px] !leading-none" data-testid="near-count">{result.found ? plural(result.found, "place") : tr("Nothing found")}</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            {tx("{0}{1}OpenStreetMap is not complete, so some places may be missing.{2}", result.found ? (result.found > result.groups.length ? tr("The {0} closest groups are shown. ", result.groups.length) : "") : tr("Try a larger distance or another area. "), result.cut && tr("The area holds more than Trace reads at once, so some are missing: zoom in. "), result.data_from && tr(" Data from {0}.", result.data_from.slice(0, 10)))}
          </p>
          {result.groups.length > 1 && <p className="mt-1.5 text-xs text-muted">{result.asked.length > 1 ? tr("The places that are nearest to each other come first.") : tr("In no special order.")}</p>}
          <ol className="mt-3" data-testid="near-list">
            {result.groups.map((g, i) => (
              <li key={`${g.osm}-${i}`} className={`border-b border-line ${chosen === i ? "bg-raised" : ""}`}>
                <button className="flex w-full gap-3 px-2 py-2.5 text-start hover:bg-raised" aria-pressed={chosen === i} onClick={() => onChoose(i)}>
                  <span className="w-5 shrink-0 text-[13px] text-muted tabular-nums">{i + 1}</span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-medium" dir="auto">{g.name || thingName(g.thing)}</span>{g.near.map((n, k) => <span key={k} className="block truncate text-xs text-muted" dir="auto">{tx("{0} to {1}", metres(n.distance_m), n.name || thingName(n.thing))}</span>)}</span>
                </button>
                {chosen === i && (
                  <div className="flex flex-wrap gap-1.5 px-2 pb-2.5 ps-10">
                    <Link className="btn btn-sm" to={`/landmark?${new URLSearchParams({ lat: String(g.lat), lon: String(g.lon), label: g.name || thingName(g.thing), how: `Found by what stands together: ${result.asked.join(", ")} (OpenStreetMap)` })}`}><MapPin className="h-3.5 w-3.5" />{tr(" Add a pin")}</Link>
                    <a className="btn btn-sm" href={g.osm} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" />{tr(" OpenStreetMap")}</a>
                    <ClueButton start={{
                      saw: result.asked.map(thingName).join(", "),
                      means: tr("{0} at {1}, {2}", g.name || thingName(g.thing), g.lat.toFixed(5), g.lon.toFixed(5)),
                      checked: g.near.map((n) => tr("{0} to {1}", metres(n.distance_m), n.name || thingName(n.thing))).join("; "),
                      source: g.osm,
                    }} />
                  </div>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
