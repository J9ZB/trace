import { useEffect, useRef, useState } from "react";
import { MAP_WORDS } from "@/components/baseMap";
import { GeoJSONSource, LngLatBounds, Map as MlMap, NavigationControl, ScaleControl, setWorkerUrl, type MapLayerMouseEvent, type StyleSpecification } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";

// MapLibre v6 finds its worker next to its own module URL, which breaks once Vite bundles it.
// Point it at the worker file explicitly (Vite copies it into the build).
setWorkerUrl(new URL(workerUrl, window.location.href).href);
import type { GpsPoint } from "@/lib/api";
import { tr } from "@/lib/i18n";

// OpenStreetMap raster tiles (needs internet; markers still show offline on the blank background).
export const TILES = ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"];

export const STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: TILES,
      tileSize: 256,
      maxzoom: 19,
      attribution: tr("© OpenStreetMap contributors"),
    },
  },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#222222" } },
    { id: "osm", type: "raster", source: "osm", paint: { "raster-saturation": -0.6, "raster-brightness-max": 0.75 } },
  ],
};

/** Clustered markers for GPS-tagged evidence. Clicking a point calls onSelect(evidence_id). */
export function GpsMap({ points, onSelect, focus, className = "" }: { points: GpsPoint[]; onSelect: (id: number) => void; focus?: GpsPoint | null; className?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (!el.current) return;
    const m = new MlMap({ locale: MAP_WORDS, container: el.current, style: STYLE, center: [45, 25], zoom: 2, attributionControl: { compact: true } });
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    m.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
    map.current = m;
    m.on("load", () => {
      m.addSource("pts", { type: "geojson", data: { type: "FeatureCollection", features: [] }, cluster: true, clusterRadius: 40, clusterMaxZoom: 14 });
      m.addLayer({ id: "clusters", type: "circle", source: "pts", filter: ["has", "point_count"], paint: { "circle-color": "#ff4d4d", "circle-opacity": 0.85, "circle-radius": ["step", ["get", "point_count"], 14, 10, 18, 50, 24], "circle-stroke-width": 2, "circle-stroke-color": "#141414" } });
      m.addLayer({ id: "cluster-count", type: "symbol", source: "pts", filter: ["has", "point_count"], layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 12 }, paint: { "text-color": "#221000" } });
      m.addLayer({ id: "point", type: "circle", source: "pts", filter: ["!", ["has", "point_count"]], paint: { "circle-color": ["match", ["get", "kind"], "video", "#ff4d4d", "#a9bfdc"], "circle-radius": 7, "circle-stroke-width": 2, "circle-stroke-color": "#141414" } });
      m.on("click", "clusters", async (e: MapLayerMouseEvent) => {
        const f = e.features?.[0];
        if (!f) return;
        const zoom = await (m.getSource("pts") as GeoJSONSource).getClusterExpansionZoom(f.properties.cluster_id as number);
        m.easeTo({ center: (f.geometry as unknown as { coordinates: [number, number] }).coordinates, zoom });
      });
      m.on("click", "point", (e: MapLayerMouseEvent) => {
        const f = e.features?.[0];
        if (f) onSelectRef.current(Number(f.properties.id));
      });
      for (const layer of ["clusters", "point"]) {
        m.on("mouseenter", layer, () => (m.getCanvas().style.cursor = "pointer"));
        m.on("mouseleave", layer, () => (m.getCanvas().style.cursor = ""));
      }
      setReady(true);
    });
    return () => {
      m.remove();
      map.current = null;
      setReady(false);
    };
  }, []);

  // update data + fit bounds whenever points change
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const src = m.getSource("pts") as GeoJSONSource | undefined;
    if (!src) return;
    src.setData({
      type: "FeatureCollection",
      features: points.map((p) => ({ type: "Feature", geometry: { type: "Point", coordinates: [p.lon, p.lat] }, properties: { id: p.evidence_id, kind: p.kind, name: p.original_name } })),
    });
    if (points.length === 1) m.jumpTo({ center: [points[0].lon, points[0].lat], zoom: 12 });
    else if (points.length > 1) {
      const b = new LngLatBounds();
      points.forEach((p) => b.extend([p.lon, p.lat]));
      m.fitBounds(b, { padding: 60, maxZoom: 14, duration: 0 });
    }
  }, [points, ready]);

  useEffect(() => {
    if (focus && map.current) map.current.flyTo({ center: [focus.lon, focus.lat], zoom: 13 });
  }, [focus]);

  return <div dir="ltr" ref={el} className={`overflow-hidden rounded-lg border border-line ${className}`} data-testid="gps-map" />;
}
