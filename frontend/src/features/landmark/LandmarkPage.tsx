import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LngLatBounds, type Map as MlMap } from "maplibre-gl";
import { Compass, Copy, Download, FolderOpen, Hand, House, Images, Layers as LayersIcon, Link2, Loader2, LocateFixed, MapPinPlus, Minus, Network, PanelRightClose, PanelRightOpen, PictureInPicture2, Plus, Ruler, Search, Shapes, X, type LucideIcon } from "lucide-react";
import { BASES, type Base } from "@/components/baseMap";
import { ErrorState } from "@/components/ui";
import { api, get, patch, post, type GpsPoint } from "@/lib/api";
import { caseTag, caseUrl } from "@/lib/caseSwitch";
import { errorMessage, plural, shortHash } from "@/lib/format";
import { formatArea, formatDecimal, formatLength, measureLine, type LonLat } from "@/lib/geo";
import { keysAreTaken } from "@/lib/keys";
import { OWN_WINDOW } from "@/lib/ownWindow";
import { useCurrentCase } from "@/lib/queries";
import { toast, useUi } from "@/lib/stores";
import { sendPins } from "./board";
import { BoardDialog, PhotoDialog, type PhotoChoice } from "./dialogs";
import { LandmarkMap, outline, type MapViewpoint } from "./LandmarkMap";
import { paintMap } from "./paint";
import { BackHeader, copyText, DeleteButton, Lists, PinDetail, ShapeDetail } from "./Panel";
import { pinTitle, shapeTitle, type Exported, type Found, type Layers, type MapInfo, type Measure, type Pin, type Project, type Sel, type Shape, type ShapeKind, type Tool } from "./types";
import { howText } from "./how";
import { tr, tx } from "@/lib/i18n";

const TOOLS: { v: Tool; key: string; label: string; icon: LucideIcon }[] = [
  { v: "pan", key: "v", label: tr("Move"), icon: Hand },
  { v: "pin", key: "p", label: tr("Add a pin"), icon: MapPinPlus },
  { v: "distance", key: "m", label: tr("Measure a distance"), icon: Ruler },
  { v: "area", key: "a", label: tr("Measure an area"), icon: Shapes },
  { v: "link", key: "l", label: tr("Link two pins"), icon: Link2 },
];

const LAYERS: [keyof Layers, string][] = [
  ["places", tr("Place names (Esri)")],
  ["roads", tr("Roads and borders")],
  ["names", tr("Pin names")],
  ["photos", tr("Photos on pins")],
  ["lengths", tr("Lengths and areas")],
  ["files", tr("Files with a location")],
  ["viewpoints", tr("Terrain viewpoints")],
];
const LAYER_START: Layers = { places: true, roads: false, names: true, photos: true, lengths: true, files: false, viewpoints: false };

function stored<T>(key: string, start: T): T {
  try {
    const v = localStorage.getItem(key);
    return v === null ? start : (JSON.parse(v) as T);
  } catch {
    return start;
  }
}
const keep = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable: only this visit remembers it */
  }
};

type Menu = "maps" | "layers" | "export" | null;

