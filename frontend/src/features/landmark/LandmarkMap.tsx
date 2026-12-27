import { useEffect, useRef, useState } from "react";
import { Map as MlMap, ScaleControl, type GeoJSONSource, type MapMouseEvent } from "maplibre-gl";
import type { Feature } from "geojson";
import { X } from "lucide-react";
import { MAP_WORDS, baseStyle, showBase, showPlaces, showRoads, type Base } from "@/components/baseMap";
import type { GpsPoint } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { formatArea, formatLength, measureLine, shortestWay, unitMetres, type LonLat } from "@/lib/geo";
import { MapMarker } from "./MapMarker";
import { ICONS, photoUrl, pinTitle, type Found, type Layers, type Pin, type Project, type Sel, type Shape, type Tool } from "./types";
import { tr, tx } from "@/lib/i18n";

export interface MapHooks {
  /** a click on the map itself, or on a pin while a line is drawn (then the exact place of the pin) */
  onPoint: (p: LonLat, pin?: Pin) => void;
  onFinish: () => void;
  onSelect: (s: Sel | null) => void;
  onMovePin: (id: number, p: LonLat) => Promise<boolean>;
  onClosePhoto: (id: number) => void;
  onFile: (id: number) => void;
  onViewpoint: (v: MapViewpoint) => void;
}

export interface MapViewpoint {
  id: number;
  label: string;
  name: string;
  lat: number;
  lon: number;
}

interface Props extends MapHooks {
  project: Project | undefined;
  base: Base;
  layers: Layers;
  tool: Tool;
  draft: LonLat[];
  linkFrom: number | null;
  selected: Sel | null;
  found: Found | null;
  photos: Set<number>;
  files: GpsPoint[];
  viewpoints: MapViewpoint[];
  onMap: (m: MlMap | null) => void;
}

const collection = (features: Feature[]) => ({ type: "FeatureCollection" as const, features });
const line = (coordinates: LonLat[], properties: Record<string, unknown>): Feature => ({ type: "Feature", geometry: { type: "LineString", coordinates }, properties });
const area = (ring: LonLat[], properties: Record<string, unknown>): Feature => ({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties });

/** All corners joined along the shortest way over the globe, in one piece over the date line. */
export function outline(points: LonLat[], close: boolean): LonLat[] {
  const out: LonLat[] = points.length ? [points[0]] : [];
  const n = close ? points.length : points.length - 1;
  for (let i = 0; i < n; i++) out.push(...shortestWay(out[out.length - 1], points[(i + 1) % points.length]).slice(1));
  return out;
}

/** Middle of a line between two corners, on the drawn line. */
function middle(a: LonLat, b: LonLat): LonLat {
  const w = shortestWay(a, b);
  const i = Math.floor((w.length - 1) / 2);
  return w.length % 2 ? w[i] : [(w[i][0] + w[i + 1][0]) / 2, (w[i][1] + w[i + 1][1]) / 2];
}

