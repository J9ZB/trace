import { useEffect, useRef, useState } from "react";
import { LngLatBounds, Map as MlMap, Marker, NavigationControl, ScaleControl, type GeoJSONSource } from "maplibre-gl";
import { MAP_WORDS, BASES, baseStyle, showBase, showRoads, type Base } from "@/components/baseMap";
import { circle, destination, type LonLat } from "@/lib/geo";
import { colourOf, titleOf, type Viewpoint } from "./types";
import { tr } from "@/lib/i18n";

interface Props {
  viewpoints: Viewpoint[];
  selected: number | null;
  onSelect: (id: number) => void;
  draft: LonLat | null;
  picking: boolean;
  onPick: (p: LonLat) => void;
  azimuth: number | null;
}

const line = (coordinates: LonLat[], properties: Record<string, unknown>) => ({ type: "Feature" as const, geometry: { type: "LineString" as const, coordinates }, properties });

/** Viewpoints on a map, with the range that was searched and how far each place can see. */
export function TerrainMap({ viewpoints, selected, onSelect, draft, picking, onPick, azimuth }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const [base, setBase] = useState<Base>("streets");
  const [roads, setRoads] = useState(false);
  const [failed, setFailed] = useState(false);
  const now = useRef({ picking, onPick, onSelect });
  now.current = { picking, onPick, onSelect };

  useEffect(() => {
    if (!el.current) return;
    const m = new MlMap({ locale: MAP_WORDS, container: el.current, style: baseStyle(), center: [45, 25], zoom: 2, attributionControl: { compact: false } });
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    m.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
    m.on("error", () => setFailed(true));
    m.on("click", (e) => now.current.picking && now.current.onPick([e.lngLat.wrap().lng, e.lngLat.lat]));
    m.on("load", () => {
      m.addSource("lines", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      const colour = ["get", "colour"] as never;
      m.addLayer({ id: "sight", type: "line", source: "lines", filter: ["==", ["get", "what"], "sight"], paint: { "line-color": colour, "line-width": 1.6, "line-opacity": 0.9 } });
      m.addLayer({ id: "range", type: "line", source: "lines", filter: ["==", ["get", "what"], "range"], paint: { "line-color": colour, "line-width": 1.5, "line-dasharray": [4, 3], "line-opacity": 0.8 } });
      m.addLayer({ id: "ray", type: "line", source: "lines", filter: ["==", ["get", "what"], "ray"], paint: { "line-color": "#ffffff", "line-width": 2.5 } });
      setReady(true);
    });
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    if (!ready || !map.current) return;
    setFailed(false);
    showBase(map.current, base);
    showRoads(map.current, roads, "sight");
  }, [base, roads, ready]);

  useEffect(() => {
    if (map.current) map.current.getCanvas().style.cursor = picking ? "crosshair" : "";
  }, [picking, ready]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const pins = viewpoints.map((v) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "terrain-pin";
      b.style.setProperty("--pin", colourOf(v.label));
      b.dataset.on = String(v.id === selected);
      b.textContent = v.label;
      b.title = titleOf(v);
      b.setAttribute("aria-label", tr("Viewpoint {0}", titleOf(v)));
      b.onclick = (e) => {
        e.stopPropagation();
        now.current.onSelect(v.id);
      };
      return new Marker({ element: b }).setLngLat([v.lon, v.lat]).addTo(m);
    });
    return () => pins.forEach((p) => p.remove());
  }, [viewpoints, selected, ready]);

  useEffect(() => {
    if (!map.current || !ready || !draft) return;
    const pin = new Marker({ color: "#ffffff" }).setLngLat(draft).addTo(map.current);
    return () => void pin.remove();
  }, [draft, ready]);

  const main = viewpoints.find((v) => v.id === selected);
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const features = [];
    if (main) {
      const at: LonLat = [main.lon, main.lat];
      const h = main.horizon;
      const colour = colourOf(main.label);
      features.push(line(circle(at, main.range_km * 1000), { what: "range", colour }));
      if (h) {
        const edge = h.distance_m.map((d, i) => destination(at, i * h.step_deg, d));
        features.push(line([...edge, edge[0]], { what: "sight", colour }));
        if (azimuth !== null) features.push(line([at, edge[Math.round(azimuth / h.step_deg) % edge.length]], { what: "ray", colour }));
      }
    }
    (m.getSource("lines") as GeoJSONSource).setData({ type: "FeatureCollection", features });
  }, [main, azimuth, ready]);

  // look at the selected place; the first time, at all of them
  const seen = useRef("");
  useEffect(() => {
    const m = map.current;
    const key = main ? `${main.id} ${main.lat} ${main.lon} ${main.range_km}` : "";
    if (!m || !ready || !main || key === seen.current) return;
    const b = new LngLatBounds();
    circle([main.lon, main.lat], main.range_km * 1000, 24).forEach((p) => b.extend(p));
    m.fitBounds(b, { padding: 24, duration: seen.current && !matchMedia("(prefers-reduced-motion: reduce)").matches ? 700 : 0 });
    seen.current = key;
  }, [main, ready]);

  return (
    <div className="relative h-full overflow-hidden rounded-lg border border-line">
      <div dir="ltr" ref={el} className="h-full w-full" data-testid="terrain-map" data-ready={ready ? "1" : "0"} />
      <div className="absolute top-2 start-2 flex items-center gap-3 rounded-md border border-line-strong bg-bg px-2 py-1.5 text-[13px]">
        <div className="flex gap-0.5" role="group" aria-label={tr("Map background")}>
          {BASES.map((b) => (
            <button key={b.v} aria-pressed={base === b.v} onClick={() => setBase(b.v)} title={b.v === "satellite" ? tr("Pictures come from Esri over the internet, so Esri can see which area is opened") : undefined} className={`rounded px-2 py-1 ${base === b.v ? "bg-raised font-medium text-accent" : "text-muted hover:text-fg"}`}>{b.l}</button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 border-s border-line ps-3 text-muted"><input type="checkbox" checked={roads} onChange={(e) => setRoads(e.target.checked)} />{tr(" Roads and borders")}</label>
      </div>
      {failed && <div className="absolute bottom-9 start-2 rounded bg-bg px-2 py-1 text-xs text-warn" role="status">{tr("Some map pictures could not be loaded. Places and lines are still exact.")}</div>}
      {picking && <div className="pointer-events-none absolute top-14 start-2 rounded border border-accent/60 bg-bg px-2 py-1 text-xs text-accent">{tr("Click the map to choose the place")}</div>}
    </div>
  );
}
