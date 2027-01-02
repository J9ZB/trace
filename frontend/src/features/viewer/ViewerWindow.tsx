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
import { CodesButton, LandmarkButton, CompareButton, Make3dButton, ReverseButton, SunButton, WideButton } from "@/features/evidence/placeButtons";
import { reveal } from "@/lib/reveal";
import { PinButton } from "@/features/pinned/PinButton";
import { SendToBoard } from "@/features/board/send";
import { ClueButton } from "@/features/practice/ClueButton";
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
import { useWindowGeometry } from "@/lib/useWindowGeometry";
import { isolate, tr, tx } from "@/lib/i18n";
import { autoName } from "@/lib/serverText";
import { objectName } from "@/lib/objects";

const TOOL_OPS = new Set(["crop", "horizon_band", "perspective", "reflection"]);
/** steps that move pixels: detection / OCR boxes no longer line up after them */
const GEOMETRY_OPS = new Set(["crop", "perspective", "rotate", "flip", "reflection"]);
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
  if (step.op === "reflection") return { kind: "crop", x: Number(step.x), y: Number(step.y), w: Number(step.w), h: Number(step.h), round: true };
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

function ViewerFrame({ target }: { target: ViewerTarget }) {
  const close = useUi((s) => s.closeViewer);
  const setOpenEvidence = useUi((s) => s.setOpenEvidence);
  const qc = useQueryClient();
  const id = target.id;
  const info = useQuery({ queryKey: ["viewer-info", id], queryFn: () => get<ViewerInfo>(`/api/viewer/${id}/info`) });
  const ops = useQuery({ queryKey: ["viewer-ops"], queryFn: () => get<OpsResponse>("/api/viewer/ops"), staleTime: Infinity });

  const { maxed, toggleMax, frame: windowFrame, titleBar, corner } = useWindowGeometry();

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
    if (steps.length >= (ops.data?.max_steps ?? 24)) return toast.error(tr("Too many steps"), tr("At most {0} steps.", ops.data?.max_steps));
    const s: EditorStep = { uid: uidSeq++, enabled: true, values: defaults(op) };
    if (op.op === "reflection" && state?.width && state.height) {
      const side = Math.min(state.width, state.height) / 2; // a ball is round, so start with a circle in the middle
      const [w, h] = [side / state.width, side / state.height];
      s.values = applyTool(s.values, { kind: "crop", x: (1 - w) / 2, y: (1 - h) / 2, w, h });
    }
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
      toast.error(tr("Cannot play this video here"), tr("{0} — step through frames instead.", errorMessage(e)));
    }
  };

  // ---- keyboard: arrows step frames / pan, +/- zoom, 0 fit, Escape closes or stops editing
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.defaultPrevented || el.closest("input,select,textarea")) return; // a dialog on top closes first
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
      if (r.created) toast.success(r.derived.kind === "frame" ? tr("Frame saved") : tr("Version saved"), tr("#{0} · {1} · SHA-256 {2}", r.derived.id, autoName(r.derived.label), shortHash(r.derived.sha256)));
      else toast.info(tr("Already saved"), tr("These exact pixels are version #{0} ({1}).", r.derived.id, autoName(r.derived.label)));
    },
    onError: (e) => toast.error(tr("Could not save"), errorMessage(e)),
  });
  const exportView = useMutation({
    mutationFn: () => post<{ name: string; url: string; sha256: string }>(`/api/viewer/${id}/export`, { recipe: fullRecipe, frame: isVideo ? frame : null }),
    onSuccess: (r) => {
      toast.success(tr("Exported"), tr("{0} saved in the exports folder", r.name));
      const a = document.createElement("a");
      a.href = `${r.url}?download=true`;
      a.download = r.name;
      a.click();
    },
    onError: (e) => toast.error(tr("Export failed"), errorMessage(e)),
  });
  const loadVersion = (d: DerivedRecord) => {
    setSteps(d.recipe.map((v) => ({ uid: uidSeq++, enabled: true, values: { ...v } })));
    setEditing(null);
    if (d.frame_index !== null) goFrame(d.frame_index);
    setTab("process");
    toast.info(tr("Steps loaded"), tr("{0} is applied to the original.", autoName(d.label)));
  };

  const ev = info.data?.evidence;
  const reports: Record<number, StepReport> = {};
  if (state?.report && !editStep) for (const r of state.report.steps) reports[r.step] = r;
  const hasForensic = enabled.some((s) => ops.data?.ops.find((o) => o.op === s.values.op)?.indicator);
  const zoomPct = state ? Math.round(state.view.scale * 100) : 100;

  const frameKey = isVideo ? shownFrame : null;
  const detections = useMemo(() => dets.data?.detections ?? [], [dets.data]);
  const ocrResults = useMemo(() => ocrRes.data?.results ?? [], [ocrRes.data]);
  const boxFrames = useMemo(() => {
    const src = overlay === "objects" ? detections.map((d) => d.frame_index) : overlay === "ocr" ? ocrResults.map((r) => r.frame_index) : [];
    return [...new Set(src.filter((n): n is number => n !== null))].sort((a, b) => a - b);
  }, [overlay, detections, ocrResults]);
  const overlayBoxes = useMemo<OverlayBox[]>(() => {
    if (geometryChanged || overlay === "none") return [];
    if (overlay === "objects")
      return detections.filter((d) => d.frame_index === frameKey).map((d) => ({ x: d.x, y: d.y, w: d.w, h: d.h, label: `${objectName(d.label)} ${Math.round(d.confidence * 100)}%` }));
    const r = ocrResults.find((o) => o.frame_index === frameKey);
    return r ? r.boxes.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h })) : [];
  }, [overlay, detections, ocrResults, frameKey, geometryChanged]);

  return (
    <div
      role="dialog"
      aria-label={tr("Viewer")}
      data-testid="viewer"
      className="fixed z-[60] flex flex-col overflow-hidden rounded-lg border border-line-strong bg-panel shadow-2xl shadow-black/60"
      {...windowFrame}
      // the second click of a double-click on a file lands here and would select words
      onMouseDown={(e) => e.detail > 1 && !(e.target as Element).closest("input, textarea") && e.preventDefault()}
    >
      {/* title bar */}
      <div className="icon-bar flex h-11 shrink-0 cursor-move items-center gap-2 border-b border-line bg-panel-2 px-3" {...titleBar}>
        <FileSearch className="h-4 w-4 text-accent" />
        <div className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={ev?.original_name}>
          {ev ? ev.original_name : tr("Viewer")}
          {ev && <span className="ms-2 font-normal text-faint">#{ev.id}</span>}
          {isVideo && (
            <span className="ms-3 font-normal text-muted" data-testid="frame-counter">
              {tx("frame {0} of {1}, {2} fps", shownFrame + 1, count, fps.toFixed(3))}
            </span>
          )}
        </div>
        {isVideo && (
          <button className="btn btn-sm" disabled={save.isPending || playing} onClick={() => save.mutate({ recipe: [], frame })} title={tr("Save this frame as a picture")}>
            <Camera className="h-3.5 w-3.5" />{tr(" Save frame")}
          </button>
        )}
        <button
          className="btn btn-sm btn-primary"
          disabled={save.isPending || !fullRecipe.length || playing}
          onClick={() => save.mutate({ recipe: fullRecipe, frame: isVideo ? frame : null })}
          title={fullRecipe.length ? tr("Save the edited picture as a new version, with its steps") : tr("Add an adjustment or an editing check first")}
        >
          {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}{tr(" Save version")}
        </button>
        <button className="btn btn-sm" disabled={exportView.isPending || playing || !ev} onClick={() => exportView.mutate()} title={tr("Save the edited picture in full size to the exports folder")}>
          <Download className="h-3.5 w-3.5" />{tr(" Export PNG")}
        </button>
        <PinButton kind="evidence" id={id} frame={isVideo ? frame : null} disabled={!ev || playing} />
        <SendToBoard type="media" refId={id} disabled={!ev || playing} data={isVideo ? { frame, frame_ms: Math.round((vid?.times ? vid.times[frame] ?? 0 : frame / Math.max(vid?.fps ?? 1, 1e-9)) * 1000) } : {}} />
        <ClueButton top start={{ evidence_id: id, frame: isVideo ? frame : null }} disabled={!ev || playing} />
        <LandmarkButton id={id} frame={isVideo ? frame : null} disabled={!ev || playing} />
        <ReverseButton id={id} frame={isVideo ? frame : null} disabled={!ev || playing} />
        <CodesButton id={id} frame={isVideo ? frame : null} disabled={!ev || playing} />
        <SunButton id={id} frame={isVideo ? frame : null} disabled={!ev || playing} />
        <CompareButton id={id} frame={isVideo ? frame : null} disabled={!ev || playing} />
        <Make3dButton id={id} frame={isVideo ? frame : null} disabled={!ev || playing} />
        <WideButton id={id} disabled={!ev || playing} />
        <button className="btn btn-sm" disabled={!ev} onClick={() => reveal({ evidence_id: id })} title={tr("Show the stored original in Windows Explorer")}>
          <FolderOpen className="h-3.5 w-3.5" />{tr(" File location")}
        </button>
        <button
          className="btn btn-sm btn-ghost"
          onClick={() => {
            close();
            setOpenEvidence(id);
          }}
          title={tr("Close the viewer and open the file details")}
        >
          <Info className="h-3.5 w-3.5" />{tr(" Details")}
        </button>
        <button className="btn btn-sm btn-ghost" onClick={toggleMax} aria-label={maxed ? tr("Restore window") : tr("Maximise window")}>
          {maxed ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
        <button className="btn btn-sm btn-ghost" onClick={close} aria-label={tr("Close viewer")}>
          <X className="h-4 w-4" />
        </button>
      </div>

      {info.isLoading || ops.isLoading ? (
        <Loading label={tr("Opening…")} />
      ) : info.error || ops.error || !info.data || !ops.data ? (
        <ErrorState error={info.error ?? ops.error ?? tr("Not found")} onRetry={() => info.refetch()} />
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
                <div className="pointer-events-none absolute top-3 end-3 flex items-center gap-2 rounded-md bg-bg/85 px-2.5 py-1.5 text-xs text-muted" data-testid="viewer-loading">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />{tr(" Processing…")}
                </div>
              )}
              {state?.error && (
                <div className="absolute top-3 start-3 end-3 flex items-start gap-2 rounded-md border border-danger/40 bg-panel/95 p-2.5 text-xs text-danger" data-testid="viewer-error">
                  <AlertTriangle className="h-4 w-4 shrink-0" /> {state.error}
                </div>
              )}
              {editStep && (
                <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-md border border-accent/40 bg-panel/95 px-3 py-1.5 text-xs">
                  <Pencil className="h-3.5 w-3.5 text-accent" />
                  <span>
                    {tx("Editing step {0}: {1} The image is shown as it is before this step.", editIndex + 1, editHint(editStep.values.op))}
                  </span>
                  <button className="btn btn-sm btn-primary" onClick={() => setEditing(null)}>
                    {tr("Done")}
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
                {tr("Interpolation")}
                <select className="input h-6 w-28 py-0 text-xs" value={interp} onChange={(e) => setInterp(e.target.value as Interp)} data-testid="interp-select">
                  {ops.data.interpolations.map((i) => (
                    <option key={i} value={i}>
                      {CHOICES[i] ?? i}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex items-center gap-1">
                <button className="btn btn-sm btn-ghost h-6 px-1.5" onClick={() => canvasRef.current?.zoomBy(0.8)} aria-label={tr("Zoom out")}>
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <span className="mono w-12 text-center text-fg" data-testid="zoom-label">
                  {zoomPct}%
                </span>
                <button className="btn btn-sm btn-ghost h-6 px-1.5" onClick={() => canvasRef.current?.zoomBy(1.25)} aria-label={tr("Zoom in")}>
                  <Plus className="h-3.5 w-3.5" />
                </button>
                <button className="btn btn-sm btn-ghost h-6 px-2" onClick={() => canvasRef.current?.fit()}>
                  {tr("Fit")}
                </button>
                <button className="btn btn-sm btn-ghost h-6 px-2" onClick={() => canvasRef.current?.zoomTo(1)}>
                  1:1
                </button>
              </div>
              <button
                className={`btn btn-sm h-6 shrink-0 ${compare ? "border-accent/50 text-accent" : "btn-ghost"}`}
                disabled={!fullRecipe.length || !!editStep}
                onClick={() => setCompare((c) => !c)}
                title={fullRecipe.length ? tr("Slide between the original and the edited picture") : tr("Add a step to compare")}
                data-testid="compare-toggle"
              >
                <Columns2 className="h-3.5 w-3.5" />{tr(" Before and after")}
              </button>
              {compare && state && fullRecipe.length > 0 && state.width !== info.data.width && <span className="text-warn">{tr("Crop and rotate change the size, so only the edited picture is shown")}</span>}
              {(detections.length > 0 || ocrResults.length > 0) && (
                <label className="flex shrink-0 items-center gap-1.5" title={dets.data?.method}>
                  {tr("Boxes")}
                  <select className="input h-6 w-36 py-0 text-xs" value={overlay} onChange={(e) => setOverlay(e.target.value as OverlayMode)} data-testid="overlay-select">
                    <option value="none">{tr("None")}</option>
                    {detections.length > 0 && <option value="objects">{tx("Objects ({0})", detections.length)}</option>}
                    {ocrResults.length > 0 && <option value="ocr">{tr("Text (OCR)")}</option>}
                  </select>
                </label>
              )}
              {overlay !== "none" && geometryChanged && <span className="shrink-0 text-warn">{tr("Boxes hidden: a step moves the pixels")}</span>}
              {overlay !== "none" && !geometryChanged && isVideo && overlayBoxes.length === 0 && boxFrames.length > 0 && (
                <button className="btn btn-sm btn-ghost h-6 shrink-0 text-accent" onClick={() => goFrame(boxFrames.find((n) => n > shownFrame) ?? boxFrames[0])}>
                  {tr("Next frame with boxes")}
                </button>
              )}
              <span className="mono ms-auto shrink-0 text-faint" data-testid="pixel-readout">
                {hover ? `${isolate(`x ${hover.x} · y ${hover.y}`)}${hover.rgb ? tr(" · RGB {0}", hover.rgb.join(" ")) : ""}` : state ? tr("{0} × {1} px", state.width, state.height) : ""}
              </span>
              <span className="min-w-0 truncate text-faint" title={tr("The viewer only shows pixels that are in the file. Zooming in adds no new detail.")}>
                {tr("Real pixels only, nothing added")}
              </span>
            </div>
          </div>

          {/* side panel */}
          <aside className="flex w-[340px] shrink-0 flex-col border-s border-line">
            <div className="flex shrink-0 gap-1 border-b border-line px-3">
              {(
                [
                  ["process", tr("Edit")],
                  ["versions", tr("Versions ({0})", info.data.derived.length)],
                  ["info", tr("Info")],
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
      {!maxed && <div className="absolute right-0 bottom-0 h-4 w-4 cursor-nwse-resize" {...corner} aria-hidden />}
    </div>
  );
}

function editHint(op: unknown): string {
  if (op === "crop") return tr("drag a rectangle (or its corners).");
  if (op === "reflection") return tr("put the circle exactly on the edge of the ball or the iris.");
  if (op === "horizon_band") return tr("drag the band's top and bottom lines.");
  return tr("drag the four corners onto the plane (top-left, top-right, bottom-right, bottom-left).");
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
        <button className="btn btn-sm btn-ghost px-1.5" onClick={() => goFrame(frame - 10)} disabled={playing} aria-label={tr("Back 10 frames")}>
          <ChevronsLeft className="h-4 w-4" />
        </button>
        <button className="btn btn-sm btn-ghost px-1.5" onClick={() => goFrame(frame - 1)} disabled={playing} aria-label={tr("Previous frame")}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button className="btn btn-sm w-9 px-0" onClick={onPlay} disabled={!canPlay} aria-label={playing ? tr("Pause") : tr("Play")} title={canPlay ? tr("Play / pause (space)") : tr("This video format cannot be played here. Step through the frames instead")}>
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>
        <button className="btn btn-sm btn-ghost px-1.5" onClick={() => goFrame(frame + 1)} disabled={playing} aria-label={tr("Next frame")}>
          <ChevronRight className="h-4 w-4" />
        </button>
        <button className="btn btn-sm btn-ghost px-1.5" onClick={() => goFrame(frame + 10)} disabled={playing} aria-label={tr("Forward 10 frames")}>
          <ChevronsRight className="h-4 w-4" />
        </button>
        <select className="input ms-1 h-7 w-20 py-0 text-xs" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label={tr("Playback speed")}>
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
          aria-label={tr("Frame")}
        />
        <span className="mono w-24 text-end text-muted">{frameTimeLabel(t)}</span>
        <label className="flex items-center gap-1 text-xs text-muted">
          {tr("Go to")}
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
            aria-label={tr("Go to frame number")}
          />
        </label>
        {!canPlay && <span className="text-xs text-warn">{tr("This format cannot be played, but you can step through the frames")}</span>}
      </div>
      <div className="flex gap-1 overflow-x-auto px-3 pb-2" aria-label={tr("Frames in viewer")}>
        {strip.map((n) => (
          <button
            key={n}
            onClick={() => goFrame(n)}
            disabled={playing}
            className={`relative shrink-0 overflow-hidden rounded border ${n === frame ? "border-accent" : "border-line hover:border-line-strong"}`}
            title={tr("Frame {0}", n + 1)}
            aria-label={tr("Frame {0}", n + 1)}
          >
            <img src={caseUrl(`/api/viewer/${id}/frame/${n}?max_side=120`)} alt="" className="h-12 w-auto bg-bg" loading="lazy" />
            <span className="absolute end-0.5 bottom-0.5 rounded bg-bg/80 px-1 text-[11px] text-muted">{n + 1}</span>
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
      {isVideo && playing && <div className="rounded-md border border-line bg-panel-2 p-2 text-xs text-muted">{tr("Pause to apply the steps to the current frame.")}</div>}
      <div>
        <div className="mb-1.5 flex items-center">
          <div className="label mb-0 flex-1">{tr("Steps ")}{steps.length > 0 && <span className="text-faint">{tx("· {0}, applied top to bottom", plural(steps.length, "step"))}</span>}</div>
          {steps.length > 0 && (
            <button className="btn btn-sm btn-ghost h-6" onClick={() => (setSteps([]), setEditing(null))}>
              {tr("Clear")}
            </button>
          )}
        </div>
        {steps.length === 0 ? (
          <div className="rounded-md border border-dashed border-line p-3 text-xs text-muted">{tr("This is the original. Add an adjustment or a check below. The file itself is never changed.")}</div>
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
                    <input type="checkbox" checked={s.enabled} onChange={(e) => setSteps((ss) => ss.map((x) => (x.uid === s.uid ? { ...x, enabled: e.target.checked } : x)))} aria-label={tr("Enable {0}", op?.label)} className="accent-[var(--color-accent)]" />
                    <button className="min-w-0 flex-1 truncate text-start text-[13px]" onClick={() => setExpanded(open ? null : s.uid)} title={op?.label}>
                      <span className="me-1 text-faint">{no ?? "–"}.</span>
                      {op?.label ?? s.values.op}
                    </button>
                    {op?.indicator && <span className="chip shrink-0 bg-warn/15 text-warn">{tr("indicator")}</span>}
                    {TOOL_OPS.has(s.values.op) && (
                      <button className={`btn btn-sm h-6 px-1.5 ${editing === s.uid ? "border-accent/50 text-accent" : "btn-ghost"}`} onClick={() => setEditing(editing === s.uid ? null : s.uid)} disabled={!s.enabled || playing} title={tr("Edit on the image")} aria-label={tr("Edit on the image")}>
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button className="btn btn-sm btn-ghost h-6 px-1" onClick={() => move(i, -1)} disabled={i === 0} aria-label={tr("Move up")}>
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button className="btn btn-sm btn-ghost h-6 px-1" onClick={() => move(i, 1)} disabled={i === steps.length - 1} aria-label={tr("Move down")}>
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button className="btn btn-sm btn-ghost h-6 px-1 hover:text-danger" onClick={() => (setSteps((ss) => ss.filter((x) => x.uid !== s.uid)), editing === s.uid && setEditing(null))} aria-label={tr("Remove step")}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {open && op && (
                    <div className="space-y-2 border-t border-line px-2.5 py-2">
                      <p className="text-xs leading-relaxed text-muted">{op.description}</p>
                      {op.params.map((p) => (
                        <ParamControl key={p.name} param={p} value={s.values[p.name]} onChange={(val) => updateStep(s.uid, { ...s.values, [p.name]: val })} />
                      ))}
                      {op.indicator && <p className="text-xs text-faint">{tx("Method: {0}", op.method)}</p>}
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
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{tr(" These checks give hints, not proof of editing.")}
          </p>
        )}
      </div>
      {(["adjust", "geometry", "forensic"] as const).map((g) => (
        <div key={g}>
          <div className="label">{g === "adjust" ? tr("Add adjustment") : g === "geometry" ? tr("Crop, rotate and stretch") : tr("Add an editing check")}</div>
          <div className="grid grid-cols-2 gap-1.5">
            {ops
              .filter((o) => o.group === g)
              .map((o) => (
                <button key={o.op} className="btn btn-sm h-auto justify-start py-1.5 text-start leading-tight" onClick={() => addStep(o)} title={o.description} disabled={playing}>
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

const CHOICES: Record<string, string> = {
  nearest: tr("Nearest"), bilinear: tr("Bilinear"), bicubic: tr("Bicubic"), lanczos: tr("Lanczos"),
  red: tr("Red"), green: tr("Green"), blue: tr("Blue"), hue: tr("Hue"), saturation: tr("Saturation"), value: tr("Value"), lightness: tr("Lightness"), lab_a: "Lab a", lab_b: "Lab b",
  horizontal: tr("Horizontal"), vertical: tr("Vertical"), ball: tr("Ball"), eye: tr("Eye"), median: tr("Median"), bilateral: tr("Bilateral"), gaussian: tr("Gaussian"), nlmeans: "Non-local means",
  canny: "Canny", sobel: "Sobel", laplacian: "Laplacian", 90: "90°", 180: "180°", 270: "270°",
};

function ParamControl({ param: p, value, onChange }: { param: OpSchema["params"][number]; value: unknown; onChange: (v: unknown) => void }) {
  if (p.kind === "choice")
    return (
      <label className="flex items-center gap-2 text-xs">
        <span className="w-28 shrink-0 text-muted">{p.label}</span>
        <select className="input h-7 py-0 text-xs" value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {p.choices!.map((c) => (
            <option key={c} value={c}>
              {CHOICES[c] ?? c.replace("_", " ")}
            </option>
          ))}
        </select>
      </label>
    );
  if (p.kind === "points") {
    const pts = value as [number, number][];
    return (
      <div className="text-xs">
        <div className="mb-1 text-muted">{tx("{0} (fractions of width, height)", p.label)}</div>
        <div className="mono grid grid-cols-2 gap-x-3 text-xs text-faint">
          {["TL", "TR", "BR", "BL"].map((n, i) => (
            <span key={n}>
              {n} {pts[i][0].toFixed(3)}, {pts[i][1].toFixed(3)}
            </span>
          ))}
        </div>
        <button className="btn btn-sm btn-ghost mt-1 h-6" onClick={() => onChange(JSON.parse(JSON.stringify(p.default)))}>
          {tr("Reset corners")}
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
          className="input h-6 w-16 px-1 text-end text-xs"
          min={p.min}
          max={p.max}
          step={p.step ?? (p.kind === "int" ? 1 : 0.01)}
          value={num}
          onChange={(e) => e.target.value !== "" && onChange(Number(e.target.value))}
          aria-label={tr("{0} value", p.label)}
        />
      </div>
      {p.hint && <div className="mt-0.5 ps-30 text-[11px] text-faint">{p.hint}</div>}
    </label>
  );
}

const REPORT_SKIP = new Set(["step", "op", "label", "indicator", "method", "matrix", "sample_pairs"]);
const REPORT_NAMES: Record<string, string> = {
  quality: "quality",
  mean_error: tr("mean error"),
  max_error: tr("max error"),
  p99_error: tr("99th pct error"),
  mean_residual: tr("mean residual"),
  keypoints: "keypoints",
  pairs: tr("matched pairs"),
  min: "min",
  max: "max",
  mean: "mean",
  crop_px: tr("crop (x, y, w, h px)"),
  band_rows: tr("band rows"),
  output_size: tr("output size"),
  ball_px: tr("ball (x, y, w, h px)"),
  reflects_degrees: tr("degrees of the surroundings in it"),
};

function ReportLine({ r }: { r: StepReport }) {
  const items = Object.entries(r).filter(([k]) => !REPORT_SKIP.has(k));
  if (!items.length) return null;
  return (
    <div className="border-t border-line px-2.5 py-1.5 text-xs text-muted" data-testid="step-report">
      {items.map(([k, v]) => (
        <span key={k} className="me-3 inline-block">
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
      toast.success(tr("Exported"), tr("{0} saved in the exports folder", r.name));
    } catch (e) {
      toast.error(tr("Export failed"), errorMessage(e));
    }
  };
  if (!info.derived.length)
    return <div className="rounded-md border border-dashed border-line p-3 text-xs text-muted">{tx("No saved versions yet. “Save version” keeps the edited picture with its steps{0}. ", info.kind === "video" ? tr("; “Save frame” keeps the current frame") : "")}</div>;
  return (
    <ul className="space-y-2" data-testid="versions-list">
      {[...info.derived].reverse().map((d) => {
        const res = results[d.id];
        return (
          <li key={d.id} className="rounded-md border border-line bg-panel-2 p-2">
            <div className="flex gap-2">
              <img src={caseUrl(`/api/viewer/derived/${d.id}/thumb?max_side=160`)} alt="" className="h-16 w-20 shrink-0 rounded border border-line bg-bg object-contain" />
              <div className="min-w-0 flex-1 text-xs">
                <div className="truncate text-[13px] font-medium" title={autoName(d.label)}>
                  {autoName(d.label)}
                </div>
                <div className="text-muted">
                  #{d.id} · {d.kind === "frame" ? tr("saved frame") : `${plural(d.recipe.length, "step")}`}
                  {d.frame_index !== null && tr(" · frame {0}", d.frame_index + 1)}
                </div>
                <div className="text-faint">
                  {d.width} × {d.height} · {formatBytes(d.size)} · {formatTime(d.created_at, zone)}
                </div>
                <div className="mono text-faint" title={d.sha256}>
                  {tx("SHA-256 {0}", shortHash(d.sha256))}
                </div>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {d.recipe.length > 0 && (
                <button className="btn btn-sm h-6" onClick={() => onLoad(d)} title={tr("Load these steps into the editor")}>
                  {tr("Use these steps")}
                </button>
              )}
              <button className="btn btn-sm h-6" onClick={() => verify(d)} disabled={res === "running"} title={tr("Check that the file is unchanged and that the steps give the same picture")}>
                {res === "running" ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}{tr(" Verify")}
              </button>
              <SendToBoard className="btn btn-sm h-6" type="media" refId={d.evidence_id} data={{ derived_id: d.id, title: d.label || undefined, recipe: d.recipe, ...(d.frame_index !== null ? { frame: d.frame_index } : {}) }} />
              <a className="btn btn-sm h-6" href={`/api/viewer/derived/${d.id}/file?download=true`} download>
                <Download className="h-3 w-3" />{tr(" Save copy")}
              </a>
              <button className="btn btn-sm btn-ghost h-6" onClick={() => exportOne(d)}>
                {tr("Export")}
              </button>
              <button className="btn btn-sm btn-ghost h-6" onClick={() => onReveal(d)} title={tr("Show in Windows Explorer")}>
                <FolderOpen className="h-3 w-3" />
              </button>
            </div>
            {res && res !== "running" && typeof res !== "string" && (
              <div className={`mt-2 flex gap-1.5 rounded border p-2 text-xs ${res.ok ? "border-ok/40 bg-ok/10 text-ok" : "border-danger/40 bg-danger/10 text-danger"}`} data-testid="verify-result">
                {res.ok ? <ShieldCheck className="h-3.5 w-3.5 shrink-0" /> : <ShieldAlert className="h-3.5 w-3.5 shrink-0" />}
                <div>
                  <div>{res.file_ok ? tr("The file is unchanged.") : tr("The file was changed{0}.", res.file_error ? ` (${res.file_error})` : "")}</div>
                  <div>{res.reproduced ? tr("The steps give exactly the same picture.") : tr("The steps give a different picture (the program version may differ).")}</div>
                  {!res.parent_ok && <div>{tr("The original file was changed.")}</div>}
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
    [tr("Item"), `#${info.evidence.id} · ${info.kind}`],
    [tr("Stored size"), `${info.width} × ${info.height} px`],
    [tr("Shown"), state ? tr("{0} × {1} px at {2}%", state.width, state.height, Math.round(state.view.scale * 100)) : "—"],
    [tr("SHA-256"), <span key="s" className="mono break-all text-xs">{info.evidence.sha256}</span>],
  ];
  if (v)
    rows.push(
      [tr("Frames"), `${v.count} (${v.cfr ? "constant" : "variable"} rate, ${v.fps.toFixed(3)} fps)`],
      [tr("Duration"), `${tr("{0} s", v.duration.toFixed(3))} · ${v.codec ?? tr("unknown codec")}`],
      [tr("Current frame"), frame !== null ? tr("{0} (0-based index {1}, t = {2} s)", frame + 1, frame, (v.times ? v.times[frame] : frame / v.fps).toFixed(3)) : "—"],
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
        <p>{tr("The original file is never changed. A saved version remembers its steps, and “Verify” repeats them to check the result.")}</p>
        {v && <p>{tr("Frame numbers count from 1 here. Records store the 0-based index and the frame's timestamp from the container, so the numbering is right for variable frame rates too.")}</p>}
        <p>{tr("Enlargement: nearest shows each stored pixel as a square. Bilinear, bicubic and Lanczos are computed on the server with OpenCV for the visible window; they blend neighbouring pixels and add no detail.")}</p>
      </div>
      <div>
        <div className="label">{tr("Current steps (JSON)")}</div>
        <pre className="mono max-h-48 overflow-auto rounded-md border border-line bg-bg p-2 text-xs text-muted">{JSON.stringify(recipe, null, 1)}</pre>
      </div>
      <div>
        <div className="label">{tr("Tools")}</div>
        <div className="mono text-xs text-faint">{Object.entries(ops.tool_versions).map(([k, val]) => `${k} ${val}`).join(" · ")}</div>
      </div>
    </div>
  );
}
