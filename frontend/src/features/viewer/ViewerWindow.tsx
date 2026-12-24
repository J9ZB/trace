import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Camera,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Columns2,
  Download,
  FileSearch,
  FolderOpen,
  Info,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  Pencil,
  Play,
  Plus,
  Save,
  ShieldCheck,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { LandmarkButton, ReverseButton } from "@/features/evidence/placeButtons";
import { SendToBoard } from "@/features/board/send";
import { get, post } from "@/lib/api";
import { toast, useUi, type ViewerTarget } from "@/lib/stores";
import { useDisplayZone } from "@/lib/queries";
import { formatTime } from "@/lib/time";
import { errorMessage, formatBytes, plural, shortHash } from "@/lib/format";
import { ErrorState, Loading } from "@/components/ui";
import { ViewerCanvas, type CanvasState, type HoverInfo, type OverlayBox, type Tool, type ViewerCanvasHandle } from "./ViewerCanvas";
import type { DetectionBox, OcrResultRecord, DerivedRecord, EditorStep, Interp, OpSchema, OpsResponse, StepReport, StepValues, VerifyResult, ViewerInfo } from "./types";
import { frameAt, frameTimeLabel, seekTime, stripFrames } from "./viewport";
import { caseUrl } from "@/lib/caseSwitch";

const TOOL_OPS = new Set(["crop", "horizon_band", "perspective"]);
/** steps that move pixels: detection / OCR boxes no longer line up after them */
const GEOMETRY_OPS = new Set(["crop", "perspective", "rotate", "flip"]);
type OverlayMode = "none" | "objects" | "ocr";
let uidSeq = 1;

export function ViewerWindow() {
  const target = useUi((s) => s.viewer);
  if (!target) return null;
  return <ViewerFrame key={`${target.id}:${target.nonce}`} target={target} />;
}

function defaults(op: OpSchema): StepValues {
  const v: StepValues = { op: op.op };
  for (const p of op.params) v[p.name] = Array.isArray(p.default) ? JSON.parse(JSON.stringify(p.default)) : p.default;
  return v;
}

function toolFor(step: StepValues): Tool | null {
  if (step.op === "crop") return { kind: "crop", x: Number(step.x), y: Number(step.y), w: Number(step.w), h: Number(step.h) };
  if (step.op === "horizon_band") return { kind: "band", top: Number(step.top), bottom: Number(step.bottom) };
  if (step.op === "perspective") return { kind: "points", points: step.points as [number, number][] };
  return null;
}

