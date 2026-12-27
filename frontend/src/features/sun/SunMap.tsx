import { useEffect, useRef, useState, type ReactNode } from "react";
import { GeoJSONSource, Map as MlMap, ScaleControl, type MapMouseEvent } from "maplibre-gl";
import { MAP_WORDS, baseStyle, showBase, showPlaces, type Base } from "@/components/baseMap";
import { MapMarker } from "@/features/landmark/MapMarker";
import { measureLine, type LonLat } from "@/lib/geo";
import { SunDial } from "./SunDial";
import type { DayResult, PlacesResult } from "./types";
import { tr } from "@/lib/i18n";

const NONE: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

interface Props {
  place: LonLat | null;
  day: DayResult | null;
  band: PlacesResult | null;
  base: Base;
  /** two clicks along a shadow: from the foot to the end */
  drawing: boolean;
  onShadow: (from: LonLat, m: number, bearing: number) => void;
  onPlace: (p: LonLat) => void;
  onMap: (m: MlMap | null) => void;
  children?: ReactNode;
}

export function SunMap({ place, day, band, base, drawing, onShadow, onPlace, onMap, children }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MlMap | null>(null);
  const [from, setFrom] = useState<LonLat | null>(null);
  const [to, setTo] = useState<LonLat | null>(null);
  const now = useRef({ drawing, from, onShadow, onPlace, onMap });
  now.current = { drawing, from, onShadow, onPlace, onMap };

  useEffect(() => {
    const m = new MlMap({ locale: MAP_WORDS, container: el.current!, style: baseStyle(), center: [25, 24], zoom: 1.8, maxZoom: 21, maxPitch: 0, pitchWithRotate: false, dragRotate: false, attributionControl: { compact: false }, canvasContextAttributes: { preserveDrawingBuffer: true }, fadeDuration: 0 });
    m.touchZoomRotate.disableRotation();
    m.keyboard.disableRotation();
    m.addControl(new ScaleControl({ unit: "metric" }), "bottom-right");
    m.on("load", () => {
      m.addSource("band", { type: "geojson", data: NONE });
      m.addLayer({ id: "band", type: "fill", source: "band", paint: { "fill-color": "#ff4d4d", "fill-opacity": 0.42, "fill-antialias": false } });
      // keeps a thin band visible on the world map; the band is made of pieces, so up close their edges would be stripes
      m.addLayer({ id: "band-edge", type: "line", source: "band", maxzoom: 5, paint: { "line-color": "#ff7a75", "line-width": 1.5, "line-opacity": ["interpolate", ["linear"], ["zoom"], 2.5, 1, 4, 0] } });
      m.addSource("draw", { type: "geojson", data: NONE });
      m.addLayer({ id: "draw-case", type: "line", source: "draw", layout: { "line-cap": "round" }, paint: { "line-color": "#f3ece4", "line-width": 7 } });
      m.addLayer({ id: "draw", type: "line", source: "draw", layout: { "line-cap": "round" }, paint: { "line-color": "#0b0909", "line-width": 4 } });
      setMap(m);
      now.current.onMap(m);
    });
    m.on("click", (e: MapMouseEvent) => {
      const { lng, lat } = e.lngLat.wrap();
      const s = now.current;
      if (!s.drawing) return s.onPlace([lng, lat]);
      if (!s.from) {
        setFrom([lng, lat]);
        setTo(null);
        return;
      }
      const r = measureLine(s.from, [lng, lat]);
      if (r.m <= 0) return;
      s.onShadow(s.from, r.m, r.bearing);
      setFrom(null);
      setTo(null);
    });
    m.on("mousemove", (e) => {
      if (!now.current.drawing || !now.current.from) return;
      const { lng, lat } = e.lngLat.wrap();
      setTo([lng, lat]);
    });
    return () => {
      now.current.onMap(null);
      m.remove();
    };
  }, []);

  useEffect(() => {
    if (!drawing) {
      setFrom(null);
      setTo(null);
    }
    if (map) map.getCanvas().style.cursor = "crosshair";
  }, [map, drawing]);
  useEffect(() => {
    if (!map) return;
    showBase(map, base);
    showPlaces(map, base === "satellite", "band");
  }, [map, base]);
  useEffect(() => {
    void (map?.getSource("band") as GeoJSONSource | undefined)?.setData(band && !band.empty ? { type: "Feature", geometry: band.band, properties: {} } : NONE);
  }, [map, band]);
  useEffect(() => {
    void (map?.getSource("draw") as GeoJSONSource | undefined)?.setData(from && to ? { type: "Feature", geometry: { type: "LineString", coordinates: [from, to] }, properties: {} } : NONE);
  }, [map, from, to]);

  const live = from && to ? measureLine(from, to) : null;
  return (
    <>
      <div dir="ltr" ref={el} className="map-with-tools h-full w-full" data-testid="sun-map" data-ready={map ? "1" : undefined} />
      {map && band && !band.empty && (
        <MapMarker map={map} at={[band.overhead.lon, band.overhead.lat]} inert>
          <span className="block h-5 w-5 rounded-full border-2 border-bg bg-warn" title={tr("The sun is straight overhead here")} />
        </MapMarker>
      )}
      {map && place && (day ? <MapMarker map={map} at={place} inert><SunDial day={day} /></MapMarker> : <MapMarker map={map} at={place} inert><span className="block h-4 w-4 rounded-full border-2 border-bg bg-fg" /></MapMarker>)}
      {map && from && <MapMarker map={map} at={from} inert><span className="block h-3 w-3 rounded-full border-2 border-bg bg-accent" /></MapMarker>}
      {drawing && (
        <p className="pointer-events-none absolute top-16 left-1/2 z-20 -translate-x-1/2 rounded-md bg-bg/95 px-3 py-2 text-[13px] tabular-nums" role="status">
          {live ? tr("{0} m towards {1}°. Click the end of the shadow.", live.m.toFixed(1), live.bearing.toFixed(1)) : from ? tr("Now click the end of the shadow.") : tr("Click where the object stands on the ground.")}
        </p>
      )}
      {children}
    </>
  );
}