export function LandmarkPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { data: kase } = useCurrentCase();
  const tag = caseTag(kase);
  const setOpenEvidence = useUi((s) => s.setOpenEvidence);

  const maps = useQuery({ queryKey: ["landmark-maps"], queryFn: () => get<MapInfo[]>("/api/landmark/maps"), refetchOnWindowFocus: true });
  const [wanted, setWanted] = useState<number | null>(() => Number(params.get("map")) || stored<number | null>(`trace.landmark.map.${tag}`, null));
  const mapId = maps.data?.find((m) => m.id === wanted)?.id ?? maps.data?.[0]?.id ?? null;
  const project = useQuery({ queryKey: ["landmark", mapId], queryFn: () => get<Project>(`/api/landmark/maps/${mapId}`), enabled: mapId !== null, refetchOnWindowFocus: true });
  const data = mapId === null ? undefined : project.data;

  const [base, setBaseRaw] = useState<Base>(() => stored<Base>("trace.landmark.base", "satellite"));
  const [layers, setLayersRaw] = useState<Layers>(() => ({ ...LAYER_START, ...stored<Partial<Layers>>("trace.landmark.layers", {}) }));
  const [closed, setClosedRaw] = useState<number[]>(() => stored<number[]>(`trace.landmark.closed.${tag}`, []));
  const [tool, setToolRaw] = useState<Tool>("pan");
  const [draft, setDraft] = useState<LonLat[]>([]);
  const [draftArea, setDraftArea] = useState<Measure | null>(null);
  const [linkFrom, setLinkFrom] = useState<number | null>(null);
  const [sel, setSelRaw] = useState<Sel | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  /** every position in the address that was pasted: the place itself, the view, the camera */
  const [choices, setChoices] = useState<Found[]>([]);
  const [placing, setPlacing] = useState<{ id: number; frame: number | null; name: string } | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [panel, setPanel] = useState(true);
  const [busy, setBusy] = useState("");
  const [photoFor, setPhotoFor] = useState<Pin | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  const [bearing, setBearing] = useState(0);
  const map = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);

  const files = useQuery({ queryKey: ["gps"], queryFn: () => get<GpsPoint[]>("/api/analysis/gps"), enabled: layers.files });
  const views = useQuery({ queryKey: ["terrain-viewpoints"], queryFn: () => get<MapViewpoint[]>("/api/terrain/viewpoints"), enabled: layers.viewpoints });

  const pins = useMemo(() => data?.pins ?? [], [data]);
  const shapes = data?.shapes ?? [];
  const pin = sel?.type === "pin" ? pins.find((p) => p.id === sel.id) : undefined;
  const shape = sel?.type === "shape" ? shapes.find((s) => s.id === sel.id) : undefined;
  const photos = useMemo(() => new Set(pins.filter((p) => p.evidence_id !== null && !closed.includes(p.id)).map((p) => p.id)), [pins, closed]);

  const setBase = (b: Base) => (setBaseRaw(b), keep("trace.landmark.base", b));
  const setLayers = (l: Layers) => (setLayersRaw(l), keep("trace.landmark.layers", l));
  const setClosed = (f: (c: number[]) => number[]) => setClosedRaw((c) => {
    const n = f(c);
    keep(`trace.landmark.closed.${tag}`, n);
    return n;
  });
  const setMapId = (id: number) => {
    setWanted(id);
    keep(`trace.landmark.map.${tag}`, id);
    setTool("pan");
    setSelRaw(null);
  };
  const setTool = useCallback((t: Tool) => {
    setToolRaw(t);
    setDraft([]);
    setDraftArea(null);
    setLinkFrom(null);
    if (t !== "pin") setPlacing(null);
  }, []);
  const select = (s: Sel | null) => {
    setSelRaw(s);
    if (s) setPanel(true);
    if (s?.type === "pin") setClosed((c) => c.filter((x) => x !== s.id));
  };

  // ---------------------------------------------------------------- saving

  const refresh = useCallback(() => Promise.all([qc.invalidateQueries({ queryKey: ["landmark"] }), qc.invalidateQueries({ queryKey: ["landmark-maps"] })]), [qc]);
  /** Runs one change; the message says what failed. */
  const guard = async <T,>(failed: string, fn: () => Promise<T>, name = "save"): Promise<T | undefined> => {
    setBusy(name);
    try {
      return await fn();
    } catch (e) {
      toast.error(failed, errorMessage(e));
      return undefined;
    } finally {
      setBusy("");
    }
  };
  /** The first pin or line in a case makes its first map. */
  const ensureMap = async (): Promise<number> => {
    if (mapId !== null) return mapId;
    const m = await post<{ id: number }>("/api/landmark/maps", { name: tr("Map 1") });
    setWanted(m.id);
    keep(`trace.landmark.map.${tag}`, m.id);
    return m.id;
  };

  const addPin = (v: { lat: number; lon: number; label?: string; how: string; evidence_id?: number; frame?: number | null }) =>
    guard(tr("The pin could not be added"), async () => {
      const id = await ensureMap();
      const p = await post<Pin>(`/api/landmark/maps/${id}/pins`, v);
      await refresh();
      select({ type: "pin", id: p.id });
      return p;
    });
  const addShape = (body: { kind: ShapeKind; points?: LonLat[]; pin_a?: number; pin_b?: number }) =>
    guard(tr("The measurement could not be saved"), async () => {
      const id = await ensureMap();
      const s = await post<Shape>(`/api/landmark/maps/${id}/shapes`, body);
      await refresh();
      select({ type: "shape", id: s.id });
      return s;
    });
  const change = (path: string, failed: string, body?: Record<string, unknown>) =>
    guard(failed, async () => {
      await (body ? patch(path, body) : api(path, { method: "DELETE" }));
      if (!body) setSelRaw(null);
      await refresh();
      return true;
    });

  // ---------------------------------------------------------------- moving the view

  const goTo = useCallback((lat: number, lon: number, size?: number | null) => {
    const m = map.current;
    if (!m) return;
    const zoom = size ? Math.min(18, Math.max(2, Math.log2((40_075_016 * Math.cos((lat * Math.PI) / 180)) / size) - 1)) : Math.max(m.getZoom(), 16);
    m.jumpTo({ center: [lon, lat], zoom });
  }, []);
  const fit = useCallback((points: LonLat[]) => {
    const m = map.current;
    if (!m || !points.length) return;
    const b = points.reduce((x, p) => x.extend(p), new LngLatBounds(points[0], points[0]));
    // one place has no size to fit, and a small window has no room for the wide margins
    if (b.getEast() - b.getWest() < 1e-6 && b.getNorth() - b.getSouth() < 1e-6) return void m.jumpTo({ center: b.getCenter(), zoom: 17 });
    const { clientWidth: w, clientHeight: h } = m.getContainer();
    m.fitBounds(b, { padding: { top: Math.min(230, h * 0.3), bottom: Math.min(70, h * 0.12), left: Math.min(110, w * 0.15), right: Math.min(120, w * 0.15) }, maxZoom: 17, animate: false });
  }, []);
  const everything = useMemo<LonLat[]>(() => {
    const all: LonLat[] = [...pins.map((p): LonLat => [p.lon, p.lat]), ...(data?.shapes ?? []).flatMap((s) => outline(s.points, s.kind === "area"))];
    if (layers.files) all.push(...(files.data ?? []).map((f): LonLat => [f.lon, f.lat]));
    if (layers.viewpoints) all.push(...(views.data ?? []).map((v): LonLat => [v.lon, v.lat]));
    return all;
  }, [pins, data, layers.files, layers.viewpoints, files.data, views.data]);
  const home = () => (everything.length ? fit(everything) : map.current?.jumpTo({ center: [25, 24], zoom: 1.8, bearing: 0 }));

  // the first look at a map shows all of it
  const fitted = useRef<number | null>(null);
  const asked = params.has("lat") || params.has("pin") || params.has("evidence");
  useEffect(() => {
    if (!ready || !data || fitted.current === data.id) return;
    fitted.current = data.id;
    if (!asked && !found) fit(everything);
  }, [ready, data, everything, fit, asked, found]);

  // ---------------------------------------------------------------- addresses from other screens

  const settledMaps = maps.isSuccess && (mapId === null || project.isSuccess);
  useEffect(() => {
    if (!ready || !settledMaps || !asked) return;
    const other = Number(params.get("map"));
    if (other !== mapId && maps.data?.some((m) => m.id === other)) return setWanted(other); // comes back here when that map is read
    const lat = params.has("lat") ? Number(params.get("lat")) : NaN;
    const lon = params.has("lon") ? Number(params.get("lon")) : NaN;
    const evidence = Number(params.get("evidence")) || null;
    const frame = params.has("frame") ? Number(params.get("frame")) : null;
    const target = pins.find((p) => p.id === Number(params.get("pin")));
    const name = params.get("label") ?? "";
    if (target) {
      select({ type: "pin", id: target.id });
      goTo(target.lat, target.lon);
    } else if (Number.isFinite(lat) && Number.isFinite(lon)) {
      setFound({ lat, lon, kind: "point", name, how: params.get("how") ?? "", evidence: evidence ? { id: evidence, frame } : undefined });
      goTo(lat, lon, Number(params.get("size")) || null);
    } else if (evidence) {
      setTool("pin");
      setPlacing({ id: evidence, frame, name });
      if (everything.length) fit(everything);
    }
    setParams(OWN_WINDOW ? { window: "1" } : {}, { replace: true });
    // runs once per address: the address is cleared right away
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, settledMaps, params, mapId]);

  // ---------------------------------------------------------------- drawing

  const near = (a: LonLat, b: LonLat, px: number) => {
    const m = map.current!;
    const [p, q] = [m.project(a), m.project(b)];
    return Math.hypot(p.x - q.x, p.y - q.y) < px;
  };
  const saving = useRef(false);
  const finish = async (points = draft) => {
    const need = tool === "area" ? 3 : 2;
    if ((tool !== "distance" && tool !== "area") || points.length < need || saving.current) return;
    saving.current = true;
    const ok = await addShape({ kind: tool, points });
    saving.current = false;
    if (ok) setTool("pan");
  };
  const onPoint = async (p: LonLat, on?: Pin) => {
    if (tool === "pin") {
      if (on) return select({ type: "pin", id: on.id });
      if (saving.current) return;
      saving.current = true;
      const done = await addPin({ lon: p[0], lat: p[1], label: placing ? placing.name : "", how: "Placed by hand on the map", ...(placing ? { evidence_id: placing.id, frame: placing.frame } : {}) });
      saving.current = false;
      if (done) setTool("pan");
      return;
    }
    if (tool === "link") {
      if (!on) return;
      if (linkFrom === null || linkFrom === on.id) return setLinkFrom(linkFrom === on.id ? null : on.id);
      if (await addShape({ kind: "link", pin_a: linkFrom, pin_b: on.id })) setTool("pan");
      return;
    }
    if (saving.current) return;
    if (tool === "area" && draft.length > 2 && near(draft[0], p, 11)) return finish();
    // the second click of a double click is not a new corner
    if (draft.length && near(draft[draft.length - 1], p, 4)) return;
    setDraft([...draft, p]);
  };

  useEffect(() => {
    if (tool !== "area" || draft.length < 3) return setDraftArea(null);
    let live = true;
    post<Measure>("/api/landmark/measure", { points: draft, kind: "area" }).then((m) => live && setDraftArea(m), () => live && setDraftArea(null));
    return () => void (live = false);
  }, [tool, draft]);

  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyHandler.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || keysAreTaken(e.target)) return;
    const t = TOOLS.find((x) => x.key === e.key.toLowerCase());
    if (t) setTool(t.v);
    else if (e.key === "Escape") {
      if (menu) setMenu(null);
      else if (draft.length || tool !== "pan") setTool("pan");
      else if (found) setFound(null);
      else setSelRaw(null);
    } else if (e.key === "Backspace" && draft.length) setDraft(draft.slice(0, -1));
    else if (e.key === "Enter" && draft.length && !(e.target as Element).closest("button")) void finish();
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // ---------------------------------------------------------------- buttons

  const locate = () =>
    guard(tr("The position of this computer is not available"), () => new Promise<void>((ok, no) => {
      if (!navigator.geolocation) return no(new Error(tr("This browser cannot tell where the computer is.")));
      navigator.geolocation.getCurrentPosition(({ coords: c }) => {
        setFound({ lat: c.latitude, lon: c.longitude, kind: "point", name: tr("This computer"), how: `Position of this computer, given by the browser, accurate to about ${Math.round(c.accuracy).toLocaleString("en-US")} m` });
        goTo(c.latitude, c.longitude, c.accuracy * 6);
        ok();
      }, (e) => no(new Error(e.code === 1 ? tr("The browser does not allow Trace to ask for it. Allow location for this address to use this button.") : tr("The browser could not find the position."))), { timeout: 12_000, enableHighAccuracy: true });
    }), "locate");
  const movePlace = (p: Pin, text: string) => guard(tr("The pin was not moved"), async () => {
    const list = await post<Found[]>("/api/landmark/search", { text, near: [p.lon, p.lat] });
    await patch(`/api/landmark/pins/${p.id}`, { lat: list[0].lat, lon: list[0].lon, how: list[0].how });
    await refresh();
    goTo(list[0].lat, list[0].lon);
  });
  const pinToBoard = (p: Pin) => guard(tr("Could not add to the board"), async () => {
    if (!kase || mapId === null) return;
    const { poor } = await sendPins({ pins: [p], mapId, base, places: layers.places, zoom: snapshotZoom(), casePath: kase.path });
    toast.success(tr("Added to the board"), poor ? tr("The map picture is not complete, because the map could not be loaded in time.") : undefined);
  }, "board");
  const snapshotZoom = () => Math.min(18, Math.max(12, map.current?.getZoom() ?? 16));
  const ownWindow = () => {
    const w = window.open(`/landmark?window=1${mapId ? `&map=${mapId}` : ""}`, "trace-landmark", "popup,width=1400,height=900");
    if (!w) toast.error(tr("The window was blocked"), tr("Allow pop-ups for this address and try again."));
  };
  /** Other screens open in the main window's place, except from the map's own window. */
  const leave = (path: string) => (OWN_WINDOW ? void window.open(path, "_blank") : navigate(path));
  const putPhoto = (p: Pin, c: PhotoChoice) => {
    setPhotoFor(null);
    void change(`/api/landmark/pins/${p.id}`, tr("The photo could not be added"), { evidence_id: c.evidence_id, frame: c.frame, crop: c.crop }).then(() => select({ type: "pin", id: p.id }));
  };

  const drawing = tool === "distance" || tool === "area";
  const draftTotal = draft.slice(1).reduce((s, p, i) => s + measureLine(draft[i], p).m, 0);
  const current = maps.data?.find((m) => m.id === mapId);
  const error = maps.error ?? (mapId !== null ? project.error : null);
  if (error) return <ErrorState error={error} onRetry={() => void refresh()} />;

  return (
    <div className="flex h-full min-w-0">
      <div className="relative min-w-0 flex-1 overflow-hidden bg-well">
        <LandmarkMap
          project={data} base={base} layers={layers} tool={tool} draft={draft} linkFrom={linkFrom} selected={sel} found={found} photos={photos}
          files={layers.files ? files.data ?? [] : []} viewpoints={layers.viewpoints ? views.data ?? [] : []}
          onMap={(m) => {
            map.current = m;
            setReady(!!m);
            m?.on("rotate", () => setBearing(m.getBearing()));
          }}
          onPoint={(p, on) => void onPoint(p, on)} onFinish={() => void finish()} onSelect={select}
          onMovePin={(id, [lon, lat]) => change(`/api/landmark/pins/${id}`, tr("The pin was not moved"), { lat, lon, how: "Moved by hand on the map" }).then((ok) => !!ok)}
          onClosePhoto={(id) => setClosed((c) => [...c, id])} onFile={setOpenEvidence} onViewpoint={() => leave("/terrain")}
        />

        <div className="pointer-events-none absolute inset-x-3 top-3 z-30 flex items-start gap-2 [&>*]:pointer-events-auto">
          <div className="relative shrink-0">
            <button className="btn map-tool h-10 max-w-48" aria-expanded={menu === "maps"} onClick={() => setMenu(menu === "maps" ? null : "maps")} title={tr("Your maps")} data-testid="maps-button">
              <FolderOpen className="h-4 w-4 shrink-0" /><span className="truncate">{current?.name ?? tr("Maps")}</span><span className="text-faint">({maps.data?.length ?? 0})</span>
            </button>
            {menu === "maps" && <MapsMenu maps={maps.data ?? []} current={mapId} onPick={(id) => { setMapId(id); setMenu(null); }} onChanged={refresh} />}
          </div>
          <SearchBox map={map} onFound={(f, all) => { setFound(f); setChoices(all); setTool("pan"); goTo(f.lat, f.lon, f.size_m); }} />
        </div>

        {found && !placing && (
          <div className="absolute top-16 start-16 z-20 max-h-[70%] w-80 overflow-y-auto rounded-lg border border-line-strong bg-panel p-4" data-testid="found-card">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                {found.name && <div className="truncate text-sm font-semibold">{found.name}</div>}
                <div className="text-[15px] font-semibold tabular-nums">{formatDecimal(found.lat, found.lon)}</div>
              </div>
              <button className="btn btn-ghost btn-sm" aria-label={tr("Close")} onClick={() => setFound(null)}><X className="h-4 w-4" /></button>
            </div>
            {found.how && <p className="mt-1 text-xs text-muted">{howText(found.how)}</p>}
            {found.heading != null && <p className="mt-1 text-xs text-muted">{tx("The camera looks towards {0}°.", found.heading.toFixed(0))}</p>}
            <div className="mt-3 flex gap-2">
              <button className="btn btn-sm btn-primary" disabled={!!busy} onClick={() => void addPin({ lat: found.lat, lon: found.lon, label: found.name, how: found.how, ...(found.evidence ? { evidence_id: found.evidence.id, frame: found.evidence.frame } : {}) }).then((p) => p && setFound(null))}><MapPinPlus className="h-3.5 w-3.5" />{tr(" Add pin")}</button>
              <button className="btn btn-sm" onClick={() => void copyText(formatDecimal(found.lat, found.lon))}><Copy className="h-3.5 w-3.5" />{tr(" Copy")}</button>
            </div>
            {choices.length > 1 && choices.includes(found) && (
              <ul className="-mx-2 mt-3 border-t border-line pt-2 text-[13px]" aria-label={tr("Places found")}>
                {choices.map((f, i) => <li key={i}><button className={`w-full rounded px-2 py-1.5 text-start hover:bg-raised ${f === found ? "text-accent" : ""}`} aria-pressed={f === found} onClick={() => { setFound(f); goTo(f.lat, f.lon, f.size_m); }}><span className="font-semibold tabular-nums">{formatDecimal(f.lat, f.lon)}</span> <span className="text-muted">{howText(f.how)}</span></button></li>)}
              </ul>
            )}
          </div>
        )}

        <div className="absolute top-16 start-3 z-20 flex flex-col rounded-md border border-line-strong bg-panel p-1" role="toolbar" aria-label={tr("Map tools")} aria-orientation="vertical">
          {TOOLS.map(({ v, key, label, icon: Icon }) => (
            <button key={v} className={`grid h-10 w-10 place-items-center rounded ${tool === v ? "bg-accent text-on-accent" : "text-muted hover:bg-raised hover:text-fg"}`} aria-pressed={tool === v} aria-label={label} title={`${label} (${key.toUpperCase()})`} onClick={() => setTool(v)}><Icon className="h-[18px] w-[18px]" /></button>
          ))}
        </div>

        {tool !== "pan" && (
          <div className="absolute bottom-14 left-1/2 z-20 flex max-w-[calc(100%-140px)] -translate-x-1/2 items-center gap-3 rounded-lg border border-line-strong bg-panel px-4 py-2 text-[13px]" role="status" data-testid="draw-bar">
            <span>
              {tool === "pin" && (placing ? tr("Click the place where {0} belongs. The picture will be put on the pin.", placing.name || tr("this picture")) : tr("Click the place for the pin."))}
              {tool === "link" && (pins.length < 2 ? tr("Add two pins first, then link them.") : linkFrom === null ? tr("Click the first pin.") : tr("Now click the second pin."))}
              {drawing && !draft.length && (tool === "area" ? tr("Click the corners of the area.") : tr("Click where to start measuring. Click a pin to start exactly there."))}
              {drawing && draft.length > 0 && <strong className="tabular-nums">{draftArea?.area_m2 !== undefined ? formatArea(draftArea.area_m2) : draft.length > 1 ? formatLength(draftTotal) : tr("Click the next point.")}</strong>}
              {draftArea?.warning && <span className="ms-2 text-warn">{draftArea.warning}</span>}
            </span>
            {drawing && draft.length >= (tool === "area" ? 3 : 2) && <button className="btn btn-sm btn-primary" disabled={!!busy} onClick={() => void finish()}>{tr("Finish")}</button>}
            {drawing && draft.length > 0 && <button className="btn btn-sm" onClick={() => setDraft(draft.slice(0, -1))}>{tr("Undo point")}</button>}
            <button className="btn btn-sm btn-ghost" onClick={() => setTool("pan")}>{tr("Cancel")}</button>
          </div>
        )}

        <div className="absolute bottom-3 start-3 z-20 flex items-end gap-2">
          <div className="relative">
            <button className="btn map-tool h-10" aria-expanded={menu === "layers"} onClick={() => setMenu(menu === "layers" ? null : "layers")} data-testid="layers-button"><LayersIcon className="h-4 w-4" />{tr(" Layers")}</button>
            {menu === "layers" && (
              <div className="absolute bottom-12 start-0 w-64 rounded-lg border border-line-strong bg-panel p-3">
                <div className="mb-3 flex gap-1" role="group" aria-label={tr("Background")}>
                  {BASES.map(({ v, l }) => <button key={v} className={`btn btn-sm flex-1 ${base === v ? "border-accent text-accent" : ""}`} aria-pressed={base === v} onClick={() => setBase(v)}>{l}</button>)}
                </div>
                {LAYERS.map(([k, l]) => <label key={k} className="flex items-center gap-2.5 py-1 text-[13px]"><input type="checkbox" checked={layers[k]} onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })} /> {l}</label>)}
                {(files.error || views.error) && <p className="mt-1 text-xs text-danger">{errorMessage(files.error ?? views.error)}</p>}
                <p className="mt-2 border-t border-line pt-2 text-xs leading-relaxed text-muted">{tr("Maps are loaded from the internet, so the map service can see which area you open. Place names you search go to OpenStreetMap. Your pins, photos and notes stay on this PC.")}</p>
              </div>
            )}
          </div>
          <div className="flex rounded-md border border-line-strong bg-panel p-0.5">
            <MapButton label={tr("Zoom in")} icon={Plus} onClick={() => map.current?.zoomIn()} />
            <MapButton label={tr("Zoom out")} icon={Minus} onClick={() => map.current?.zoomOut()} />
            <MapButton label={tr("Show everything")} icon={House} onClick={home} />
            <MapButton label={tr("Where this computer is")} icon={busy === "locate" ? Loader2 : LocateFixed} spin={busy === "locate"} onClick={() => void locate()} />
            {Math.abs(bearing) > 0.5 && <MapButton label={tr("Turn north up")} icon={Compass} onClick={() => map.current?.rotateTo(0)} />}
          </div>
        </div>
        {!panel && <button className="btn map-tool absolute top-3 end-3 z-20 h-10" onClick={() => setPanel(true)} aria-label={tr("Show the list")}><PanelRightOpen className="h-4 w-4" /></button>}
      </div>

      {panel && (
        <aside className="flex w-[340px] shrink-0 flex-col border-s border-line bg-panel" aria-label={tr("Pins and measurements")}>
          <div className="flex items-center gap-1 border-b border-line p-2">
            <div className="relative">
              <button className="btn btn-sm" disabled={!data || !(pins.length + shapes.length)} aria-expanded={menu === "export"} onClick={() => setMenu(menu === "export" ? null : "export")}><Download className="h-3.5 w-3.5" />{tr(" Export")}</button>
              {menu === "export" && data && (
                <ExportMenu project={data} paint={async () => {
                  if (!map.current) throw new Error(tr("The map is not ready yet"));
                  return paintMap(map.current, data, base, layers, photos);
                }} />
              )}
            </div>
            <button className="btn btn-sm" disabled={!pins.length} onClick={() => setBoardOpen(true)} title={tr("Send all pins to the board")}><Network className="h-3.5 w-3.5" />{tr(" Pins to board")}</button>
            <span className="flex-1" />
            {!OWN_WINDOW && <button className="btn btn-sm btn-ghost" onClick={ownWindow} aria-label={tr("Open in its own window")} title={tr("Open in its own window")}><PictureInPicture2 className="h-4 w-4" /></button>}
            <button className="btn btn-sm btn-ghost" onClick={() => setPanel(false)} aria-label={tr("Hide the list")} title={tr("Hide the list")}><PanelRightClose className="h-4 w-4" /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {pin ? (
              <>
                <BackHeader title={pinTitle(pin)} onBack={() => setSelRaw(null)} />
                <PinDetail
                  key={pin.id} pin={pin} busy={busy}
                  onPatch={(v) => void change(`/api/landmark/pins/${pin.id}`, tr("The pin was not changed"), v)}
                  onPlace={(t) => void movePlace(pin, t)} onPhoto={() => setPhotoFor(pin)}
                  onDelete={() => void change(`/api/landmark/pins/${pin.id}`, tr("The pin was not deleted"))}
                  onBoard={() => void pinToBoard(pin)} onEvidence={setOpenEvidence} onCentre={() => goTo(pin.lat, pin.lon)}
                  onTerrain={() => leave(`/terrain?lat=${pin.lat}&lon=${pin.lon}&name=${encodeURIComponent(pin.label)}`)}
                />
              </>
            ) : shape ? (
              <>
                <BackHeader title={shapeTitle(shape, pins)} onBack={() => setSelRaw(null)} />
                <ShapeDetail key={shape.id} shape={shape} pins={pins} onPatch={(v) => void change(`/api/landmark/shapes/${shape.id}`, tr("The measurement was not changed"), v)} onDelete={() => void change(`/api/landmark/shapes/${shape.id}`, tr("The measurement was not deleted"))} onCentre={() => fit(outline(shape.points, shape.kind === "area"))} />
              </>
            ) : (
              <Lists project={data} onPick={(s) => {
                select(s);
                const p = s.type === "pin" ? pins.find((x) => x.id === s.id) : undefined;
                const l = s.type === "shape" ? shapes.find((x) => x.id === s.id) : undefined;
                if (p) goTo(p.lat, p.lon);
                if (l) fit(outline(l.points, l.kind === "area"));
              }} extra={<AddLocated pins={pins} onAdd={() => guard(tr("The files could not be added"), async () => {
                const id = await ensureMap();
                const r = await post<{ added: number; already: number }>(`/api/landmark/maps/${id}/pins/from-items`);
                await refresh();
                toast.success(r.added ? tr("{0} added", plural(r.added, "pin")) : tr("Nothing new to add"), r.already ? tr("{0} already on this map.", plural(r.already, "file")) : undefined);
              })} />} />
            )}
          </div>
        </aside>
      )}
      {photoFor && <PhotoDialog start={photoFor.evidence_id !== null ? { evidence_id: photoFor.evidence_id, frame: photoFor.frame, crop: photoFor.crop as PhotoChoice["crop"] } : null} onClose={() => setPhotoFor(null)} onUse={(c) => putPhoto(photoFor, c)} />}
      {boardOpen && kase && mapId !== null && <BoardDialog pins={pins} mapId={mapId} base={base} places={layers.places} zoom={snapshotZoom()} casePath={kase.path} onClose={() => setBoardOpen(false)} />}
    </div>
  );
}