function applyTool(step: StepValues, t: Tool): StepValues {
  const r = (n: number) => Math.round(n * 10000) / 10000;
  if (t.kind === "crop") return { ...step, x: r(t.x), y: r(t.y), w: r(Math.min(t.w, 1 - t.x)), h: r(Math.min(t.h, 1 - t.y)) };
  if (t.kind === "band") return { ...step, top: r(Math.min(t.top, t.bottom)), bottom: r(Math.max(t.top, t.bottom)) };
  return { ...step, points: t.points.map(([x, y]) => [r(x), r(y)]) };
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

interface Geo {
  x: number;
  y: number;
  w: number;
  h: number;
}

function initialGeo(): Geo {
  const w = Math.min(1500, Math.round(window.innerWidth * 0.9));
  const h = Math.min(980, Math.round(window.innerHeight * 0.88));
  return { x: Math.round((window.innerWidth - w) / 2), y: Math.round((window.innerHeight - h) / 2), w, h };
}

function ViewerFrame({ target }: { target: ViewerTarget }) {
  const close = useUi((s) => s.closeViewer);
  const setOpenEvidence = useUi((s) => s.setOpenEvidence);
  const qc = useQueryClient();
  const id = target.id;
  const info = useQuery({ queryKey: ["viewer-info", id], queryFn: () => get<ViewerInfo>(`/api/viewer/${id}/info`) });
  const ops = useQuery({ queryKey: ["viewer-ops"], queryFn: () => get<OpsResponse>("/api/viewer/ops"), staleTime: Infinity });

  // ---- window geometry (drag the title bar, resize from the corner)
  const [geo, setGeo] = useState<Geo>(initialGeo);
  const [maxed, setMaxed] = useState(false);
  const dragGeo = useRef<{ kind: "move" | "resize"; sx: number; sy: number; g: Geo } | null>(null);
  const onGeoDown = (kind: "move" | "resize") => (e: React.PointerEvent) => {
    if (maxed || e.button !== 0) return;
    if (kind === "move" && (e.target as HTMLElement).closest("button,select,input,a")) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    dragGeo.current = { kind, sx: e.clientX, sy: e.clientY, g: geo };
  };
  const onGeoMove = (e: React.PointerEvent) => {
    const d = dragGeo.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (d.kind === "move") {
      setGeo({ ...d.g, x: Math.min(window.innerWidth - 120, Math.max(-d.g.w + 160, d.g.x + dx)), y: Math.min(window.innerHeight - 40, Math.max(0, d.g.y + dy)) });
    } else setGeo({ ...d.g, w: Math.max(640, d.g.w + dx), h: Math.max(420, d.g.h + dy) });
  };
  const onGeoUp = () => (dragGeo.current = null);

  // ---- recipe editor
  const [steps, setSteps] = useState<EditorStep[]>(() => (target.recipe ?? []).map((v) => ({ uid: uidSeq++, enabled: true, values: { ...v } })));
  const [editing, setEditing] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [interp, setInterp] = useState<Interp>("nearest");
  const [compare, setCompare] = useState(false);
  const [tab, setTab] = useState<"process" | "versions" | "info">("process");
  const [state, setState] = useState<CanvasState | null>(null);
  const [hover, setHover] = useState<HoverInfo | null>(null);
  const canvasRef = useRef<ViewerCanvasHandle>(null);

  const enabled = useMemo(() => steps.filter((s) => s.enabled), [steps]);
  const editIndex = editing === null ? -1 : enabled.findIndex((s) => s.uid === editing);
  const editStep = editIndex >= 0 ? enabled[editIndex] : null;
  // while a step is edited on the image, show the image as it is *before* that step
  const shownSteps = editStep ? enabled.slice(0, editIndex) : enabled;
  const recipeNow = useMemo(() => shownSteps.map((s) => s.values), [shownSteps]);
  const recipeKey = useDebounced(JSON.stringify(recipeNow), 220);
  const recipe = useMemo(() => JSON.parse(recipeKey) as StepValues[], [recipeKey]);
  const fullRecipe = useMemo(() => enabled.map((s) => s.values), [enabled]);
  const tool = editStep ? toolFor(editStep.values) : null;

  const updateStep = useCallback((uid: number, values: StepValues) => setSteps((ss) => ss.map((s) => (s.uid === uid ? { ...s, values } : s))), []);
  const onToolChange = useCallback((t: Tool) => editStep && updateStep(editStep.uid, applyTool(editStep.values, t)), [editStep, updateStep]);
  const addStep = (op: OpSchema) => {
    if (steps.length >= (ops.data?.max_steps ?? 24)) return toast.error("Too many steps", `At most ${ops.data?.max_steps} steps in one recipe.`);
    const s: EditorStep = { uid: uidSeq++, enabled: true, values: defaults(op) };
    setSteps((ss) => [...ss, s]);
    setExpanded(s.uid);
    setEditing(TOOL_OPS.has(op.op) ? s.uid : null);
  };

  // ---- video
  const isVideo = info.data?.kind === "video";
  const vid = info.data?.video;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [frame, setFrame] = useState<number>(target.frame ?? 0);
  const [shownFrame, setShownFrame] = useState<number>(target.frame ?? 0);

  // ---- detection / OCR boxes (Phase 5)
  const [overlay, setOverlay] = useState<OverlayMode>(target.overlay ?? "none");
  const dets = useQuery({ queryKey: ["objects-ev", id], queryFn: () => get<{ detections: DetectionBox[]; method: string }>(`/api/objects/evidence/${id}`) });
  const ocrRes = useQuery({ queryKey: ["ocr-ev", id], queryFn: () => get<{ results: OcrResultRecord[] }>(`/api/texts/evidence/${id}`) });
  const geometryChanged = recipe.some((s) => GEOMETRY_OPS.has(s.op));
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [canPlay, setCanPlay] = useState(true);
  const count = vid?.count ?? 0;
  const fps = vid?.fps ?? 0;

  const goFrame = useCallback(
    (n: number) => {
      if (!vid) return;
      const c = Math.min(vid.count - 1, Math.max(0, n));
      setFrame(c);
      setShownFrame(c);
      const v = videoRef.current;
      if (v) {
        v.pause();
        v.currentTime = seekTime(c, vid.count, vid.fps, vid.times);
      }
    },
    [vid],
  );

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !vid) return;
    v.playbackRate = speed;
  }, [speed, vid]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !vid || !playing) return;
    let handle = 0;
    type RVFC = (cb: (now: number, meta: { mediaTime: number }) => void) => number;
    const rvfc = (v as unknown as { requestVideoFrameCallback?: RVFC }).requestVideoFrameCallback?.bind(v);
    const tick = (_now: number, meta?: { mediaTime: number }) => {
      setShownFrame(frameAt(meta?.mediaTime ?? v.currentTime, vid.count, vid.fps, vid.times));
      handle = rvfc ? rvfc(tick) : requestAnimationFrame((t) => tick(t));
    };
    handle = rvfc ? rvfc(tick) : requestAnimationFrame((t) => tick(t));
    return () => {
      const cancel = (v as unknown as { cancelVideoFrameCallback?: (h: number) => void }).cancelVideoFrameCallback;
      if (rvfc && cancel) cancel.call(v, handle);
      else cancelAnimationFrame(handle);
    };
  }, [playing, vid]);

  const togglePlay = async () => {
    const v = videoRef.current;
    if (!v || !vid) return;
    if (playing) {
      v.pause();
      return;
    }
    if (frame >= vid.count - 1) v.currentTime = 0;
    try {
      await v.play();
    } catch (e) {
      setCanPlay(false);
      toast.error("Cannot play this video here", `${errorMessage(e)} — step through frames instead.`);
    }
  };

  // ---- keyboard: arrows step frames / pan, +/- zoom, 0 fit, Escape closes or stops editing
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input,select,textarea")) return;
      if (e.key === "Escape") {
        if (editing !== null) setEditing(null);
        else close();
      } else if (isVideo && e.key === "ArrowRight") goFrame(frame + (e.shiftKey ? 10 : 1));
      else if (isVideo && e.key === "ArrowLeft") goFrame(frame - (e.shiftKey ? 10 : 1));
      else if (isVideo && e.key === " ") {
        e.preventDefault();
        void togglePlay();
      } else if (e.key === "+" || e.key === "=") canvasRef.current?.zoomBy(1.25);
      else if (e.key === "-") canvasRef.current?.zoomBy(0.8);
      else if (e.key === "0") canvasRef.current?.fit();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---- actions
  const refreshInfo = () => {
    void qc.invalidateQueries({ queryKey: ["viewer-info", id] });
    void qc.invalidateQueries({ queryKey: ["evidence-detail", id] });
    void qc.invalidateQueries({ queryKey: ["derived", id] });
  };
  const save = useMutation({
    mutationFn: (body: { recipe: StepValues[]; frame: number | null }) => post<{ derived: DerivedRecord; created: boolean }>(`/api/viewer/${id}/derived`, body),
    onSuccess: (r) => {
      refreshInfo();
      if (r.created) toast.success(r.derived.kind === "frame" ? "Frame saved" : "Version saved", `#${r.derived.id} · ${r.derived.label} · SHA-256 ${shortHash(r.derived.sha256)}`);
      else toast.info("Already saved", `These exact pixels are version #${r.derived.id} (${r.derived.label}).`);
    },
    onError: (e) => toast.error("Could not save", errorMessage(e)),
  });
  const exportView = useMutation({
    mutationFn: () => post<{ name: string; url: string; sha256: string }>(`/api/viewer/${id}/export`, { recipe: fullRecipe, frame: isVideo ? frame : null }),
    onSuccess: (r) => {
      toast.success("Exported", `${r.name} saved in the exports folder`);
      const a = document.createElement("a");
      a.href = `${r.url}?download=true`;
      a.download = r.name;
      a.click();
    },
    onError: (e) => toast.error("Export failed", errorMessage(e)),
  });
  const reveal = async (body: { evidence_id?: number; derived_id?: number }) => {
    try {
      const r = await post<{ path: string; opened: boolean }>("/api/viewer/reveal", body);
      toast.info(r.opened ? "Shown in Explorer" : "Stored at", r.path);
    } catch (e) {
      toast.error("Could not show the file", errorMessage(e));
    }
  };
  const loadVersion = (d: DerivedRecord) => {
    setSteps(d.recipe.map((v) => ({ uid: uidSeq++, enabled: true, values: { ...v } })));
    setEditing(null);
    if (d.frame_index !== null) goFrame(d.frame_index);
    setTab("process");
    toast.info("Recipe loaded", `${d.label} — the canvas now re-runs it on the original.`);
  };

  const ev = info.data?.evidence;
  const reports: Record<number, StepReport> = {};
  if (state?.report && !editStep) for (const r of state.report.steps) reports[r.step] = r;
  const hasForensic = enabled.some((s) => ops.data?.ops.find((o) => o.op === s.values.op)?.indicator);
  const zoomPct = state ? Math.round(state.view.scale * 100) : 100;

  const frameKey = isVideo ? shownFrame : null;
  const detections = dets.data?.detections ?? [];
  const ocrResults = ocrRes.data?.results ?? [];
  const boxFrames = useMemo(() => {
    const src = overlay === "objects" ? detections.map((d) => d.frame_index) : overlay === "ocr" ? ocrResults.map((r) => r.frame_index) : [];
    return [...new Set(src.filter((n): n is number => n !== null))].sort((a, b) => a - b);
  }, [overlay, detections, ocrResults]);
  const overlayBoxes = useMemo<OverlayBox[]>(() => {
    if (geometryChanged || overlay === "none") return [];
    if (overlay === "objects")
      return detections.filter((d) => d.frame_index === frameKey).map((d) => ({ x: d.x, y: d.y, w: d.w, h: d.h, label: `${d.label} ${Math.round(d.confidence * 100)}%` }));
    const r = ocrResults.find((o) => o.frame_index === frameKey);
    return r ? r.boxes.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h })) : [];
  }, [overlay, detections, ocrResults, frameKey, geometryChanged]);

  const style = maxed ? { left: 0, top: 0, width: "100vw", height: "100vh" } : { left: geo.x, top: geo.y, width: geo.w, height: geo.h };
  return (
    <div
      role="dialog"
      aria-label="Viewer"
      data-testid="viewer"
      className="fixed z-[60] flex flex-col overflow-hidden rounded-lg border border-line-strong bg-panel shadow-2xl shadow-black/60"
      style={style}
      onPointerMove={onGeoMove}
      onPointerUp={onGeoUp}
    >
      {/* title bar */}
      <div className="flex h-11 shrink-0 cursor-move items-center gap-2 border-b border-line bg-panel-2 px-3" onPointerDown={onGeoDown("move")} onDoubleClick={() => setMaxed((m) => !m)}>
        <FileSearch className="h-4 w-4 text-accent" />
        <div className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={ev?.original_name}>
          {ev ? ev.original_name : "Viewer"}
          {ev && <span className="ml-2 font-normal text-faint">#{ev.id}</span>}
          {isVideo && (
            <span className="ml-3 font-normal text-muted" data-testid="frame-counter">
              frame {shownFrame + 1} of {count}, {fps.toFixed(3)} fps
            </span>
          )}
        </div>
        {isVideo && (
          <button className="btn btn-sm" disabled={save.isPending || playing} onClick={() => save.mutate({ recipe: [], frame })} title="Save this exact frame as a derived file (hashed, recorded)">
            <Camera className="h-3.5 w-3.5" /> Grab frame
          </button>
        )}
        <button
          className="btn btn-sm btn-primary"
          disabled={save.isPending || !fullRecipe.length || playing}
          onClick={() => save.mutate({ recipe: fullRecipe, frame: isVideo ? frame : null })}
          title={fullRecipe.length ? "Save the processed image as a derived version with its recipe" : "Add an adjustment or an editing check first"}
        >
          {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save version
        </button>
        <button className="btn btn-sm" disabled={exportView.isPending || playing || !ev} onClick={() => exportView.mutate()} title="Export what you see (processed, full resolution) as PNG to the exports folder">
          <Download className="h-3.5 w-3.5" /> Export PNG
        </button>
        <SendToBoard type="media" refId={id} disabled={!ev || playing} data={isVideo ? { frame, frame_ms: Math.round((vid?.times ? vid.times[frame] ?? 0 : frame / Math.max(vid?.fps ?? 1, 1e-9)) * 1000) } : {}} />
        <LandmarkButton id={id} frame={isVideo ? frame : null} disabled={!ev || playing} />
        <ReverseButton id={id} frame={isVideo ? frame : null} disabled={!ev || playing} />
        <button className="btn btn-sm" disabled={!ev} onClick={() => reveal({ evidence_id: id })} title="Show the stored original in Windows Explorer">
          <FolderOpen className="h-3.5 w-3.5" /> File location
        </button>
        <button
          className="btn btn-sm btn-ghost"
          onClick={() => {
            close();
            setOpenEvidence(id);
          }}
          title="Close the viewer and open the evidence details"
        >
          <Info className="h-3.5 w-3.5" /> Details
        </button>
        <button className="btn btn-sm btn-ghost" onClick={() => setMaxed((m) => !m)} aria-label={maxed ? "Restore window" : "Maximise window"}>
          {maxed ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
        <button className="btn btn-sm btn-ghost" onClick={close} aria-label="Close viewer">
          <X className="h-4 w-4" />
        </button>
      </div>

      {info.isLoading || ops.isLoading ? (
        <Loading label="Opening…" />
      ) : info.error || ops.error || !info.data || !ops.data ? (
        <ErrorState error={info.error ?? ops.error ?? "Not found"} onRetry={() => info.refetch()} />
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* image + video controls */}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="relative flex min-h-0 flex-1 flex-col">
              <ViewerCanvas
                ref={canvasRef}
                evidenceId={id}
                frame={isVideo ? frame : null}
                recipe={recipe}
                compare={compare && !editStep}
                interp={interp}
                tool={tool}
                onToolChange={onToolChange}
                video={videoEl}
                playing={playing}
                onState={setState}
                onHover={setHover}
                boxes={overlayBoxes}
              />
              {state?.loading && (
                <div className="pointer-events-none absolute top-3 right-3 flex items-center gap-2 rounded-md bg-bg/85 px-2.5 py-1.5 text-xs text-muted" data-testid="viewer-loading">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Processing…
                </div>
              )}
              {state?.error && (
                <div className="absolute top-3 left-3 right-3 flex items-start gap-2 rounded-md border border-danger/40 bg-panel/95 p-2.5 text-xs text-danger" data-testid="viewer-error">
                  <AlertTriangle className="h-4 w-4 shrink-0" /> {state.error}
                </div>
              )}
              {editStep && (
                <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-md border border-accent/40 bg-panel/95 px-3 py-1.5 text-xs">
                  <Pencil className="h-3.5 w-3.5 text-accent" />
                  <span>
                    Editing step {editIndex + 1}: {editHint(editStep.values.op)} The image is shown as it is before this step.
                  </span>
                  <button className="btn btn-sm btn-primary" onClick={() => setEditing(null)}>
                    Done
                  </button>
                </div>
              )}
            </div>
            {isVideo && vid && (
              <VideoBar
                id={id}
                count={count}
                fps={fps}
                frame={shownFrame}
                times={vid.times}
                playing={playing}
                canPlay={canPlay}
                speed={speed}
                setSpeed={setSpeed}
                onPlay={togglePlay}
                goFrame={goFrame}
              />
            )}
            {isVideo && (
              <video
                ref={(el) => {
                  videoRef.current = el;
                  setVideoEl(el);
                }}
                src={caseUrl(`/api/evidence/${id}/file`)}
                preload="auto"
                muted
                playsInline
                className="pointer-events-none absolute h-px w-px opacity-0"
                onPlay={() => setPlaying(true)}
                onPause={(e) => {
                  setPlaying(false);
                  if (!vid) return;
                  const n = frameAt(e.currentTarget.currentTime, vid.count, vid.fps, vid.times);
                  setFrame(n);
                  setShownFrame(n);
                }}
                onError={() => setCanPlay(false)}
                onLoadedMetadata={(e) => {
                  e.currentTarget.currentTime = seekTime(frame, count, fps, vid?.times);
                }}
              />
            )}
            {/* footer */}
            <div className="flex h-9 shrink-0 items-center gap-3 overflow-hidden border-t border-line bg-panel-2 px-3 text-xs whitespace-nowrap text-muted">
              <label className="flex items-center gap-1.5">
                Interpolation
                <select className="input h-6 w-28 py-0 text-xs" value={interp} onChange={(e) => setInterp(e.target.value as Interp)} data-testid="interp-select">
                  {ops.data.interpolations.map((i) => (
                    <option key={i} value={i}>
                      {i === "lanczos" ? "Lanczos" : i[0].toUpperCase() + i.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex items-center gap-1">
                <button className="btn btn-sm btn-ghost h-6 px-1.5" onClick={() => canvasRef.current?.zoomBy(0.8)} aria-label="Zoom out">
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <span className="mono w-12 text-center text-fg" data-testid="zoom-label">
                  {zoomPct}%
                </span>
                <button className="btn btn-sm btn-ghost h-6 px-1.5" onClick={() => canvasRef.current?.zoomBy(1.25)} aria-label="Zoom in">
                  <Plus className="h-3.5 w-3.5" />
                </button>
                <button className="btn btn-sm btn-ghost h-6 px-2" onClick={() => canvasRef.current?.fit()}>
                  Fit
                </button>
                <button className="btn btn-sm btn-ghost h-6 px-2" onClick={() => canvasRef.current?.zoomTo(1)}>
                  1:1
                </button>
              </div>
              <button
                className={`btn btn-sm h-6 shrink-0 ${compare ? "border-accent/50 text-accent" : "btn-ghost"}`}
                disabled={!fullRecipe.length || !!editStep}
                onClick={() => setCompare((c) => !c)}
                title={fullRecipe.length ? "Swipe between the original and the processed image" : "Add a step to compare"}
                data-testid="compare-toggle"
              >
                <Columns2 className="h-3.5 w-3.5" /> Swipe compare
              </button>
              {compare && state && fullRecipe.length > 0 && state.width !== info.data.width && <span className="text-warn">Geometry steps change the size — compare shows the processed image only</span>}
              {(detections.length > 0 || ocrResults.length > 0) && (
                <label className="flex shrink-0 items-center gap-1.5" title={dets.data?.method}>
                  Boxes
                  <select className="input h-6 w-36 py-0 text-xs" value={overlay} onChange={(e) => setOverlay(e.target.value as OverlayMode)} data-testid="overlay-select">
                    <option value="none">None</option>
                    {detections.length > 0 && <option value="objects">Objects ({detections.length})</option>}
                    {ocrResults.length > 0 && <option value="ocr">Text (OCR)</option>}
                  </select>
                </label>
              )}
              {overlay !== "none" && geometryChanged && <span className="shrink-0 text-warn">Boxes hidden: a step moves the pixels</span>}
              {overlay !== "none" && !geometryChanged && isVideo && overlayBoxes.length === 0 && boxFrames.length > 0 && (
                <button className="btn btn-sm btn-ghost h-6 shrink-0 text-accent" onClick={() => goFrame(boxFrames.find((n) => n > shownFrame) ?? boxFrames[0])}>
                  Next frame with boxes
                </button>
              )}
              <span className="mono ml-auto shrink-0 text-faint" data-testid="pixel-readout">
                {hover ? `x ${hover.x} · y ${hover.y}${hover.rgb ? ` · RGB ${hover.rgb.join(" ")}` : ""}` : state ? `${state.width} × ${state.height} px` : ""}
              </span>
              <span className="min-w-0 truncate text-faint" title="Existing pixels re-displayed — nothing generated. Enlargement by interpolation. The viewer never generates detail: enlargement only interpolates between existing pixels.">
                Existing pixels re-displayed — nothing generated. Enlargement by interpolation.
              </span>
            </div>
          </div>

          {/* side panel */}
          <aside className="flex w-[340px] shrink-0 flex-col border-l border-line">
            <div className="flex shrink-0 gap-1 border-b border-line px-3">
              {(
                [
                  ["process", "Process"],
                  ["versions", `Versions (${info.data.derived.length})`],
                  ["info", "Info"],
                ] as const
              ).map(([v, l]) => (
                <button key={v} onClick={() => setTab(v)} className={`-mb-px border-b-2 px-3 py-2 text-[13px] ${tab === v ? "border-accent text-accent" : "border-transparent text-muted hover:text-fg"}`}>
                  {l}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {tab === "process" && (
                <ProcessPanel
                  ops={ops.data.ops}
                  steps={steps}
                  setSteps={setSteps}
                  expanded={expanded}
                  setExpanded={setExpanded}
                  editing={editing}
                  setEditing={setEditing}
                  updateStep={updateStep}
                  addStep={addStep}
                  reports={reports}
                  hasForensic={hasForensic}
                  playing={playing}
                  isVideo={isVideo}
                />
              )}
              {tab === "versions" && <VersionsPanel info={info.data} onLoad={loadVersion} onReveal={(d) => reveal({ derived_id: d.id })} />}
              {tab === "info" && <InfoPanel info={info.data} ops={ops.data} state={state} recipe={fullRecipe} frame={isVideo ? frame : null} />}
            </div>
          </aside>
        </div>
      )}
      {!maxed && <div className="absolute right-0 bottom-0 h-4 w-4 cursor-nwse-resize" onPointerDown={onGeoDown("resize")} aria-hidden />}
    </div>
  );
}

function editHint(op: unknown): string {
  if (op === "crop") return "drag a rectangle (or its corners).";
  if (op === "horizon_band") return "drag the band's top and bottom lines.";
  return "drag the four corners onto the plane (top-left, top-right, bottom-right, bottom-left).";
}

// ---------------------------------------------------------------- video controls

function VideoBar(props: {
  id: number;
  count: number;
  fps: number;
  frame: number;
  times?: number[];
  playing: boolean;
  canPlay: boolean;
  speed: number;
  setSpeed: (s: number) => void;
  onPlay: () => void;
  goFrame: (n: number) => void;
}) {
  const { id, count, fps, frame, times, playing, canPlay, speed, setSpeed, onPlay, goFrame } = props;
  const strip = useMemo(() => stripFrames(count, 10), [count]);
  const t = times ? times[frame] ?? 0 : frame / Math.max(fps, 1e-9);
  return (
    <div className="shrink-0 border-t border-line bg-panel-2">
      <div className="flex h-10 items-center gap-1.5 px-3">
        <button className="btn btn-sm btn-ghost px-1.5" onClick={() => goFrame(frame - 10)} disabled={playing} aria-label="Back 10 frames">
          <ChevronsLeft className="h-4 w-4" />
        </button>
        <button className="btn btn-sm btn-ghost px-1.5" onClick={() => goFrame(frame - 1)} disabled={playing} aria-label="Previous frame">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button className="btn btn-sm w-9 px-0" onClick={onPlay} disabled={!canPlay} aria-label={playing ? "Pause" : "Play"} title={canPlay ? "Play / pause (space)" : "This browser cannot play this codec — step through frames instead"}>
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>
        <button className="btn btn-sm btn-ghost px-1.5" onClick={() => goFrame(frame + 1)} disabled={playing} aria-label="Next frame">
          <ChevronRight className="h-4 w-4" />
        </button>
        <button className="btn btn-sm btn-ghost px-1.5" onClick={() => goFrame(frame + 10)} disabled={playing} aria-label="Forward 10 frames">
          <ChevronsRight className="h-4 w-4" />
        </button>
        <select className="input ml-1 h-7 w-20 py-0 text-xs" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Playback speed">
          {[0.1, 0.25, 0.5, 1, 1.5, 2].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
        <input
          type="range"
          min={0}
          max={Math.max(0, count - 1)}
          value={frame}
          onChange={(e) => goFrame(Number(e.target.value))}
          disabled={playing}
          className="mx-2 min-w-0 flex-1 accent-[var(--color-accent)]"
          aria-label="Frame"
        />
        <span className="mono w-24 text-right text-muted">{frameTimeLabel(t)}</span>
        <label className="flex items-center gap-1 text-xs text-muted">
          Go to
          <input
            className="input h-7 w-20 text-xs"
            type="number"
            min={1}
            max={count}
            defaultValue={frame + 1}
            key={frame}
            onKeyDown={(e) => {
              if (e.key === "Enter") goFrame(Number((e.target as HTMLInputElement).value) - 1);
            }}
            aria-label="Go to frame number"
          />
        </label>
        {!canPlay && <span className="text-xs text-warn">Playback not supported by this browser — frame stepping works</span>}
      </div>
      <div className="flex gap-1 overflow-x-auto px-3 pb-2" aria-label="Frames in viewer">
        {strip.map((n) => (
          <button
            key={n}
            onClick={() => goFrame(n)}
            disabled={playing}
            className={`relative shrink-0 overflow-hidden rounded border ${n === frame ? "border-accent" : "border-line hover:border-line-strong"}`}
            title={`Frame ${n + 1}`}
            aria-label={`Frame ${n + 1}`}
          >
            <img src={caseUrl(`/api/viewer/${id}/frame/${n}?max_side=120`)} alt="" className="h-12 w-auto bg-bg" loading="lazy" />
            <span className="absolute right-0.5 bottom-0.5 rounded bg-bg/80 px-1 text-[11px] text-muted">{n + 1}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- process panel

function ProcessPanel(props: {
  ops: OpSchema[];
  steps: EditorStep[];
  setSteps: React.Dispatch<React.SetStateAction<EditorStep[]>>;
  expanded: number | null;
  setExpanded: (u: number | null) => void;
  editing: number | null;
  setEditing: (u: number | null) => void;
  updateStep: (uid: number, v: StepValues) => void;
  addStep: (op: OpSchema) => void;
  reports: Record<number, StepReport>;
  hasForensic: boolean;
  playing: boolean;
  isVideo: boolean;
}) {
  const { ops, steps, setSteps, expanded, setExpanded, editing, setEditing, updateStep, addStep, reports, hasForensic, playing, isVideo } = props;
  const byName = Object.fromEntries(ops.map((o) => [o.op, o]));
  const move = (i: number, d: number) =>
    setSteps((ss) => {
      const j = i + d;
      if (j < 0 || j >= ss.length) return ss;
      const next = [...ss];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  let enabledNo = 0;
  return (
    <div className="space-y-4">
      {isVideo && playing && <div className="rounded-md border border-line bg-panel-2 p-2 text-xs text-muted">Pause to apply the steps to the current frame.</div>}
      <div>
        <div className="mb-1.5 flex items-center">
          <div className="label mb-0 flex-1">Recipe {steps.length > 0 && <span className="text-faint">· {plural(steps.length, "step")}, applied top to bottom</span>}</div>
          {steps.length > 0 && (
            <button className="btn btn-sm btn-ghost h-6" onClick={() => (setSteps([]), setEditing(null))}>
              Clear
            </button>
          )}
        </div>
        {steps.length === 0 ? (
          <div className="rounded-md border border-dashed border-line p-3 text-xs text-muted">No steps: the original pixels are shown. Add adjustments or editing checks below. Nothing is changed in the original file.</div>
        ) : (
          <ol className="space-y-1.5" data-testid="recipe-steps">
            {steps.map((s, i) => {
              const op = byName[s.values.op];
              const no = s.enabled ? ++enabledNo : null;
              const rep = no ? reports[no] : undefined;
              const open = expanded === s.uid;
              return (
                <li key={s.uid} className={`rounded-md border ${editing === s.uid ? "border-accent/60" : "border-line"} bg-panel-2`}>
                  <div className="flex items-center gap-1.5 px-2 py-1.5">
                    <input type="checkbox" checked={s.enabled} onChange={(e) => setSteps((ss) => ss.map((x) => (x.uid === s.uid ? { ...x, enabled: e.target.checked } : x)))} aria-label={`Enable ${op?.label}`} className="accent-[var(--color-accent)]" />
                    <button className="min-w-0 flex-1 truncate text-left text-[13px]" onClick={() => setExpanded(open ? null : s.uid)} title={op?.label}>
                      <span className="mr-1 text-faint">{no ?? "–"}.</span>
                      {op?.label ?? s.values.op}
                    </button>
                    {op?.indicator && <span className="chip shrink-0 bg-warn/15 text-warn">indicator</span>}
                    {TOOL_OPS.has(s.values.op) && (
                      <button className={`btn btn-sm h-6 px-1.5 ${editing === s.uid ? "border-accent/50 text-accent" : "btn-ghost"}`} onClick={() => setEditing(editing === s.uid ? null : s.uid)} disabled={!s.enabled || playing} title="Edit on the image" aria-label="Edit on the image">
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button className="btn btn-sm btn-ghost h-6 px-1" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up">
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button className="btn btn-sm btn-ghost h-6 px-1" onClick={() => move(i, 1)} disabled={i === steps.length - 1} aria-label="Move down">
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button className="btn btn-sm btn-ghost h-6 px-1 hover:text-danger" onClick={() => (setSteps((ss) => ss.filter((x) => x.uid !== s.uid)), editing === s.uid && setEditing(null))} aria-label="Remove step">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {open && op && (
                    <div className="space-y-2 border-t border-line px-2.5 py-2">
                      <p className="text-xs leading-relaxed text-muted">{op.description}</p>
                      {op.params.map((p) => (
                        <ParamControl key={p.name} param={p} value={s.values[p.name]} onChange={(val) => updateStep(s.uid, { ...s.values, [p.name]: val })} />
                      ))}
                      {op.indicator && <p className="text-xs text-faint">Method: {op.method}</p>}
                    </div>
                  )}
                  {rep && <ReportLine r={rep} />}
                </li>
              );
            })}
          </ol>
        )}
        {hasForensic && (
          <p className="mt-2 flex gap-1.5 text-xs leading-relaxed text-warn">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> Editing checks are indicators that need interpretation, not proof of editing. Note the method and settings with any finding.
          </p>
        )}
      </div>
      {(["adjust", "geometry", "forensic"] as const).map((g) => (
        <div key={g}>
          <div className="label">{g === "adjust" ? "Add adjustment" : g === "geometry" ? "Add geometry" : "Add an editing check"}</div>
          <div className="grid grid-cols-2 gap-1.5">
            {ops
              .filter((o) => o.group === g)
              .map((o) => (
                <button key={o.op} className="btn btn-sm h-auto justify-start py-1.5 text-left leading-tight" onClick={() => addStep(o)} title={o.description} disabled={playing}>
                  <Plus className="h-3 w-3 shrink-0 text-faint" />
                  <span className="min-w-0">{o.label}</span>
                </button>
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ParamControl({ param: p, value, onChange }: { param: OpSchema["params"][number]; value: unknown; onChange: (v: unknown) => void }) {
  if (p.kind === "choice")
    return (
      <label className="flex items-center gap-2 text-xs">
        <span className="w-28 shrink-0 text-muted">{p.label}</span>
        <select className="input h-7 py-0 text-xs" value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {p.choices!.map((c) => (
            <option key={c} value={c}>
              {c.replace("_", " ")}
            </option>
          ))}
        </select>
      </label>
    );
  if (p.kind === "points") {
    const pts = value as [number, number][];
    return (
      <div className="text-xs">
        <div className="mb-1 text-muted">{p.label} (fractions of width, height)</div>
        <div className="mono grid grid-cols-2 gap-x-3 text-xs text-faint">
          {["TL", "TR", "BR", "BL"].map((n, i) => (
            <span key={n}>
              {n} {pts[i][0].toFixed(3)}, {pts[i][1].toFixed(3)}
            </span>
          ))}
        </div>
        <button className="btn btn-sm btn-ghost mt-1 h-6" onClick={() => onChange(JSON.parse(JSON.stringify(p.default)))}>
          Reset corners
        </button>
      </div>
    );
  }
  const num = Number(value);
  return (
    <label className="block text-xs" title={p.hint}>
      <div className="flex items-center gap-2">
        <span className="w-28 shrink-0 text-muted">{p.label}</span>
        <input type="range" min={p.min} max={p.max} step={p.step ?? (p.kind === "int" ? 1 : 0.01)} value={num} onChange={(e) => onChange(Number(e.target.value))} className="min-w-0 flex-1 accent-[var(--color-accent)]" aria-label={p.label} />
        <input
          type="number"
          className="input h-6 w-16 px-1 text-right text-xs"
          min={p.min}
          max={p.max}
          step={p.step ?? (p.kind === "int" ? 1 : 0.01)}
          value={num}
          onChange={(e) => e.target.value !== "" && onChange(Number(e.target.value))}
          aria-label={`${p.label} value`}
        />
      </div>
      {p.hint && <div className="mt-0.5 pl-30 text-[11px] text-faint">{p.hint}</div>}
    </label>
  );
}

const REPORT_SKIP = new Set(["step", "op", "label", "indicator", "method", "matrix", "sample_pairs"]);
const REPORT_NAMES: Record<string, string> = {
  quality: "quality",
  mean_error: "mean error",
  max_error: "max error",
  p99_error: "99th pct error",
  mean_residual: "mean residual",
  keypoints: "keypoints",
  pairs: "matched pairs",
  min: "min",
  max: "max",
  mean: "mean",
  crop_px: "crop (x, y, w, h px)",
  band_rows: "band rows",
  output_size: "output size",
};

function ReportLine({ r }: { r: StepReport }) {
  const items = Object.entries(r).filter(([k]) => !REPORT_SKIP.has(k));
  if (!items.length) return null;
  return (
    <div className="border-t border-line px-2.5 py-1.5 text-xs text-muted" data-testid="step-report">
      {items.map(([k, v]) => (
        <span key={k} className="mr-3 inline-block">
          {REPORT_NAMES[k] ?? k}: <span className="mono text-fg">{Array.isArray(v) ? v.join(", ") : String(v)}</span>
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- versions panel

function VersionsPanel({ info, onLoad, onReveal }: { info: ViewerInfo; onLoad: (d: DerivedRecord) => void; onReveal: (d: DerivedRecord) => void }) {
  const zone = useDisplayZone();
  const [results, setResults] = useState<Record<number, VerifyResult | "running" | string>>({});
  const verify = async (d: DerivedRecord) => {
    setResults((r) => ({ ...r, [d.id]: "running" }));
    try {
      const res = await post<VerifyResult>(`/api/viewer/derived/${d.id}/verify`);
      setResults((r) => ({ ...r, [d.id]: res }));
    } catch (e) {
      setResults((r) => ({ ...r, [d.id]: errorMessage(e) }));
    }
  };
  const exportOne = async (d: DerivedRecord) => {
    try {
      const r = await post<{ name: string }>(`/api/viewer/derived/${d.id}/export`);
      toast.success("Exported", `${r.name} saved in the exports folder`);
    } catch (e) {
      toast.error("Export failed", errorMessage(e));
    }
  };
  if (!info.derived.length)
    return <div className="rounded-md border border-dashed border-line p-3 text-xs text-muted">No saved versions yet. “Save version” stores the processed image with its recipe{info.kind === "video" ? "; “Grab frame” stores the current frame" : ""}. Each is hashed and recorded in the log.</div>;
  return (
    <ul className="space-y-2" data-testid="versions-list">
      {[...info.derived].reverse().map((d) => {
        const res = results[d.id];
        return (
          <li key={d.id} className="rounded-md border border-line bg-panel-2 p-2">
            <div className="flex gap-2">
              <img src={caseUrl(`/api/viewer/derived/${d.id}/thumb?max_side=160`)} alt="" className="h-16 w-20 shrink-0 rounded border border-line bg-bg object-contain" />
              <div className="min-w-0 flex-1 text-xs">
                <div className="truncate text-[13px] font-medium" title={d.label}>
                  {d.label}
                </div>
                <div className="text-muted">
                  #{d.id} · {d.kind === "frame" ? "grabbed frame" : `${plural(d.recipe.length, "step")}`}
                  {d.frame_index !== null && ` · frame ${d.frame_index + 1}`}
                </div>
                <div className="text-faint">
                  {d.width} × {d.height} · {formatBytes(d.size)} · {formatTime(d.created_at, zone)}
                </div>
                <div className="mono text-faint" title={d.sha256}>
                  SHA-256 {shortHash(d.sha256)}
                </div>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {d.recipe.length > 0 && (
                <button className="btn btn-sm h-6" onClick={() => onLoad(d)} title="Load this recipe into the editor">
                  Load recipe
                </button>
              )}
              <button className="btn btn-sm h-6" onClick={() => verify(d)} disabled={res === "running"} title="Check the stored file's hash and re-run the recipe on the original">
                {res === "running" ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />} Verify
              </button>
              <SendToBoard className="btn btn-sm h-6" type="media" refId={d.evidence_id} data={{ derived_id: d.id, title: d.label || undefined, recipe: d.recipe, ...(d.frame_index !== null ? { frame: d.frame_index } : {}) }} />
              <a className="btn btn-sm h-6" href={`/api/viewer/derived/${d.id}/file?download=true`} download>
                <Download className="h-3 w-3" /> Save copy
              </a>
              <button className="btn btn-sm btn-ghost h-6" onClick={() => exportOne(d)}>
                Export
              </button>
              <button className="btn btn-sm btn-ghost h-6" onClick={() => onReveal(d)} title="Show in Windows Explorer">
                <FolderOpen className="h-3 w-3" />
              </button>
            </div>
            {res && res !== "running" && typeof res !== "string" && (
              <div className={`mt-2 flex gap-1.5 rounded border p-2 text-xs ${res.ok ? "border-ok/40 bg-ok/10 text-ok" : "border-danger/40 bg-danger/10 text-danger"}`} data-testid="verify-result">
                {res.ok ? <ShieldCheck className="h-3.5 w-3.5 shrink-0" /> : <ShieldAlert className="h-3.5 w-3.5 shrink-0" />}
                <div>
                  <div>{res.file_ok ? "Stored file matches its recorded SHA-256." : `Stored file does not match its recorded SHA-256${res.file_error ? ` (${res.file_error})` : ""}.`}</div>
                  <div>{res.reproduced ? "Re-running the recipe on the original gives identical pixels." : "Re-running the recipe gives different pixels (tool versions may differ)."}</div>
                  {!res.parent_ok && <div>The parent item's hash changed.</div>}
                </div>
              </div>
            )}
            {typeof res === "string" && res !== "running" && <div className="mt-2 text-xs text-danger">{res}</div>}
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------- info panel

function InfoPanel({ info, ops, state, recipe, frame }: { info: ViewerInfo; ops: OpsResponse; state: CanvasState | null; recipe: StepValues[]; frame: number | null }) {
  const v = info.video;
  const rows: [string, React.ReactNode][] = [
    ["Item", `#${info.evidence.id} · ${info.kind}`],
    ["Stored size", `${info.width} × ${info.height} px`],
    ["Shown", state ? `${state.width} × ${state.height} px at ${Math.round(state.view.scale * 100)}%` : "—"],
    ["SHA-256", <span key="s" className="mono break-all text-xs">{info.evidence.sha256}</span>],
  ];
  if (v)
    rows.push(
      ["Frames", `${v.count} (${v.cfr ? "constant" : "variable"} rate, ${v.fps.toFixed(3)} fps)`],
      ["Duration", `${v.duration.toFixed(3)} s · ${v.codec ?? "unknown codec"}`],
      ["Current frame", frame !== null ? `${frame + 1} (0-based index ${frame}, t = ${(v.times ? v.times[frame] : frame / v.fps).toFixed(3)} s)` : "—"],
    );
  return (
    <div className="space-y-4 text-xs">
      <dl className="grid grid-cols-[96px_1fr] gap-x-2 gap-y-1.5">
        {rows.map(([k, val]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0">{val}</dd>
          </div>
        ))}
      </dl>
      {info.notes.length > 0 && (
        <div className="space-y-1 rounded-md border border-line bg-panel-2 p-2 text-muted">
          {info.notes.map((n) => (
            <div key={n}>{n}</div>
          ))}
        </div>
      )}
      <div className="space-y-1.5 text-muted">
        <p>Every view is computed from the stored original, which is read-only and never changed. Saved versions record the exact recipe and tool versions; “Verify” re-runs the recipe and compares pixel hashes.</p>
        {v && <p>Frame numbers count from 1 here. Records store the 0-based index and the frame's timestamp from the container, so the numbering is right for variable frame rates too.</p>}
        <p>Enlargement: nearest shows each stored pixel as a square. Bilinear, bicubic and Lanczos are computed on the server with OpenCV for the visible window; they blend neighbouring pixels and add no detail.</p>
      </div>
      <div>
        <div className="label">Current recipe (JSON)</div>
        <pre className="mono max-h-48 overflow-auto rounded-md border border-line bg-bg p-2 text-xs text-muted">{JSON.stringify(recipe, null, 1)}</pre>
      </div>
      <div>
        <div className="label">Tools</div>
        <div className="mono text-xs text-faint">{Object.entries(ops.tool_versions).map(([k, val]) => `${k} ${val}`).join(" · ")}</div>
      </div>
    </div>
  );
}
