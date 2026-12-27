import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Eraser, Eye, EyeOff, Loader2, Pencil, Trash2, Undo2, Wand2 } from "lucide-react";
import { ClueButton } from "@/features/practice/ClueButton";
import { FramePick } from "@/components/FramePick";
import { JobProgress } from "@/components/JobProgress";
import { EmptyState, ErrorState, Field, Loading, Section } from "@/components/ui";
import { get, post, project, put, type Job } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { readKept, writeKept } from "@/lib/kept";
import { errorMessage, plural } from "@/lib/format";
import { compass } from "@/lib/geo";
import { toast } from "@/lib/stores";
import { waitForJob } from "@/lib/ws";
import { drawInto, fovFromLens, tracePath } from "./model";
import { HorizonChart } from "./HorizonChart";
import { colourOf, titleOf, type Photo, type Skyline, type Trace, type Viewpoint } from "./types";
import { tr, tx } from "@/lib/i18n";

type Tool = "draw" | "erase";

export function SkylinePanel({ viewpoints, photo, frame, onPhoto, onFrame, azimuth, onAzimuth }: { viewpoints: Viewpoint[]; photo: number | null; frame: number; onPhoto: (id: number | null) => void; onFrame: (n: number) => void; azimuth: number | null; onAzimuth: (a: number | null) => void }) {
  const photos = useQuery({ queryKey: ["terrain-photos"], queryFn: () => get<Photo[]>("/api/terrain/photos") });
  if (photos.error) return <ErrorState error={photos.error} onRetry={() => void photos.refetch()} />;
  if (!photos.data) return <Loading />;
  if (!photos.data.length) return <EmptyState title={tr("No pictures yet")} body={tr("Import a photo or a video that shows hills or mountains against the sky, then compare its skyline with your viewpoints.")} />;
  const item = photos.data.find((p) => p.id === photo);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="w-96"><span className="label">{tr("Photo or video")}</span>
          <select className="input" value={photo ?? ""} onChange={(e) => onPhoto(Number(e.target.value) || null)} data-testid="skyline-photo">
            <option value="">{tr("Choose a picture…")}</option>
            {photos.data.map((p) => <option key={p.id} value={p.id}>{p.name}{p.has_skyline ? tr(" (skyline drawn)") : ""}</option>)}
          </select>
        </label>
        {item?.kind === "video" && <FramePick id={item.id} frame={frame} onFrame={onFrame} />}
      </div>
      {item ? <Editor key={`${item.id}/${item.kind === "video" ? frame : ""}`} id={item.id} frame={item.kind === "video" ? frame : null} viewpoints={viewpoints} azimuth={azimuth} onAzimuth={onAzimuth} /> : (
        <EmptyState title={tr("Compare a skyline")} body={tr("Choose a picture with hills or mountains against the sky. You draw its skyline, and Trace ranks your viewpoints by how well their computed horizon fits.")} />
      )}
    </div>
  );
}

interface Values {
  trace: Trace;
  source: Skyline["trace_source"];
  fov: string;
  fovSource: Skyline["fov_source"];
  heading: string;
  tolerance: string;
}

const fromServer = (s: Skyline): Values => ({
  trace: s.trace, source: s.trace_source, fov: String(s.fov_deg), fovSource: s.fov_source,
  heading: s.heading_deg === null ? "" : String(s.heading_deg), tolerance: String(s.heading_deg === null ? 30 : s.tolerance_deg),
});
/** Work that is not saved yet is kept per project, also when Trace is closed. */
type Drafts = Record<string, Values>;
const none = (): Drafts => ({});
const draftKey = (id: number, frame: number | null) => `${id}/${frame}`;
const draftOf = (key: string, fresh: Values): Values => {
  const d = readKept<Drafts>("skyline", project.tag, none)[key];
  return d && Array.isArray(d.trace) && d.trace.length === fresh.trace.length ? { ...fresh, ...d } : fresh;
};
const keepDraft = (tag: string, key: string, v: Values | null) => {
  const { [key]: old, ...rest } = readKept<Drafts>("skyline", tag, none);
  if (v) writeKept("skyline", tag, { ...rest, [key]: v });
  else if (old) writeKept("skyline", tag, rest);
};
export const hasDraft = (id: number, frame: number | null) => draftKey(id, frame) in readKept<Drafts>("skyline", project.tag, none);

