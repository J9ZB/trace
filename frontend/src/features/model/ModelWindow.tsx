import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Box, Download, Grid3x3, Info, Loader2, Maximize2, Minimize2, Palette, RotateCcw, RotateCw, Rotate3d, ScanLine, X } from "lucide-react";
import { PinButton } from "@/features/pinned/PinButton";
import { SendToBoard } from "@/features/board/send";
import { ErrorState, Loading } from "@/components/ui";
import { api, get, post } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage, formatBytes } from "@/lib/format";
import { toast, useUi } from "@/lib/stores";
import { useWindowGeometry } from "@/lib/useWindowGeometry";
import type { Motion } from "./ModelCanvas";
import type { Light, ModelStats, ModelView } from "./scene";
import type { ModelInfo } from "./types";
import { tr, tx } from "@/lib/i18n";

const ModelCanvas = lazy(() => import("./ModelCanvas"));
const AS_FILE: ModelView = { wireframe: false, materials: true, opacity: 1 };

export function ModelWindow() {
  const id = useUi((s) => s.model);
  return id === null ? null : <Frame key={id} id={id} />;
}

function Frame({ id }: { id: number }) {
  const { openModel, setOpenEvidence, openViewer } = useUi();
  const qc = useQueryClient();
  const win = useWindowGeometry();
  const info = useQuery({ queryKey: ["model-info", id], queryFn: () => get<ModelInfo>(`/api/models3d/${id}/info`) });
  const [stats, setStats] = useState<ModelStats | null>(null);
  const [view, setView] = useState<ModelView>(AS_FILE);
  const [motion, setMotion] = useState<Motion>("still");
  const [light, setLight] = useState<Light>("even");
  const [sweep, setSweep] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resets, setResets] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const close = () => openModel(null);

  useEffect(() => root.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      openModel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openModel]);

  const keepPicture = async (png: string) => {
    try {
      await api(`/api/models3d/${id}/thumb`, { method: "PUT", body: await (await fetch(png)).blob() });
      for (const key of ["evidence", "evidence-detail", "model-info", "board"]) void qc.invalidateQueries({ queryKey: [key] });
    } catch {
      /* the library shows a symbol instead; the next opening tries again */
    }
  };
  const saveObj = async () => {
    setSaving(true);
    try {
      const r = await post<{ name: string }>(`/api/models3d/${id}/obj`);
      const link = document.createElement("a");
      link.href = caseUrl(`/api/models3d/exports/${r.name}`);
      link.download = r.name;
      link.click();
      toast.success(tr("Model saved as OBJ"), tr("{0} is in the exports folder too.", r.name));
    } catch (e) {
      toast.error(tr("The model could not be saved as OBJ"), errorMessage(e));
    }
    setSaving(false);
  };
  const reset = () => {
    setView(AS_FILE);
    setMotion("still");
    setLight("even");
    setSweep(false);
    setResets((n) => n + 1);
  };
  const d = info.data;
  const made = d?.made;
  const number = (n: number) => n.toLocaleString("en-US");

  return (
    <div ref={root} tabIndex={-1} role="dialog" aria-label={tr("3D model {0}", d?.name ?? "")} data-testid="model-window" className="fixed z-[60] flex flex-col overflow-hidden rounded-lg border border-line-strong bg-bg shadow-2xl shadow-black/60 outline-none" {...win.frame}>
      <div className="flex h-11 shrink-0 cursor-move items-center gap-2 border-b border-line bg-panel-2 px-3" {...win.titleBar}>
        <Box className="h-4 w-4 text-accent" aria-hidden />
        <div className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={d?.name}>{d?.name ?? tr("3D model")}</div>
        <PinButton kind="evidence" id={id} />
        <SendToBoard type="model" refId={id} />
        <a className="btn btn-sm" href={caseUrl(`/api/evidence/${id}/file?download=true`)} download title={tr("A GLB file opens in Blender, Windows 3D Viewer and most 3D programs")}><Download className="h-3.5 w-3.5" />{tr(" Save copy")}</a>
        {made && <button className="btn btn-sm" disabled={saving} onClick={() => void saveObj()} title={tr("For programs that do not read GLB. The ZIP holds the shape and its colour picture")}>{saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr("Save as OBJ")}</button>}
        <button className="btn btn-sm btn-ghost" onClick={() => { close(); setOpenEvidence(id); }}><Info className="h-3.5 w-3.5" />{tr(" Details")}</button>
        <button className="btn btn-sm btn-ghost" onClick={win.toggleMax} aria-label={win.maxed ? tr("Restore window") : tr("Maximise window")}>{win.maxed ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}</button>
        <button className="btn btn-sm btn-ghost" onClick={close} aria-label={tr("Close 3D model")}><X className="h-4 w-4" /></button>
      </div>

      {info.error ? <ErrorState error={info.error} onRetry={() => void info.refetch()} /> : !d ? <Loading label={tr("Opening")} /> : (
        <>
          <div className="relative min-h-0 flex-1" data-ready={stats ? "1" : "0"} data-testid="model-stage">
            <Suspense fallback={<Loading label={tr("Starting the 3D view")} />}>
              <ModelCanvas url={caseUrl(`/api/evidence/${id}/file`)} name={d.name} view={view} motion={motion} light={light} sweep={sweep} resets={resets} onLoad={setStats} onPicture={d.has_thumb ? undefined : (p) => void keepPicture(p)} />
            </Suspense>
            <div className="pointer-events-none absolute top-0 start-0 max-w-[60%] p-5">
              {stats && (
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs" data-testid="model-stats">
                  {([[tr("Triangles"), number(stats.triangles)], [tr("Vertices"), number(stats.vertices)], [tr("Format"), `${stats.format}, ${formatBytes(d.size)}`], [tr("Materials"), number(stats.materials)], [tr("Textures"), number(stats.textures)]] as const).map(([k, v]) => (
                    <div key={k} className="contents"><dt className="text-faint">{k}</dt><dd className="tabular-nums text-fg">{v}</dd></div>
                  ))}
                </dl>
              )}
            </div>
            {made && (
              <figure className="absolute top-4 end-4 w-[min(260px,28%)] overflow-hidden rounded-md border border-line-strong bg-panel-2" data-testid="model-source">
                {d.source_exists ? (
                  <button className="block w-full bg-well" onClick={() => openViewer({ id: made.from_id, frame: made.frame })} title={tr("Open the picture in the viewer")}>
                    <img src={caseUrl(`/api/browser/reverse/picture/${made.from_id}${made.frame !== null ? `?frame=${made.frame}` : ""}`)} alt={tr("The picture this model was made from: {0}", made.from_name)} className="mx-auto max-h-56 object-contain" />
                  </button>
                ) : <p className="p-3 text-xs text-muted">{tr("The picture is no longer in this project.")}</p>}
                <figcaption className="px-3 py-2 text-xs text-muted">{tx("{0}{1}The picture it was made from", <span className="block truncate text-fg" title={made.from_name}>{made.from_name}</span>, made.frame !== null ? tr("Frame {0} of the video. ", made.frame + 1) : "")}</figcaption>
              </figure>
            )}
            {made && <p className="pointer-events-none absolute bottom-4 start-5 max-w-[60%] text-[13px] text-warn" data-testid="model-guessed">{tr("The sides that the picture does not show are guessed.")}</p>}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-line bg-panel px-3 py-2" role="toolbar" aria-label={tr("3D view")}>
            <Tool label={tr("Reset")} onClick={reset} icon={<RotateCcw className="h-4 w-4" />} />
            <Tool label={tr("Swing")} on={motion === "swing"} onClick={() => setMotion((m) => (m === "swing" ? "still" : "swing"))} icon={<Rotate3d className="h-4 w-4" />} />
            <Tool label={tr("Spin")} on={motion === "spin"} onClick={() => setMotion((m) => (m === "spin" ? "still" : "spin"))} icon={<RotateCw className="h-4 w-4" />} />
            <Tool label={tr("Light line")} on={sweep} onClick={() => setSweep((v) => !v)} icon={<ScanLine className="h-4 w-4" />} title={tr("A glowing line runs over the model and shows its shape")} />
            <span className="mx-1 h-5 w-px bg-line" />
            <Tool label={tr("Wireframe")} on={!!view.wireframe} onClick={() => setView((v) => ({ ...v, wireframe: !v.wireframe }))} icon={<Grid3x3 className="h-4 w-4" />} />
            <Tool label={tr("Colours")} on={view.materials !== false} onClick={() => setView((v) => ({ ...v, materials: v.materials === false }))} icon={<Palette className="h-4 w-4" />} />
            <label className="ms-2 flex items-center gap-2 text-[13px] text-muted">{tr("Light")}
              <select className="input h-7 w-auto py-0 text-[13px]" value={light} onChange={(e) => setLight(e.target.value as Light)} title={tr("Light from one side shows scratches, folds and other small shapes")}>
                <option value="even">{tr("Even")}</option>
                <option value="left">{tr("From the left")}</option>
                <option value="right">{tr("From the right")}</option>
                <option value="above">{tr("From above")}</option>
              </select>
            </label>
            <label className="ms-2 flex min-w-48 flex-1 items-center gap-3 text-[13px] text-muted">
              {tr("See through")}
              <input type="range" min={0} max={0.9} step={0.05} value={1 - (view.opacity ?? 1)} onChange={(e) => setView((v) => ({ ...v, opacity: 1 - Number(e.target.value) }))} className="min-w-0 flex-1 accent-[var(--color-accent)]" />
              <span className="w-9 text-end text-xs tabular-nums">{Math.round((1 - (view.opacity ?? 1)) * 100)}%</span>
            </label>
            <span className="ms-3 hidden text-xs text-faint xl:inline">{tr("Drag to turn, scroll to zoom, right-drag to move")}</span>
          </div>
        </>
      )}
      {!win.maxed && <div className="absolute right-0 bottom-0 h-4 w-4 cursor-nwse-resize" {...win.corner} aria-hidden />}
    </div>
  );
}

function Tool({ label, on, onClick, icon, title }: { label: string; on?: boolean; onClick: () => void; icon: React.ReactNode; title?: string }) {
  return <button className={`btn btn-sm ${on ? "border-accent text-accent" : ""}`} aria-pressed={on} onClick={onClick} title={title}>{icon} {label}</button>;
}
