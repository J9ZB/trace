import { useEffect, useRef, useState } from "react";
import { GeoJSONSource, LngLatBounds, Map as MlMap } from "maplibre-gl";
import { MAP_WORDS, BASES, baseStyle, showBase, showPlaces, type Base } from "@/components/baseMap";
import { MapMarker } from "@/features/landmark/MapMarker";
import { shortestWay, type LonLat } from "@/lib/geo";
import { MINE, REAL } from "./mapPicture";
import { tr } from "@/lib/i18n";

const Dot = ({ colour, label }: { colour: string; label: string }) => (
  <span className="flex flex-col items-center">
    <span className="mb-1 rounded bg-bg/90 px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap">{label}</span>
    <span className="block h-4 w-4 rounded-full border-2 border-bg" style={{ background: colour }} />
  </span>
);

/** Small map for a place: click it to answer; after the check it shows both places. */
export function PlaceMap({ mine, real, onPick }: { mine: LonLat | null; real: LonLat | null; onPick?: (p: LonLat) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MlMap | null>(null);
  const [base, setBase] = useState<Base>("satellite");
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const m = new MlMap({ locale: MAP_WORDS, container: el.current!, style: baseStyle(), center: [15, 25], zoom: 0.5, maxZoom: 20, maxPitch: 0, pitchWithRotate: false, dragRotate: false, attributionControl: { compact: true }, fadeDuration: 0 });
    m.touchZoomRotate.disableRotation();
    m.on("load", () => {
      // the credits start folded: open they cover half of this small map
      el.current?.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
      m.addSource("way", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({ id: "way", type: "line", source: "way", paint: { "line-color": "#f3ece4", "line-width": 2 } });
      setMap(m);
    });
    m.on("click", (e) => {
      const { lng, lat } = e.lngLat.wrap();
      pick.current?.([lng, lat]);
    });
    return () => m.remove();
  }, []);
  useEffect(() => {
    if (!map) return;
    showBase(map, base);
    showPlaces(map, base === "satellite", "way");
  }, [map, base]);
  const key = JSON.stringify([mine, real]);
  useEffect(() => {
    if (!map) return;
    const [a, b] = JSON.parse(key) as [LonLat | null, LonLat | null];
    const way = a && b ? shortestWay(a, b) : [];
    void (map.getSource("way") as GeoJSONSource).setData({ type: "FeatureCollection", features: way.length ? [{ type: "Feature", geometry: { type: "LineString", coordinates: way }, properties: {} }] : [] });
    if (way.length) {
      const box = new LngLatBounds();
      for (const p of way) box.extend(p);
      map.fitBounds(box, { padding: { top: 72, bottom: 36, left: 48, right: 48 }, maxZoom: 17, duration: 0 });
    } else if ((a ?? b) && !map.getBounds().contains((a ?? b)!)) map.jumpTo({ center: (a ?? b)!, zoom: Math.max(map.getZoom(), 12) });
    else if ((a ?? b) && map.getZoom() < 3 && !pick.current) map.jumpTo({ center: (a ?? b)!, zoom: 14 });
  }, [map, key]);
  return (
    <div className="relative overflow-hidden rounded-md bg-well">
      <div dir="ltr" ref={el} className="h-60 w-full" data-testid="place-map" data-ready={map ? "1" : undefined} style={onPick ? { cursor: "crosshair" } : undefined} />
      <div className="absolute top-2 end-2 z-10 flex rounded-md border border-line-strong bg-panel p-0.5" role="radiogroup" aria-label={tr("Map")}>
        {BASES.map((b) => <button key={b.v} type="button" role="radio" aria-checked={base === b.v} className={`rounded px-2 py-1 text-xs ${base === b.v ? "bg-raised text-fg" : "text-muted hover:text-fg"}`} onClick={() => setBase(b.v)}>{b.l}</button>)}
      </div>
      {map && mine && <MapMarker map={map} at={mine} anchor="bottom" offset={[0, 8]} inert><Dot colour={MINE} label={tr("You")} /></MapMarker>}
      {map && real && <MapMarker map={map} at={real} anchor="bottom" offset={[0, 8]} inert><Dot colour={REAL} label={tr("Solution")} /></MapMarker>}
    </div>
  );
}