function MapButton({ label, icon: Icon, onClick, spin }: { label: string; icon: LucideIcon; onClick: () => void; spin?: boolean }) {
  return <button className="grid h-9 w-9 place-items-center rounded text-muted hover:bg-raised hover:text-fg" aria-label={label} title={label} onClick={onClick}><Icon className={`h-4 w-4 ${spin ? "animate-spin" : ""}`} /></button>;
}

/** Files that carry a position and are not on this map yet, all at once. */
function AddLocated({ pins, onAdd }: { pins: Pin[]; onAdd: () => Promise<unknown> }) {
  const { data } = useQuery({ queryKey: ["gps"], queryFn: () => get<GpsPoint[]>("/api/analysis/gps") });
  const [busy, setBusy] = useState(false);
  const fresh = (data ?? []).filter((f) => !pins.some((p) => p.evidence_id === f.evidence_id)).length;
  if (!fresh) return null;
  return <button className="btn btn-sm mt-3 w-full" disabled={busy} onClick={() => { setBusy(true); void onAdd().finally(() => setBusy(false)); }}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Images className="h-3.5 w-3.5" />}{tx(" Add {0} with a location", plural(fresh, "file"))}</button>;
}

function SearchBox({ map, onFound }: { map: React.RefObject<MlMap | null>; onFound: (f: Found, all: Found[]) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const words = text.trim() && !/^https?:/i.test(text.trim());
  const run = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setFailed("");
    try {
      const c = map.current?.getCenter().wrap();
      const r = await post<Found[]>("/api/landmark/search", { text: text.trim(), near: c ? [c.lng, c.lat] : null });
      onFound(r[0], r);
    } catch (e) {
      setFailed(errorMessage(e));
    }
    setBusy(false);
  };
  return (
    <div className="relative max-w-[460px] min-w-0 flex-1">
      <form onSubmit={(e) => { e.preventDefault(); void run(); }} role="search">
        <Search className="pointer-events-none absolute top-3 start-3 h-4 w-4 text-faint" />
        <input className="input h-10 w-full border-line-strong bg-panel pe-16 ps-9" value={text} onChange={(e) => { setText(e.target.value); setFailed(""); }} onKeyDown={(e) => { if (e.key === "Escape") { setFailed(""); } }} placeholder={tr("Place name, coordinates or map link")} aria-label={tr("Find a place")} />
        <button className="btn btn-sm btn-primary absolute top-1.5 end-1.5" disabled={busy || !text.trim()}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : tr("Go")}</button>
      </form>
      {failed && (
        <div className="mt-1 rounded-md border border-line-strong bg-panel p-3 text-[13px]" role="alert">
          <p>{failed}</p>
          {words && <p className="mt-2 text-muted">{tx("You can also look on {0} or {1}, then paste the address here.", <a className="text-accent underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text.trim())}`}>{tr("Google Maps")}</a>, <a className="text-accent underline" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(text.trim())}`}>{tr("OpenStreetMap")}</a>)}</p>}
        </div>
      )}
    </div>
  );
}

function MapsMenu({ maps, current, onPick, onChanged }: { maps: MapInfo[]; current: number | null; onPick: (id: number) => void; onChanged: () => Promise<unknown> }) {
  const [name, setName] = useState("");
  const [rename, setRename] = useState<number | null>(null);
  const run = async (failed: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      await onChanged();
    } catch (e) {
      toast.error(failed, errorMessage(e));
    }
  };
  const here = maps.find((m) => m.id === current);
  return (
    <div className="absolute top-12 start-0 w-80 rounded-lg border border-line-strong bg-panel p-3" data-testid="maps-menu">
      {maps.length === 0 && <p className="mb-2 text-[13px] text-muted">{tr("A map keeps its own pins and measurements. The first one is made when you add a pin.")}</p>}
      <ul className="mb-3 max-h-64 overflow-y-auto">
        {maps.map((m) => (
          <li key={m.id}>
            <button className={`w-full rounded px-2 py-2 text-start ${m.id === current ? "bg-raised" : "hover:bg-raised"}`} aria-current={m.id === current} onClick={() => onPick(m.id)}>
              <span className="block truncate text-[13.5px] font-medium" dir="auto">{m.name}</span>
              <span className="text-xs text-muted">{plural(m.pins, "pin")}, {plural(m.shapes, "measure")}</span>
            </button>
          </li>
        ))}
      </ul>
      {here && (rename === here.id ? (
        <form className="mb-3 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); const v = String(new FormData(e.currentTarget).get("name")).trim(); if (v) void run(tr("The map was not renamed"), () => patch(`/api/landmark/maps/${here.id}`, { name: v })).then(() => setRename(null)); }}>
          <input className="input min-w-0 flex-1" name="name" autoFocus defaultValue={here.name} aria-label={tr("New name")} maxLength={120} /><button className="btn btn-sm btn-primary">{tr("Rename")}</button>
        </form>
      ) : (
        <div className="mb-3 flex gap-1.5">
          <button className="btn btn-sm" onClick={() => setRename(here.id)}>{tr("Rename")}</button>
          <DeleteButton key={here.id} what={tr("map with {0}", plural(here.pins, "pin"))} onDelete={() => void run(tr("The map was not deleted"), () => api(`/api/landmark/maps/${here.id}`, { method: "DELETE" }))} />
        </div>
      ))}
      <form className="flex gap-1.5 border-t border-line pt-3" onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) void run(tr("The map could not be made"), async () => {
          const m = await post<{ id: number }>("/api/landmark/maps", { name: name.trim() });
          await onChanged();
          onPick(m.id);
        });
      }}>
        <input className="input min-w-0 flex-1" dir="auto" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("Name of a new map")} aria-label={tr("Name of a new map")} maxLength={120} /><button className="btn btn-sm" disabled={!name.trim()}>{tr("New map")}</button>
      </form>
    </div>
  );
}

