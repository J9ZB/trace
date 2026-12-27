import type { Map as MlMap, StyleSpecification } from "maplibre-gl";
import { STYLE } from "./GpsMap";
import { tr } from "@/lib/i18n";

export type Base = "streets" | "relief" | "satellite";
export const BASES: { v: Base; l: string }[] = [{ v: "streets", l: tr("Streets") }, { v: "relief", l: tr("Relief") }, { v: "satellite", l: tr("Satellite") }];

export const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
export const ESRI_CREDIT = tr("Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community");
export const TERRAIN_CREDIT = tr("Terrain: Mapzen / AWS Terrain Tiles (SRTM, NED, GMTED, ETOPO1) © OpenStreetMap contributors");

const PLACES = "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}";

/** The words MapLibre puts on its own buttons and scale. */
export const MAP_WORDS = {
  "AttributionControl.ToggleAttribution": tr("Map credits"), "NavigationControl.ZoomIn": tr("Zoom in"), "NavigationControl.ZoomOut": tr("Zoom out"), "Map.Title": tr("Map"),
  "ScaleControl.Meters": tr("m"), "ScaleControl.Kilometers": tr("km"),
};

/** Names of towns, areas and borders over satellite pictures. Loaded the first time it is switched on. */
export function showPlaces(m: MlMap, on: boolean, below?: string) {
  if (on && !m.getSource("places")) {
    m.addSource("places", { type: "raster", tiles: [PLACES], tileSize: 256, maxzoom: 19, attribution: tr("Place names: Esri and contributors") });
    m.addLayer({ id: "places", type: "raster", source: "places" }, below);
  }
  if (m.getLayer("places")) m.setLayoutProperty("places", "visibility", on ? "visible" : "none");
}

/** Streets, relief from the same elevation data the horizon uses, and satellite pictures. One is visible at a time. */
export function baseStyle(): StyleSpecification {
  return {
    ...STYLE,
    sources: {
      ...STYLE.sources,
      dem: { type: "raster-dem", tiles: [`${window.location.origin}/api/terrain/tiles/{z}/{x}/{y}.png`], tileSize: 256, maxzoom: 14, encoding: "terrarium", attribution: TERRAIN_CREDIT },
      sat: { type: "raster", tiles: [ESRI], tileSize: 256, maxzoom: 19, attribution: ESRI_CREDIT },
    },
    layers: [
      ...STYLE.layers,
      { id: "sat", type: "raster", source: "sat", layout: { visibility: "none" } },
      { id: "relief-bg", type: "background", layout: { visibility: "none" }, paint: { "background-color": "#7d7f78" } },
      { id: "relief", type: "hillshade", source: "dem", layout: { visibility: "none" }, paint: { "hillshade-exaggeration": 0.65, "hillshade-shadow-color": "#1b1d1c", "hillshade-highlight-color": "#f1efe6", "hillshade-accent-color": "#3c3f3a" } },
    ],
  };
}

export function showBase(m: MlMap, base: Base) {
  const on: Record<Base, string[]> = { streets: ["osm"], relief: ["relief-bg", "relief"], satellite: ["sat"] };
  for (const [b, layers] of Object.entries(on)) for (const l of layers) m.setLayoutProperty(l, "visibility", b === base ? "visible" : "none");
}

const OVERLAY = ["ofm-roads-case", "ofm-roads", "ofm-borders"];

/** Roads and borders drawn over any background. Loaded the first time it is switched on. */
export function showRoads(m: MlMap, on: boolean, below?: string) {
  if (on && !m.getSource("ofm")) {
    m.addSource("ofm", { type: "vector", url: "https://tiles.openfreemap.org/planet" });
    const road = ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service"], true, false] as never;
    const width = (extra: number) => ["interpolate", ["linear"], ["zoom"], 6, 0.6 + extra, 12, ["+", extra, ["match", ["get", "class"], ["motorway", "trunk"], 3, ["primary", "secondary"], 2, 1]], 17, ["+", extra, ["match", ["get", "class"], ["motorway", "trunk"], 8, ["primary", "secondary"], 6, 3]]] as never;
    m.addLayer({ id: OVERLAY[0], type: "line", source: "ofm", "source-layer": "transportation", filter: road, paint: { "line-color": "#141414", "line-opacity": 0.6, "line-width": width(1.5) } }, below);
    m.addLayer({ id: OVERLAY[1], type: "line", source: "ofm", "source-layer": "transportation", filter: road, paint: { "line-color": ["match", ["get", "class"], ["motorway", "trunk"], "#ffd9a8", "#ffffff"], "line-width": width(0) } }, below);
    m.addLayer({ id: OVERLAY[2], type: "line", source: "ofm", "source-layer": "boundary", filter: ["<=", ["get", "admin_level"], 6], paint: { "line-color": "#f28ad0", "line-width": ["match", ["get", "admin_level"], [2], 2.4, 1.2], "line-dasharray": [4, 2] } }, below);
  }
  for (const l of OVERLAY) if (m.getLayer(l)) m.setLayoutProperty(l, "visibility", on ? "visible" : "none");
}