function Editor(p: { id: number; frame: number | null; viewpoints: Viewpoint[]; azimuth: number | null; onAzimuth: (a: number | null) => void }) {
  const q = p.frame === null ? "" : `?frame=${p.frame}`;
  const saved = useQuery({ queryKey: ["terrain-skyline", p.id, p.frame], queryFn: () => get<Skyline>(`/api/terrain/skyline/${p.id}${q}`) });
  if (saved.error) return <ErrorState error={saved.error} onRetry={() => void saved.refetch()} />;
  if (!saved.data) return <Loading label={tr("Opening the picture…")} />;
  return <Desk {...p} q={q} saved={saved.data} />;
}

function Desk({ id, frame, q, saved, viewpoints, azimuth, onAzimuth }: { id: number; frame: number | null; q: string; saved: Skyline; viewpoints: Viewpoint[]; azimuth: number | null; onAzimuth: (a: number | null) => void }) {
  const qc = useQueryClient();
  const key = draftKey(id, frame);
  const [v, setV] = useState<Values>(() => draftOf(key, fromServer(saved)));
  const tag = useRef(project.tag); // the project this picture belongs to
  const [undo, setUndo] = useState<{ trace: Trace; source: Values["source"] }[]>([]);
  const [tool, setTool] = useState<Tool>("draw");
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState<"" | "auto" | "save" | "compare">("");
  const [job, setJob] = useState<string | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [showLine, setShowLine] = useState(true);
  const [lens, setLens] = useState({ focal: saved.hints.focal_mm ? String(saved.hints.focal_mm) : "", sensor: "" });
  const [bad, setBad] = useState(false);
  const last = useRef<[number, number] | null>(null);
  const svg = useRef<SVGSVGElement>(null);

  const known = v.trace.reduce((n: number, t) => n + (t === null ? 0 : 1), 0);
  const server = fromServer(saved);
  const round = (t: Trace) => t.map((y) => (y === null ? null : Math.round(y * 1e5))).join();
  const clean = round(v.trace) === round(server.trace) && v.fov === server.fov && v.heading === server.heading && (v.heading === "" || v.tolerance === server.tolerance);
  useEffect(() => {
    // not on every move of the pointer: a skyline is some 20 KB
    const t = setTimeout(() => keepDraft(tag.current, key, clean ? null : v), 200);
    return () => clearTimeout(t);
  }, [clean, key, v]);
  const newest = useRef(() => {});
  newest.current = () => keepDraft(tag.current, key, clean ? null : v);
  useEffect(() => () => newest.current(), []);

  const keep = () => setUndo((u) => [...u.slice(-29), { trace: v.trace, source: v.source }]);
  const at = (e: React.PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  const touched = (s: Values["source"]): Values["source"] => (s === "auto" || s === "auto+hand" ? "auto+hand" : "hand");
  const stroke = (to: [number, number]) => {
    const from = last.current ?? to;
    last.current = to;
    setV((c) => ({ ...c, trace: drawInto(c.trace, from, to, tool === "erase"), source: touched(c.source) }));
  };

  const auto = async () => {
    setBusy("auto");
    try {
      const { trace } = await post<{ trace: Trace }>(`/api/terrain/skyline/${id}/detect${q}`);
      if (!trace.some((t) => t !== null)) toast.info(tr("No clear skyline found"), tr("Draw it by hand."));
      else {
        keep();
        setV((c) => ({ ...c, trace, source: "auto" }));
      }
    } catch (e) {
      toast.error(tr("Could not look for the skyline"), errorMessage(e));
    }
    setBusy("");
  };
  const fov = Number(v.fov);
  const heading = v.heading.trim() === "" ? null : Number(v.heading);
  const tolerance = Number(v.tolerance);
  const problem = !(fov >= 3 && fov <= 130) ? tr("The field of view must be between 3° and 130°.") : heading !== null && !(heading >= 0 && heading <= 360) ? tr("The direction must be between 0° and 360°.") : heading !== null && !(tolerance > 0 && tolerance <= 180) ? tr("The search range must be between 1° and 180°.") : "";
  const save = async () => {
    const s = await put<Skyline>(`/api/terrain/skyline/${id}${q}`, { trace: v.trace, trace_source: known ? v.source || "hand" : "", fov_deg: fov, fov_source: v.fovSource, heading_deg: heading, tolerance_deg: heading === null ? 180 : tolerance });
    qc.setQueryData(["terrain-skyline", id, frame], s);
    setV(fromServer(s));
    void qc.invalidateQueries({ queryKey: ["terrain-photos"] });
  };
  const run = async (what: "save" | "compare") => {
    setBusy(what);
    try {
      if (!clean || (what === "compare" && saved.trace_source === "")) await save();
      if (what === "save") toast.success(tr("Skyline saved"));
      else {
        const j = await post<Job>(`/api/terrain/skyline/${id}/compare${q}`);
        setJob(j.id);
        const done = await waitForJob(j.id);
        if (done.status === "failed") throw new Error(done.error ?? tr("The comparison failed"));
        await qc.invalidateQueries({ queryKey: ["terrain-skyline", id, frame] });
        await qc.invalidateQueries({ queryKey: ["terrain-viewpoints"] });
        setChosen(null);
      }
    } catch (e) {
      toast.error(what === "save" ? tr("Could not save") : tr("Could not compare"), errorMessage(e));
    }
    setJob(null);
    setBusy("");
  };

  const result = clean ? saved.result : null;
  const row = result?.ranking.find((r) => r.id === chosen) ?? result?.ranking[0];
  const place = row && viewpoints.find((x) => x.id === row.id);
  const [W, H] = [1000, (1000 * saved.height) / saved.width];

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label={tr("Skyline tools")}>
          <button className="btn btn-sm" disabled={!!busy} onClick={() => void auto()} title={tr("Trace proposes a line; correct it where it is wrong")}>{busy === "auto" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}{tr(" Find skyline")}</button>
          {([["draw", Pencil, tr("Draw")], ["erase", Eraser, tr("Erase")]] as const).map(([t, Icon, l]) => (
            <button key={t} className={`btn btn-sm ${tool === t ? "border-accent/60 text-accent" : ""}`} aria-pressed={tool === t} onClick={() => setTool(t)}><Icon className="h-3.5 w-3.5" /> {l}</button>
          ))}
          <button className="btn btn-sm" disabled={!!busy || !undo.length} onClick={() => { const u = undo[undo.length - 1]; setUndo(undo.slice(0, -1)); setV((c) => ({ ...c, ...u })); }}><Undo2 className="h-3.5 w-3.5" />{tr(" Undo")}</button>
          <button className="btn btn-sm" disabled={!!busy || !known} onClick={() => { keep(); setV((c) => ({ ...c, trace: c.trace.map(() => null), source: "" })); }}><Trash2 className="h-3.5 w-3.5" />{tr(" Clear")}</button>
          <button className="btn btn-sm" aria-pressed={!showLine} onClick={() => setShowLine((s) => !s)} title={tr("Hide the lines to see the picture")}>{showLine ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />} {showLine ? tr("Hide lines") : tr("Show lines")}</button>
          <select aria-label={tr("Zoom")} title={tr("Zoom")} className="input ms-auto h-7 w-20" value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>{[1, 2, 3, 4].map((z) => <option key={z} value={z}>{z * 100}%</option>)}</select>
        </div>
        <div className="overflow-auto rounded-lg border border-line bg-well" style={{ maxHeight: "62vh" }}>
          <div dir="ltr" className="relative" style={{ width: `${zoom * 100}%`, aspectRatio: `${saved.width} / ${saved.height}` }}>
            {bad ? <p className="p-4 text-sm text-danger">{tr("The picture could not be shown.")}</p> : <img src={caseUrl(`/api/terrain/picture/${id}${q}`)} alt={saved.name} className="absolute inset-0 h-full w-full select-none" draggable={false} onError={() => setBad(true)} />}
            <svg
              ref={svg}
              viewBox={`0 0 ${W} ${H}`}
              preserveAspectRatio="none"
              className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
              data-testid="skyline-canvas"
              data-columns={known}
              onPointerDown={(e) => {
                if (e.button !== 0 || busy) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                keep();
                last.current = null;
                setShowLine(true);
                stroke(at(e));
              }}
              onPointerMove={(e) => last.current && stroke(at(e))}
              onPointerUp={() => (last.current = null)}
              onPointerCancel={() => (last.current = null)}
            >
              {showLine && <path d={tracePath(v.trace, W, H)} fill="none" stroke="#141414" strokeWidth={4} opacity={0.5} vectorEffect="non-scaling-stroke" />}
              {showLine && <path d={tracePath(v.trace, W, H)} fill="none" stroke="#ffffff" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
              {showLine && row && !saved.stale && <path d={row.picture_line.map(([x, y], i) => `${i ? "L" : "M"}${(x * W).toFixed(1)} ${(y * H).toFixed(1)}`).join("")} fill="none" stroke={colourOf(row.label)} strokeWidth={2.5} strokeDasharray="7 4" vectorEffect="non-scaling-stroke" data-testid="skyline-computed" />}
            </svg>
          </div>
        </div>
        {saved.turned && <p className="text-xs text-faint">{saved.turned}</p>}
        <p className="text-[13px] text-muted">
          {known ? tr("White line: your skyline, {0} % of the width.", Math.round((known / v.trace.length) * 100)) : tr("Draw along the edge between land and sky. Skip parts hidden by trees, buildings or cloud.")}
          {row && !saved.stale && <>{tx(" Dashed line: the horizon computed for {0}.", titleOf(row))}</>}
        </p>
        {row && place?.horizon && !saved.stale && (
          <Section title={tr("Skyline on the horizon of {0}", titleOf(row))}>
            <HorizonChart main={place} others={[]} hover={azimuth} onHover={onAzimuth} photo={row.photo_line} height={190} />
          </Section>
        )}
      </div>

      <div className="space-y-4">
        <Section title={tr("Camera")}>
          <fieldset className="space-y-3" disabled={!!busy}>
            <Field label={tr("Field of view, left to right (degrees)")} hint={v.fovSource === "exif" ? saved.hints.fov_note : v.fovSource === "" ? tr("The file does not say. 60° is only a starting value: set it if you know the lens.") : undefined}>
              <input className="input" type="number" min={3} max={130} step={0.1} value={v.fov} onChange={(e) => setV({ ...v, fov: e.target.value, fovSource: "manual" })} data-testid="skyline-fov" />
            </Field>
            {saved.hints.fov !== null && v.fovSource === "manual" && <button className="btn btn-sm" onClick={() => setV({ ...v, fov: String(saved.hints.fov), fovSource: "exif" })}>{tx("Use {0}° from the file", saved.hints.fov)}</button>}
            <details className="text-[13px] text-muted">
              <summary className="cursor-pointer">{tr("Work it out from the lens")}</summary>
              <div className="mt-2 flex items-end gap-2">
                <label className="flex-1"><span className="label">{tr("Focal length (mm)")}</span><input className="input" type="number" min={0} value={lens.focal} onChange={(e) => setLens({ ...lens, focal: e.target.value })} /></label>
                <label className="flex-1"><span className="label">{tr("Sensor width (mm)")}</span><input className="input" type="number" min={0} value={lens.sensor} onChange={(e) => setLens({ ...lens, sensor: e.target.value })} /></label>
                <button className="btn" disabled={!(Number(lens.focal) > 0 && Number(lens.sensor) > 0)} onClick={() => setV({ ...v, fov: fovFromLens(Number(lens.focal), Number(lens.sensor)).toFixed(1), fovSource: "manual" })}>{tr("Use")}</button>
              </div>
            </details>
            <div className="flex gap-2">
              <label className="flex-1"><span className="label">{tr("Looking toward (optional)")}</span><input className="input" type="number" min={0} max={360} placeholder={tr("any direction")} value={v.heading} onChange={(e) => setV({ ...v, heading: e.target.value })} data-testid="skyline-heading" /></label>
              <label className="w-28"><span className="label">{tr("Give or take")}</span><input className="input" type="number" min={1} max={180} disabled={v.heading === ""} value={v.heading === "" ? "" : v.tolerance} onChange={(e) => setV({ ...v, tolerance: e.target.value })} /></label>
            </div>
            {saved.hints.heading !== null && (
              <div className="text-xs text-faint">
                <button className="btn btn-sm mb-1" onClick={() => setV({ ...v, heading: String(saved.hints.heading), tolerance: "30" })}>{tx("Use {0}° from the file", saved.hints.heading)}</button>
                <p>{saved.hints.heading_note}</p>
              </div>
            )}
            {problem && <p className="text-xs text-danger">{problem}</p>}
            <div className="flex items-center gap-2 pt-1">
              <button className="btn btn-primary" disabled={!!busy || !!problem || known < 20 || !viewpoints.length} onClick={() => void run("compare")}>{busy === "compare" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tx(" Compare with {0}", plural(viewpoints.length, "viewpoint"))}</button>
              <button className="btn" disabled={!!busy || !!problem || clean} onClick={() => void run("save")}>{tr("Save")}</button>
            </div>
            {!viewpoints.length ? <p className="text-xs text-warn">{tr("Add at least one viewpoint first.")}</p> : known < 20 ? <p className="text-xs text-faint">{tr("Draw a longer piece of the skyline to compare.")}</p> : !clean && <p className="text-xs text-faint">{tr("Not saved yet. Comparing saves it.")}</p>}
            {job && <JobProgress jobId={job} />}
          </fieldset>
        </Section>

        {result && row && (
          <Section title={tr("Which viewpoint fits best?")} actions={<span className="chip bg-raised text-muted">{tr("Indicator")}</span>}>
            {saved.stale && <p className="mb-3 rounded border border-warn/40 p-2 text-xs text-warn">{tr("The viewpoints changed after this comparison. Compare again to include them.")}</p>}
            <p className="mb-3 text-[13px]"><b className={result.confidence === "high" ? "text-ok" : result.confidence === "none" ? "text-danger" : "text-warn"}>{tx("Confidence: {0}.", result.confidence)}</b> <span className="text-muted">{result.why.join(" ")}</span></p>
            {(result.warnings ?? []).map((w) => <p key={w} className="mb-3 text-xs text-warn">{w}</p>)}
            <ul className="space-y-1" data-testid="skyline-ranking">
              {result.ranking.map((r, i) => (
                <li key={r.id}>
                  <button className={`w-full rounded-md border px-2.5 py-2 text-start ${r.id === row.id ? "border-line-strong bg-raised" : "border-transparent hover:bg-raised"}`} aria-pressed={r.id === row.id} onClick={() => setChosen(r.id)}>
                    <span className="flex items-baseline gap-2">
                      <span className="text-muted tabular-nums">{i + 1}.</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{titleOf(r)}</span>
                      <span className="font-medium tabular-nums">{r.score}<span className="text-xs text-muted"> / 100</span></span>
                    </span>
                    <span className="mt-1.5 block h-1 rounded-full bg-line"><span className="block h-full rounded-full" style={{ width: `${r.score}%`, background: colourOf(r.label) }} /></span>
                    <span className="mt-1.5 block text-xs text-muted tabular-nums">{tx("Camera toward {0} {1}°, off by {2}° on average", compass(r.heading), r.heading.toFixed(1), r.rms.toFixed(2))}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-3">
              <ClueButton disabled={saved.stale} start={{
                evidence_id: id, frame,
                saw: tr("The skyline of {0}", saved.name),
                means: tr("It fits the view from {0}{1}, looking {2} ({3}°)", titleOf(row), place ? ` (${place.lat.toFixed(5)}, ${place.lon.toFixed(5)})` : "", compass(row.heading), row.heading.toFixed(0)),
                checked: tr("Skyline compared with the computed horizons of {0}: {1} of 100, off by {2}° on average", plural(result.ranking.length, "viewpoint"), row.score, row.rms.toFixed(2)),
              }} />
            </div>
            <details className="mt-3 text-xs text-muted">
              <summary className="cursor-pointer">{tr("Method and limits")}</summary>
              <p className="mt-2">{result.method}</p>
              <ul className="mt-2 list-disc space-y-1 ps-4">{result.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
              <p className="mt-2">{tx("Fitted for {0}: tilt {1}°, roll {2}°. Skyline height changes: {3}° over {4}°.", titleOf(row), row.pitch.toFixed(1), row.roll.toFixed(1), result.relief_deg.toFixed(2), result.span_deg)}</p>
            </details>
            <p className="mt-3 text-xs text-warn">{result.caveats[0]}</p>
          </Section>
        )}
      </div>
    </div>
  );
}