function ExportMenu({ project, paint }: { project: Project; paint: () => Promise<{ png: string; view: Record<string, unknown>; complete: boolean }> }) {
  const [busy, setBusy] = useState("");
  const [out, setOut] = useState<Exported | null>(null);
  const [note, setNote] = useState("");
  const run = async (what: string, fn: () => Promise<Exported>) => {
    setBusy(what);
    setOut(null);
    setNote("");
    try {
      setOut(await fn());
    } catch (e) {
      toast.error(tr("The export failed"), errorMessage(e));
    }
    setBusy("");
  };
  const row = (id: string, title: string, body: ReactNode, fn: () => Promise<Exported>) => (
    <button className="flex w-full items-start gap-2 rounded px-2 py-2 text-start hover:bg-raised" disabled={!!busy} onClick={() => void run(id, fn)}>
      <span className="min-w-0 flex-1"><span className="block text-[13.5px] font-medium">{title}</span><span className="block text-xs text-muted">{body}</span></span>
      {busy === id && <Loader2 className="mt-1 h-3.5 w-3.5 animate-spin" />}
    </button>
  );
  return (
    <div className="absolute top-9 start-0 z-30 w-72 rounded-lg border border-line-strong bg-panel-2 p-2" data-testid="export-menu">
      {row("png", tr("Picture (PNG)"), tr("The map as you see it, with scale, north and sources"), async () => {
        const { png, view, complete } = await paint();
        const r = await post<Exported>(`/api/landmark/maps/${project.id}/picture`, { png_base64: png, view });
        if (!complete) setNote(tr("Not every map picture was loaded in time. Wait for the map and export again if parts are missing."));
        return r;
      })}
      {row("kml", tr("Google Earth (KML)"), tr("All pins, lines and areas of this map"), () => post<Exported>(`/api/landmark/maps/${project.id}/export/kml`))}
      {row("geojson", tr("GeoJSON"), tr("For QGIS and other map programs"), () => post<Exported>(`/api/landmark/maps/${project.id}/export/geojson`))}
      {out && (
        <div className="mt-1 border-t border-line p-2 text-xs" role="status">
          <p>{tx("Saved in the exports folder as {0}", <span className="break-all">{out.name}</span>)}</p>
          <p className="mono mt-1 text-faint" title={out.sha256}>{tx("SHA-256 {0}", shortHash(out.sha256))}</p>
          {note && <p className="mt-1 text-warn">{note}</p>}
          <a className="btn btn-sm mt-2" href={caseUrl(out.url)} download={out.name}>{tr("Save a copy")}</a>
        </div>
      )}
    </div>
  );
}
