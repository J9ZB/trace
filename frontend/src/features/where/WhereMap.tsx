import { useEffect, useRef, useState } from "react";
import { GeoJSONSource, Map as MlMap, ScaleControl } from "maplibre-gl";
import { MAP_WORDS, baseStyle, showBase, showPlaces, type Base } from "@/components/baseMap";
import { MapMarker } from "@/features/landmark/MapMarker";
import type { LonLat } from "@/lib/geo";
import type { SkyPicture } from "./satellite";
import type { Group } from "./types";
import { tr } from "@/lib/i18n";
import { thingName } from "@/lib/serverText";

const NONE: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

interface Props {
  base: Base;
  place: LonLat | null;
  groups: Group[];
  chosen: number | null;
  picture: SkyPicture | null;
  onChoose: (i: number) => void;
  onClick: (p: LonLat) => void;
  onMap: (m: MlMap | null) => void;
}

export function WhereMap({ base, place, groups, chosen, picture, onChoose, onClick, onMap }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MlMap | null>(null);
  const now = useRef({ onClick, onMap });
  now.current = { onClick, onMap };
  useEffect(() => {
    const m = new MlMap({ locale: MAP_WORDS, container: el.current!, style: baseStyle(), center: [25, 24], zoom: 1.8, maxZoom: 21, maxPitch: 0, pitchWithRotate: false, dragRotate: false, attributionControl: { compact: false }, fadeDuration: 0 });
    m.touchZoomRotate.disableRotation();
    m.keyboard.disableRotation();
    m.addControl(new ScaleControl({ unit: "metric" }), "bottom-right");
    m.on("load", () => {
      m.addSource("near", { type: "geojson", data: NONE });
      m.addLayer({ id: "near", type: "line", source: "near", layout: { "line-cap": "round" }, paint: { "line-color": "#e0202f", "line-width": 3 } });
      setMap(m);
      now.current.onMap(m);
    });
    m.on("click", (e) => {
      const { lng, lat } = e.lngLat.wrap();
      now.current.onClick([lng, lat]);
    });
    return () => {
      now.current.onMap(null);
      m.remove();
    };
  }, []);
  useEffect(() => {
    if (!map) return;
    showBase(map, base);
    showPlaces(map, base === "satellite", "near");
  }, [map, base]);
  useEffect(() => {
    void (map?.getSource("near") as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: groups.flatMap((g) => g.near.map((n) => ({ type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: [[g.lon, g.lat], [n.lon, n.lat]] } }))),
    });
  }, [map, groups]);
  useEffect(() => {
    if (!map || !picture) return;
    map.addSource("sky", { type: "image", url: picture.url, coordinates: picture.corners });
    map.addLayer({ id: "sky", type: "raster", source: "sky", paint: { "raster-fade-duration": 0 } }, map.getLayer("places") ? "places" : "near");
    return () => {
      // the whole map may already be gone
      if (!map.style) return;
      if (map.getLayer("sky")) map.removeLayer("sky");
      if (map.getSource("sky")) map.removeSource("sky");
    };
  }, [map, picture]);

  return (
    <>
      <div dir="ltr" ref={el} className="map-with-tools h-full w-full" data-testid="where-map" data-ready={map ? "1" : undefined} data-picture={picture ? "1" : undefined} />
      {map && place && <MapMarker map={map} at={place} inert z={3}><span className="block h-4 w-4 rounded-full border-2 border-bg bg-fg" /></MapMarker>}
      {map && chosen !== null && groups[chosen]?.near.map((n, i) => (
        <MapMarker key={`${n.osm}-${i}`} map={map} at={[n.lon, n.lat]} inert z={2}><span className="block rounded bg-bg/90 px-1.5 py-0.5 text-xs whitespace-nowrap">{n.name || thingName(n.thing)}</span></MapMarker>
      ))}
      {map && groups.map((g, i) => (
        <MapMarker key={`${g.osm}-${i}`} map={map} at={[g.lon, g.lat]} z={i === chosen ? 5 : 1}>
          <button className={`flex h-7 min-w-7 items-center justify-center rounded-full border-2 border-bg px-1.5 text-xs font-semibold tabular-nums ${i === chosen ? "bg-fg text-bg" : "bg-accent text-white"}`} aria-label={tr("Result {0}", i + 1)} onClick={() => onChoose(i)}>{i + 1}</button>
        </MapMarker>
      ))}
    </>
  );
}