export function centroid(points: LonLat[]): LonLat {
  const p = outline(points, false);
  const [x0, y0] = p[0];
  let [a, x, y] = [0, 0, 0];
  for (let i = 0; i < p.length; i++) {
    const [ax, ay] = [p[i][0] - x0, p[i][1] - y0];
    const [bx, by] = [p[(i + 1) % p.length][0] - x0, p[(i + 1) % p.length][1] - y0];
    const c = ax * by - bx * ay;
    [a, x, y] = [a + c, x + (ax + bx) * c, y + (ay + by) * c];
  }
  if (Math.abs(a) < 1e-14) return [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
  return [x0 + x / (3 * a), y0 + y / (3 * a)];
}

export interface Label {
  key: string;
  at: LonLat;
  text: string;
  total: boolean;
}

/** The numbers written on the map. Short stretches lose theirs until the map is closer. */
export function lengthLabels(shapes: Shape[], zoom: number): Label[] {
  const out: Label[] = [];
  for (const s of shapes) {
    const n = s.points.length;
    const { segments, total_m, area_m2 } = s.measure;
    const single = segments.length === 1;
    const scale = (lat: number) => unitMetres(lat) / (512 * 2 ** zoom);
    // seen from far away a shape is a dot, and its numbers would only cover the pins
    if (total_m / scale(s.points[0][1]) < 34) continue;
    segments.forEach((g, i) => {
      const [a, b] = [s.points[i], s.points[(i + 1) % n]];
      const px = g.m / scale((a[1] + b[1]) / 2);
      if (px > (single ? 34 : 78)) out.push({ key: `${s.id}-${i}`, at: middle(a, b), text: formatLength(g.m), total: single });
    });
    if (s.kind === "area" && area_m2 !== undefined) out.push({ key: `${s.id}-area`, at: centroid(s.points), text: formatArea(area_m2), total: true });
    else if (!single) out.push({ key: `${s.id}-total`, at: s.points[n - 1], text: tr("Total {0}", formatLength(total_m)), total: true });
  }
  return out;
}

const DRAWING: Tool[] = ["distance", "area"];

export function LandmarkMap(p: Props) {
  const el = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MlMap | null>(null);
  const [zoom, setZoom] = useState(2);
  const [failed, setFailed] = useState(false);
  const now = useRef(p);
  now.current = p;

  useEffect(() => {
    if (!el.current) return;
    const m = new MlMap({ locale: MAP_WORDS, container: el.current, style: baseStyle(), center: [25, 24], zoom: 1.8, maxZoom: 21, maxPitch: 0, pitchWithRotate: false, doubleClickZoom: false,
      attributionControl: { compact: false }, canvasContextAttributes: { preserveDrawingBuffer: true }, fadeDuration: 0,
    });
    m.addControl(new ScaleControl({ unit: "metric", maxWidth: 120 }), "bottom-right");
    m.getCanvas().setAttribute("aria-label", tr("Map. Move with the arrow keys, zoom with + and -."));
    m.on("error", () => setFailed(true));
    m.on("zoom", () => setZoom(Math.round(m.getZoom() * 5) / 5));
    const under = (e: MapMouseEvent) => m.queryRenderedFeatures([[e.point.x - 5, e.point.y - 5], [e.point.x + 5, e.point.y + 5]], { layers: ["files", "shape-hit", "shape-fill"].filter((l) => m.getLayer(l)) });
    m.on("click", (e) => {
      const { tool, onPoint, onSelect, onFile } = now.current;
      if (tool !== "pan" && tool !== "link") return onPoint([e.lngLat.wrap().lng, e.lngLat.lat]);
      if (tool === "link") return;
      const f = under(e)[0];
      if (f?.layer.id === "files") onFile(f.properties.id as number);
      else onSelect(f ? { type: "shape", id: f.properties.id as number } : null);
    });
    m.on("dblclick", (e) => {
      if (DRAWING.includes(now.current.tool)) now.current.onFinish();
      else if (now.current.tool === "pan") m.easeTo({ center: e.lngLat, zoom: m.getZoom() + (e.originalEvent.shiftKey ? -1 : 1) });
    });
    m.on("mousemove", (e) => {
      if (now.current.tool === "pan") m.getCanvas().style.cursor = under(e).length ? "pointer" : "";
    });
    m.on("load", () => {
      m.addSource("shapes", { type: "geojson", data: collection([]) });
      m.addSource("draft", { type: "geojson", data: collection([]) });
      m.addSource("files", { type: "geojson", data: collection([]) });
      const colour = ["get", "colour"] as never;
      const on = (yes: number, no: number) => ["case", ["get", "on"], yes, no] as never;
      const solid = ["all", ["==", ["geometry-type"], "LineString"], ["!=", ["get", "kind"], "link"]] as never;
      const link = ["==", ["get", "kind"], "link"] as never;
      m.addLayer({ id: "shape-fill", type: "fill", source: "shapes", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": colour, "fill-opacity": on(0.32, 0.18) } });
      m.addLayer({ id: "shape-case", type: "line", source: "shapes", filter: ["==", ["geometry-type"], "LineString"], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#141414", "line-opacity": 0.75, "line-width": on(8, 5) } });
      m.addLayer({ id: "shape-line", type: "line", source: "shapes", filter: solid, layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": colour, "line-width": on(4, 2.5) } });
      m.addLayer({ id: "shape-link", type: "line", source: "shapes", filter: link, paint: { "line-color": colour, "line-width": on(4, 2.5), "line-dasharray": [2.5, 1.5] } });
      m.addLayer({ id: "shape-hit", type: "line", source: "shapes", filter: ["==", ["geometry-type"], "LineString"], paint: { "line-color": "#000", "line-opacity": 0, "line-width": 14 } });
      m.addLayer({ id: "draft-fill", type: "fill", source: "draft", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#ff4d4d", "fill-opacity": 0.18 } });
      m.addLayer({ id: "draft-case", type: "line", source: "draft", filter: ["==", ["geometry-type"], "LineString"], paint: { "line-color": "#141414", "line-opacity": 0.75, "line-width": 5 } });
      m.addLayer({ id: "draft-line", type: "line", source: "draft", filter: ["==", ["geometry-type"], "LineString"], paint: { "line-color": "#ff4d4d", "line-width": 2.5 } });
      m.addLayer({ id: "draft-dots", type: "circle", source: "draft", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-color": "#ff4d4d", "circle-radius": 5, "circle-stroke-color": "#141414", "circle-stroke-width": 2 } });
      m.addLayer({ id: "files", type: "circle", source: "files", paint: { "circle-color": "#a9bfdc", "circle-radius": 6, "circle-stroke-color": "#141414", "circle-stroke-width": 2 } });
      setMap(m);
      now.current.onMap(m);
    });
    return () => {
      now.current.onMap(null);
      setMap(null);
      m.remove();
    };
  }, []);

  const { base, layers, project, selected, draft, tool, files } = p;
  useEffect(() => {
    if (!map) return;
    setFailed(false);
    showBase(map, base);
    showPlaces(map, layers.places, "shape-fill");
    showRoads(map, layers.roads, map.getLayer("places") ? "places" : "shape-fill");
  }, [map, base, layers.places, layers.roads]);

  useEffect(() => {
    if (map) map.getCanvas().style.cursor = tool === "pan" ? "" : tool === "link" ? "default" : "crosshair";
  }, [map, tool]);

  useEffect(() => {
    if (!map) return;
    const features = (project?.shapes ?? []).flatMap((s) => {
      const about = { id: s.id, kind: s.kind, colour: s.colour, on: selected?.type === "shape" && selected.id === s.id };
      const l = outline(s.points, s.kind === "area");
      return s.kind === "area" ? [area(l, about), line(l, about)] : [line(l, about)];
    });
    map.getSource<GeoJSONSource>("shapes")?.setData(collection(features));
  }, [map, project?.shapes, selected]);

  useEffect(() => {
    map?.getSource<GeoJSONSource>("files")?.setData(collection(files.map((f) => ({ type: "Feature", geometry: { type: "Point", coordinates: [f.lon, f.lat] }, properties: { id: f.evidence_id } }))));
  }, [map, files]);

  const pins = project?.pins ?? [];
  const clickPin = (pin: Pin) => (tool === "pan" ? p.onSelect({ type: "pin", id: pin.id }) : p.onPoint([pin.lon, pin.lat], pin));
  const moving = tool === "pan" && selected?.type === "pin" ? selected.id : null;

  return (
    <>
      <div dir="ltr" ref={el} className="map-with-tools h-full w-full" data-testid="landmark-map" data-ready={map ? "1" : "0"} data-zoom={zoom} />
      {map && (
        <>
          {layers.lengths && lengthLabels(project?.shapes ?? [], zoom).map((l) => (
            <MapMarker key={l.key} map={map} at={l.at} inert z={1}><span className="map-length" data-total={l.total}>{l.text}</span></MapMarker>
          ))}
          {layers.viewpoints && p.viewpoints.map((v) => (
            <MapMarker key={`v${v.id}`} map={map} at={[v.lon, v.lat]} z={2}>
              <button type="button" className="terrain-pin" style={{ "--pin": "#a9bfdc" } as React.CSSProperties} title={tr("Viewpoint {0}{1}", v.label, v.name ? `, ${v.name}` : "")} aria-label={tr("Viewpoint {0} {1}", v.label, v.name)} onClick={() => p.onViewpoint(v)}>{v.label}</button>
            </MapMarker>
          ))}
          {pins.map((pin) => {
            const on = (selected?.type === "pin" && selected.id === pin.id) || p.linkFrom === pin.id;
            return (
              <MapMarker key={pin.id} map={map} at={[pin.lon, pin.lat]} anchor="bottom" z={on ? 6 : 3} draggable={moving === pin.id} onMoved={(at) => p.onMovePin(pin.id, at)}>
                <PinBody pin={pin} on={on} name={layers.names} onClick={() => clickPin(pin)} />
              </MapMarker>
            );
          })}
          {layers.photos && pins.filter((x) => x.evidence_id !== null && p.photos.has(x.id)).map((pin) => (
            <MapMarker key={`p${pin.id}-${pin.evidence_id}`} map={map} at={[pin.lon, pin.lat]} anchor="bottom" offset={[0, -52]} z={selected?.type === "pin" && selected.id === pin.id ? 7 : 4}>
              <Polaroid pin={pin} onOpen={() => p.onSelect({ type: "pin", id: pin.id })} onClose={() => p.onClosePhoto(pin.id)} />
            </MapMarker>
          ))}
          {p.found && (
            <MapMarker map={map} at={[p.found.lon, p.found.lat]} inert z={8}><span className="map-found" data-testid="found-mark" /></MapMarker>
          )}
          {draft.length > 0 && <Draft map={map} points={draft} closed={tool === "area"} />}
        </>
      )}
      {failed && <div className="pointer-events-none absolute top-16 left-1/2 -translate-x-1/2 rounded-md bg-bg px-2.5 py-1 text-xs text-warn" role="status">{tr("Some map pictures could not be loaded. Pins and measurements are still exact.")}</div>}
    </>
  );
}

function PinBody({ pin, on, name, onClick }: { pin: Pin; on: boolean; name: boolean; onClick: () => void }) {
  const Icon = (ICONS[pin.icon] ?? ICONS.pin).icon;
  return (
    <button type="button" className="map-pin" data-on={on} style={{ "--pin": pin.colour } as React.CSSProperties} onClick={onClick} title={pinTitle(pin)} aria-label={tr("Pin {0}", pinTitle(pin))}>
      {name && pin.label && <span className="map-pin-name">{pin.label}</span>}
      <svg viewBox="0 0 34 44" width="34" height="44" aria-hidden><path d="M17 42.5C15 35 3 29 3 17a14 14 0 0 1 28 0c0 12-12 18-14 25.5Z" fill="var(--pin)" stroke="#141414" strokeWidth="2" /></svg>
      <Icon className="map-pin-icon" strokeWidth={2.3} aria-hidden />
    </button>
  );
}

function Polaroid({ pin, onOpen, onClose }: { pin: Pin; onOpen: () => void; onClose: () => void }) {
  return (
    <figure className="map-photo" data-testid="polaroid">
      <button type="button" onClick={onOpen} aria-label={tr("Photo of {0}", pinTitle(pin))}><img src={caseUrl(photoUrl(pin, 480))} alt="" draggable={false} /></button>
      <figcaption>{pinTitle(pin)}</figcaption>
      <button type="button" className="map-photo-close" onClick={onClose} aria-label={tr("Close the photo of {0}", pinTitle(pin))}><X className="h-3.5 w-3.5" strokeWidth={2.5} /></button>
    </figure>
  );
}

/** The line that is being drawn: a rubber band to the mouse, with its length from there. */
function Draft({ map, points, closed }: { map: MlMap; points: LonLat[]; closed: boolean }) {
  const [mouse, setMouse] = useState<LonLat | null>(null);
  useEffect(() => {
    const move = (e: MapMouseEvent) => setMouse([e.lngLat.wrap().lng, e.lngLat.lat]);
    const out = () => setMouse(null);
    map.on("mousemove", move);
    map.on("mouseout", out);
    return () => {
      map.off("mousemove", move);
      map.off("mouseout", out);
    };
  }, [map]);
  const all = mouse ? [...points, mouse] : points;
  useEffect(() => {
    const l = outline(all, closed && all.length > 2);
    const dots: Feature[] = points.map((c) => ({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: {} }));
    map.getSource<GeoJSONSource>("draft")?.setData(collection([...(closed && all.length > 2 ? [area(l, {})] : []), ...(l.length > 1 ? [line(l, {})] : []), ...dots]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, points, mouse, closed]);
  useEffect(() => () => void map.getSource<GeoJSONSource>("draft")?.setData(collection([])), [map]);

  const lengths = all.slice(1).map((b, i) => measureLine(all[i], b));
  const total = lengths.reduce((s, x) => s + x.m, 0);
  const last = lengths[lengths.length - 1];
  return (
    <>
      {lengths.slice(0, mouse ? -1 : undefined).map((g, i) => g.m > 0 && <MapMarker key={i} map={map} at={middle(all[i], all[i + 1])} inert z={1}><span className="map-length">{formatLength(g.m)}</span></MapMarker>)}
      {mouse && last && last.m > 0 && (
        <MapMarker map={map} at={mouse} anchor="left" offset={[18, 18]} inert z={9}>
          <span className="map-length" data-total="true" data-testid="live-length">{formatLength(last.m)}, {last.bearing.toFixed(1)}°{lengths.length > 1 && !closed && <><br />{tx("Total {0}", formatLength(total))}</>}</span>
        </MapMarker>
      )}
    </>
  );
}
