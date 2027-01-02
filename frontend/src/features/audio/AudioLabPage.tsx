import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioWaveform, Eraser, Globe, Loader2, MousePointer2, PanelRight, Pencil, Redo2, Ruler, Slash, Square, StickyNote, Undo2, type LucideIcon } from "lucide-react";
import { useSettings } from "@/features/settings/settings";
import { get, post, type Job } from "@/lib/api";
import { toast } from "@/lib/stores";
import { errorMessage, formatDuration, plural } from "@/lib/format";
import { waitForJob } from "@/lib/ws";
import { JobProgress } from "@/components/JobProgress";
import { Modal } from "@/components/Modal";
import { EmptyState, ErrorState, Loading, PageHeader } from "@/components/ui";
import { ColourScale, Plot, type Picture, type Selection, type Tool } from "./Plot";
import { LevelMeter, Overview, TrackLane, WaveLane } from "./Wave";
import { PlayerBar, usePlayer } from "./Player";
import { EditForm, Group, Pick, Slider, Toggle } from "./Ribbon";
import { ExportsPanel, InfoPanel, MarksPanel, SpectrumPanel } from "./SidePanel";
import { MainsMap } from "./MainsMap";
import { ResultCard } from "./Results";
import { paint, paintDifference, paintOverlay } from "./render";
import { clampRange, zoomFreq, zoomRange, type FreqScale, type View } from "./scale";
import { NO_HISTORY, useEdits, useLive } from "./store";
import { prepareSound, query, useDebounced, usePrepared, useSchema, useSpectrogram, type Annotation, type AudioItem, type Channel, type Exported, type Matrix, type Result, type Schema, type Settings, type Shape, type SoundInfo, type Step } from "./types";
import { tr } from "@/lib/i18n";

export function AudioLabPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const items = useQuery({ queryKey: ["audio-items"], queryFn: () => get<AudioItem[]>("/api/audio/items") });
  const schema = useSchema();
  const id = Number(params.get("id")) || null;
  const open = useCallback((n: number | null) => setParams(n ? { id: String(n) } : {}), [setParams]);

  if (items.error || schema.error) return <ErrorState error={items.error ?? schema.error} onRetry={() => { void items.refetch(); void schema.refetch(); }} />;
  if (!items.data || !schema.data) return <Loading />;
  const item = items.data.find((i) => i.id === id);
  if (item) return <Desk key={item.id} item={item} items={items.data} schema={schema.data} onOpen={open} />;

  return (
    <>
      <PageHeader title={tr("Audio")} subtitle={tr("Look at the sound of a recording or a video, measure it and clean it up")} />
      {items.data.length ? (
        <div className="mx-auto max-w-4xl p-6">
          <h2 className="mb-4 text-[22px] font-semibold tracking-tight">{id ? tr("That file has no sound. Pick another.") : tr("Choose a recording")}</h2>
          <ul className="panel divide-y divide-line overflow-hidden" data-testid="audio-items">
            {items.data.map((i) => (
              <li key={i.id}>
                <button className="flex w-full items-center gap-4 px-4 py-3 text-start hover:bg-raised" onClick={() => open(i.id)}>
                  <AudioWaveform className="h-5 w-5 shrink-0 text-accent" />
                  <span className="min-w-0 flex-1 truncate font-medium">{i.name}</span>
                  <span className="text-xs text-muted">{i.kind === "video" ? tr("Video") : tr("Audio")}</span>
                  <span className="w-20 text-end text-xs text-muted tabular-nums">{i.sample_rate ? tr("{0} kHz", i.sample_rate / 1000) : ""}</span>
                  <span className="w-20 text-end text-[13px] tabular-nums">{i.duration != null ? formatDuration(i.duration) : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <EmptyState icon={<AudioWaveform className="h-10 w-10" />} title={tr("No sound yet")} body={tr("Import an audio file or a video with sound. Videos show up here once their metadata has been read.")} action={<button className="btn btn-primary" onClick={() => navigate("/collect")}>{tr("Import files")}</button>} />
      )}
    </>
  );
}

const TOOLS: { tool: Tool; label: string; key: string; icon: LucideIcon }[] = [
  { tool: "select", label: tr("Select"), key: "v", icon: MousePointer2 },
  { tool: "measure", label: tr("Measure Δt and Δf"), key: "m", icon: Ruler },
  { tool: "line", label: tr("Line"), key: "l", icon: Slash },
  { tool: "free", label: tr("Free line"), key: "f", icon: Pencil },
  { tool: "rect", label: tr("Box"), key: "b", icon: Square },
  { tool: "note", label: tr("Note"), key: "n", icon: StickyNote },
  { tool: "erase", label: tr("Eraser"), key: "e", icon: Eraser },
];
const INKS = ["#f59e0b", "#f43f5e", "#38bdf8", "#a3e635", "#ffffff"];
const RANGE = { low: 50, medium: 75, high: 105 } as const;
const WINDOW_NAMES: Record<string, string> = { hann: tr("Hann"), hamming: tr("Hamming"), blackman: tr("Blackman"), blackmanharris: tr("Blackman-Harris"), kaiser: tr("Kaiser"), boxcar: tr("Rectangular") };
const SCALE_NAMES: Record<FreqScale, string> = { linear: tr("Linear"), log: tr("Log"), mel: tr("Mel"), bark: tr("Bark") };
const CHANNEL_NAMES: Record<Channel, string> = { mono: tr("Mono mix"), left: tr("Left"), right: tr("Right"), mid: tr("Mid"), side: tr("Side") };
const RIBBON = { view: tr("View"), analyse: tr("Analyse"), edit: tr("Edit"), compare: tr("Compare"), export: tr("Export") };
type Tab = keyof typeof RIBBON;
type Compare = "off" | "both" | "difference" | "overlay";
type SideTab = "results" | "spectrum" | "marks" | "info" | "exports";

/** A finished picture that Plot can stretch while a newer one loads. */
function usePicture(m: Matrix | undefined, view: View | null, kind: string, draw: (m: Matrix) => Uint8ClampedArray | null): Picture | null {
  const last = useRef<(Picture & { kind: string }) | null>(null);
  return useMemo(() => {
    if (!m) return (last.current = null);
    const px = draw(m);
    if (!px) return last.current?.kind === kind ? last.current : null; // never a plain picture under another title
    const canvas = document.createElement("canvas");
    canvas.width = m.cols;
    canvas.height = m.rows;
    canvas.getContext("2d")!.putImageData(new ImageData(px as Uint8ClampedArray<ArrayBuffer>, m.cols, m.rows), 0, 0);
    return (last.current = { canvas, view: view ?? m.view, scale: m.scale, kind });
  }, [m, view, kind, draw]);
}

function loudest(m: Matrix): number {
  let top = -Infinity;
  for (const v of m.data) if (v > top) top = v;
  return top;
}

const describe = (s: Step, schema: Schema) => {
  const o = schema.edits.find((x) => x.op === s.op);
  return `${o?.label ?? s.op} ${o?.params.map((p) => `${s[p.name]} ${p.unit}`.trim()).join(", ") ?? ""}`;
};

interface DeskProps {
  item: AudioItem;
  items: AudioItem[];
  schema: Schema;
  onOpen: (id: number | null) => void;
}

function Desk(props: DeskProps) {
  const { item, items, onOpen } = props;
  const history = useEdits((s) => s.files[item.sha256] ?? NO_HISTORY);
  const put = useEdits((s) => s.put);
  const p = usePrepared(item.id, history.steps);
  if (p.sound) return <Lab {...props} sound={p.sound} reload={p.retry} />;
  return (
    <>
      <PageHeader title={tr("Spectrogram")} subtitle={item.name} actions={<FilePick items={items} id={item.id} onOpen={onOpen} />} />
      <div className="mx-auto max-w-xl p-8">
        {p.error ? (
          <>
            <ErrorState error={p.error} onRetry={() => p.retry()} />
            {history.steps.length > 0 && (
              <button className="btn mx-4" onClick={() => put(item.sha256, NO_HISTORY)}>
                {tr("Remove the edits and open the original")}
              </button>
            )}
          </>
        ) : p.jobId ? (
          <JobProgress jobId={p.jobId} />
        ) : (
          <Loading label={tr("Opening the sound…")} />
        )}
      </div>
    </>
  );
}

function FilePick({ items, id, onOpen }: { items: AudioItem[]; id: number; onOpen: (id: number | null) => void }) {
  return (
    <select className="input h-8 w-64" aria-label={tr("Recording")} value={id} onChange={(e) => onOpen(Number(e.target.value) || null)}>
      {items.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ))}
    </select>
  );
}

/** How the spectrogram looks is a habit, so it is the same for the next file. */
interface Look { st: Omit<Settings, "hires">; map: string; grid: boolean }
const LOOK = "trace.audioLook";
const plain: Look = { st: { win: 4096, window: "hann", overlap: 75, scale: "linear", clean: false, sharpen: false }, map: "magma", grid: false };
function readLook(schema: Schema): Look {
  try {
    const v = JSON.parse(localStorage.getItem(LOOK) ?? "null") as Partial<Look> | null;
    const st = { ...plain.st, ...v?.st };
    const fits = schema.window_sizes.includes(st.win) && schema.windows.includes(st.window) && schema.scales.includes(st.scale) && st.overlap >= 0 && st.overlap < 100;
    return { st: fits ? st : plain.st, map: v?.map && v.map in schema.colormaps ? v.map : plain.map, grid: !!v?.grid };
  } catch {
    return plain;
  }
}

function Lab({ item, items, schema, onOpen, sound, reload }: DeskProps & { sound: SoundInfo; reload: () => Promise<unknown> }) {
  const id = item.id;
  const qc = useQueryClient();
  const nyquist = sound.sample_rate / 2;

  // --- view
  const [ultra, setUltra] = useState(nyquist <= 20000);
  const maxF = ultra ? nyquist : 20000;
  const [view, setView] = useState<View>({ t0: 0, t1: sound.duration, f0: 0, f1: Math.min(maxF, nyquist) });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const onSize = useCallback((w: number, h: number) => setSize((s) => (s.w === w && s.h === h ? s : { w, h })), []);
  const [look] = useState(() => readLook(schema));
  const [st, setSt] = useState<Settings>({ ...look.st, hires: false });
  const patch = (p: Partial<Settings>) => setSt((s) => ({ ...s, ...p }));
  const [channel, setChannel] = useState<Channel>("mono");
  const [map, setMap] = useState(look.map);
  const [levels, setLevels] = useState<{ lo: number; hi: number } | null>(null);
  const [grid, setGrid] = useState(look.grid);
  useEffect(() => {
    const { win, window: shape, overlap, scale, clean, sharpen } = st;
    try {
      localStorage.setItem(LOOK, JSON.stringify({ st: { win, window: shape, overlap, scale, clean, sharpen }, map, grid } satisfies Look));
    } catch {
      /* then the next file starts with the usual look */
    }
  }, [st, map, grid]);
  const [tab, setTab] = useState<Tab>("view");
  const [side, setSide] = useState<SideTab>("results");
  const [sideOpen, setSideOpen] = useState(true);

  // --- pictures
  const wanted = useDebounced(view, 130);
  const spec = useSpectrogram(id, sound, channel, wanted, st, size.w, size.h);
  const m = spec.data;
  const [bId, setB] = useState<number | null>(null);
  const [mode, setMode] = useState<Compare>("off");
  const [offsetText, setOffset] = useState("0");
  const offset = Number.isFinite(Number(offsetText)) ? Number(offsetText) : 0;
  const comparing = bId !== null && mode !== "off";
  const b = usePrepared(comparing ? bId : null, NO_STEPS);
  const viewB = useMemo(() => ({ ...wanted, t0: wanted.t0 + offset, t1: wanted.t1 + offset }), [wanted, offset]);
  const specB = useSpectrogram(comparing ? bId : null, comparing ? b.sound : null, channel, viewB, st, size.w, size.h);
  const mB = specB.data;

  const auto = useMemo(() => {
    const top = m ? loudest(m) : -Infinity;
    const hi = Number.isFinite(top) ? Math.min(0, Math.ceil(top / 5) * 5) : -20;
    return { lo: Math.max(-160, hi - RANGE.medium), hi };
  }, [m]);
  // the colour range is set once from the first picture; after that only the user changes it
  useEffect(() => {
    if (m && !levels) setLevels(auto);
  }, [m, levels, auto]);
  const { lo, hi } = levels ?? auto;
  const lut = schema.colormaps[map];

  const together = !!m && !!mB && m.scale === mB.scale && Math.abs(m.view.t0 + offset - mB.view.t0) < 1e-6 && Math.abs(m.view.t1 + offset - mB.view.t1) < 1e-6 && m.view.f0 === mB.view.f0 && m.view.f1 === mB.view.f1;
  const drawA = useCallback(
    (x: Matrix) => {
      if (comparing && mode === "difference") return mB && together ? paintDifference(x, mB, 30, lo) : null;
      if (comparing && mode === "overlay") return mB && together ? paintOverlay(x, mB, lo, hi) : null;
      return paint(x, lut, lo, hi);
    },
    [comparing, mode, mB, together, lut, lo, hi],
  );
  const drawB = useCallback((x: Matrix) => paint(x, lut, lo, hi), [lut, lo, hi]);
  const picture = usePicture(m, null, comparing && (mode === "difference" || mode === "overlay") ? `${mode} ${bId} ${offset}` : "plain", drawA);
  const bShown = useMemo(() => (mB ? { ...mB.view, t0: mB.view.t0 - offset, t1: mB.view.t1 - offset } : null), [mB, offset]);
  const pictureB = usePicture(mode === "both" ? mB : undefined, bShown, "plain", drawB);
  const matrixB = useMemo(() => (mB && bShown ? { ...mB, view: bShown } : null), [mB, bShown]);

  // --- selection, tools, playback
  const [tool, setTool] = useState<Tool>("select");
  const [ink, setInk] = useState(INKS[0]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [loop, setLoop] = useState(false);
  const [rate, setRate] = useState(1);
  const [listen, setListen] = useState<"A" | "B">("A");
  const onB = comparing && listen === "B" && !!b.sound;
  const playing = onB ? b.sound! : sound;
  const src = `/api/audio/${onB ? bId : id}/play?${query({ channel: channel === "mono" || playing.channels === 1 ? "source" : channel, recipe: playing.recipe.length ? playing.recipe : undefined })}`;
  const player = usePlayer(src, sound.duration, onB ? offset : 0, selection, loop, rate);
  // turn the page when the playhead leaves the view
  useEffect(
    () =>
      useLive.subscribe((s, prev) => {
        if (!s.playing || s.time === prev.time) return;
        setView((v) => {
          if (s.time < v.t1 || prev.time >= v.t1 || s.time - prev.time > 1) return v;
          const [t0, t1] = clampRange(s.time, s.time + v.t1 - v.t0, 0, sound.duration, 0.01);
          return t0 === v.t0 ? v : { ...v, t0, t1 };
        });
      }),
    [sound.duration],
  );

  const zoomT = (k: number) => setView((v) => {
    const { time } = useLive.getState();
    const at = time > v.t0 && time < v.t1 ? time : (v.t0 + v.t1) / 2;
    const [t0, t1] = zoomRange(v.t0, v.t1, at, k, 0, sound.duration, Math.min(0.01, sound.duration));
    return { ...v, t0, t1 };
  });
  const zoomF = (k: number) => setView((v) => {
    const at = st.scale === "linear" ? (v.f0 + v.f1) / 2 : Math.sqrt(Math.max(20, v.f0) * v.f1);
    const [f0, f1] = zoomFreq(v, at, k, maxF, st.scale);
    return { ...v, f0, f1 };
  });
  const fit = () => setView({ t0: 0, t1: sound.duration, f0: 0, f1: maxF });
  const zoomToSelection = () => {
    if (!selection) return;
    const [t0, t1] = clampRange(selection.t0, selection.t1, 0, sound.duration, 0.01);
    const [f0, f1] = clampRange(selection.f0, selection.f1, 0, maxF, 5);
    setView({ t0, t1, f0, f1 });
  };
  const jump = useCallback((t: number) => {
    player.seek(t);
    setView((v) => {
      if (t >= v.t0 && t <= v.t1) return v;
      const [t0, t1] = clampRange(t - (v.t1 - v.t0) / 2, t + (v.t1 - v.t0) / 2, 0, sound.duration, 0.01);
      return { ...v, t0, t1 };
    });
  }, [player, sound.duration]);

  // --- edits: a version is prepared first and only then becomes the current one
  const history = useEdits((s) => s.files[item.sha256] ?? NO_HISTORY);
  const put = useEdits((s) => s.put);
  const [editJob, setEditJob] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const go = async (next: typeof history) => {
    setEditing(true);
    try {
      await prepareSound(id, next.steps, setEditJob);
      put(item.sha256, next);
    } catch (e) {
      toast.error(tr("The edit was not applied"), errorMessage(e));
    } finally {
      setEditing(false);
    }
  };
  const apply = (steps: Step[]) => go({ steps, past: [...history.past, history.steps], future: [] });
  const undo = () => !editing && history.past.length && void go({ steps: history.past[history.past.length - 1], past: history.past.slice(0, -1), future: [history.steps, ...history.future] });
  const redo = () => !editing && history.future.length && void go({ steps: history.future[0], past: [...history.past, history.steps], future: history.future.slice(1) });

  // --- drawings
  const marks = useQuery({ queryKey: ["audio-annotations", id], queryFn: () => get<Annotation[]>(`/api/audio/${id}/annotations`) });
  const [note, setNote] = useState<[number, number] | null>(null);
  const addMark = async (shape: Shape, points: [number, number][], label = "") => {
    try {
      await post(`/api/audio/${id}/annotations`, { shape, points, label, color: ink });
      await qc.invalidateQueries({ queryKey: ["audio-annotations", id] });
    } catch (e) {
      toast.error(tr("The drawing was not saved"), errorMessage(e));
    }
  };
  const erase = async (a: Annotation) => {
    try {
      await post(`/api/audio/${id}/annotations/delete`, { ids: [a.id] });
    } catch (e) {
      toast.error(tr("Could not delete"), errorMessage(e));
    }
    await qc.invalidateQueries({ queryKey: ["audio-annotations", id] });
  };

  // --- analyses
  const results = useQuery({ queryKey: ["audio-results", id], queryFn: () => get<Result[]>(`/api/audio/${id}/results`) });
  const { data: settings } = useSettings();
  const [chosenMains, setMains] = useState<number | null>(null);
  const mains = chosenMains ?? settings?.values.mains_hz ?? 0;
  const [world, setWorld] = useState(false);
  const [running, setRunning] = useState<Record<string, string>>({});
  const [shownId, setShown] = useState<number | null>(null);
  const [left, setLeft] = useState<Set<number>>(new Set()); // results taken out of the report
  const analyse = async (kind: string) => {
    setSide("results");
    setSideOpen(true);
    setRunning((r) => ({ ...r, [kind]: "" }));
    try {
      const job = await post<Job>(`/api/audio/${id}/analyse`, { kind, channel: sound.channels === 1 ? "mono" : channel, recipe: sound.recipe, t0: selection?.t0, t1: selection?.t1, mains: mains || null });
      setRunning((r) => ({ ...r, [kind]: job.id }));
      const done = await waitForJob<{ result_id: number }>(job.id);
      if (done.status === "failed") toast.error(schema.analyses[kind], done.error ?? tr("It failed"));
      if (done.status === "done" && done.result) setShown(done.result.result_id);
      await qc.invalidateQueries({ queryKey: ["audio-results", id] });
    } catch (e) {
      toast.error(schema.analyses[kind], errorMessage(e));
    } finally {
      setRunning(({ [kind]: _, ...r }) => r);
    }
  };
  const shown = results.data?.find((r) => r.id === shownId);
  const overlay = useMemo(() => overlayOf(shown), [shown]);

  // --- exports
  const [files, setFiles] = useState<Exported[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const exported = useCallback((...e: Exported[]) => {
    setFiles((f) => [...e, ...f.filter((x) => !e.some((y) => y.name === x.name))]);
    setSide("exports");
    setSideOpen(true);
  }, []);
  const save = async (name: string, fn: () => Promise<Exported[]>) => {
    setSaving(name);
    try {
      const out = await fn();
      exported(...out);
      const over = out[0]?.samples_over_full_scale;
      if (over) toast.info(tr("Some samples were clipped"), tr("{0} samples were louder than full scale. Lower the gain or normalise first.", over.toLocaleString("en-US")));
    } catch (e) {
      toast.error(tr("Export failed"), errorMessage(e));
    } finally {
      setSaving(null);
    }
  };
  const viewIn = () => ({ recipe: sound.recipe, channel: sound.channels === 1 ? "mono" : channel, ...view, win: st.win, window: st.window, overlap: st.hires ? 0.95 : st.overlap / 100, scale: st.scale, colormap: map, db_min: lo, db_max: hi, clean: st.clean ? 1 : 0, sharpen: st.sharpen, annotations: true });
  const inReport = (results.data ?? []).filter((r) => !left.has(r.id)).map((r) => r.id);

  // --- tracks
  const [tracks, setTracks] = useState<number[]>([]);
  const others = items.filter((i) => i.id !== id);

  // --- shortcuts
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("input:not([type=range]):not([type=checkbox]), textarea, select, [role=dialog], [contenteditable=true]")) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === "z" && !e.shiftKey) undo();
      else if (k === "y" || (k === "z" && e.shiftKey)) redo();
      else return;
    } else if (e.altKey) return;
    else if (k === " ") {
      if (t.closest("button")) t.blur();
      player.toggle();
    } else if (k === "escape") setSelection(null);
    else if (k === "0") fit();
    else if (k === "+" || k === "=") zoomT(0.7);
    else if (k === "-") zoomT(1 / 0.7);
    else if (k === "g") setGrid((g) => !g);
    else if (TOOLS.some((x) => x.key === k)) setTool(TOOLS.find((x) => x.key === k)!.tool);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const err = spec.error ?? (comparing ? (b.error ?? specB.error) : null);
  const busy = spec.isFetching || (comparing && (b.loading || specB.isFetching)) || wanted !== view;
  const bName = items.find((i) => i.id === bId)?.name ?? "";
  const title = comparing && mode === "difference" ? <>{tr("A minus B. ")}<Dot c="#ff9e2a" />{tr(" A louder ")}<Dot c="#38a4ff" />{tr(" B louder")}</> : comparing && mode === "overlay" ? <><Dot c="#ff8c1e" /> A: {item.name} <Dot c="#1e96ff" /> B: {bName}</> : <>{comparing ? tr("A: ") : ""}{item.name}{sound.recipe.length ? tr(" (edited)") : ""}</>;
  const shared = { view, scale: st.scale, maxT: sound.duration, maxF, grid, onView: setView };
  const wave = { id, sound, channel, view, width: size.w };

  return (
    <div className="flex h-full flex-col" data-testid="audio-lab">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-4">
        <h1 className="title text-[24px] whitespace-nowrap">{tr("Spectrogram")}</h1>
        <FilePick items={items} id={id} onOpen={onOpen} />
        <nav className="ms-2 flex h-full gap-1" aria-label={tr("Audio tools")} role="tablist">
          {(Object.keys(RIBBON) as Tab[]).map((r) => (
            <button key={r} role="tab" aria-selected={tab === r} onClick={() => setTab(r)} className={`border-b-2 px-3 text-[13px] ${tab === r ? "border-accent text-accent" : "border-transparent text-muted hover:text-fg"}`}>
              {RIBBON[r]}
            </button>
          ))}
        </nav>
        <div className="ms-auto flex items-center gap-1">
          <Pick label={tr("Channel")} value={sound.channels === 1 ? "mono" : channel} options={(sound.channels === 1 ? (["mono"] as Channel[]) : schema.channels).map((v) => ({ v, l: CHANNEL_NAMES[v] }))} onChange={setChannel} />
          {busy && <Loader2 className="h-4 w-4 animate-spin text-muted" aria-label={tr("Drawing the picture")} data-testid="audio-busy" />}
          <button className="btn btn-ghost btn-sm" disabled={!history.past.length || editing} onClick={undo} title={tr("Undo edit (Ctrl+Z)")} aria-label={tr("Undo edit")}>
            <Undo2 className="h-4 w-4" />
          </button>
          <button className="btn btn-ghost btn-sm" disabled={!history.future.length || editing} onClick={redo} title={tr("Redo edit (Ctrl+Y)")} aria-label={tr("Redo edit")}>
            <Redo2 className="h-4 w-4" />
          </button>
          <button className="btn btn-ghost btn-sm" aria-pressed={sideOpen} onClick={() => setSideOpen((o) => !o)} title={tr("Show or hide the side panel")} aria-label={tr("Side panel")}>
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="flex min-h-[68px] shrink-0 flex-wrap gap-y-2 border-b border-line bg-panel px-1 py-2" data-testid="ribbon">
        {tab === "view" && (
          <>
            <Group two label={tr("Frequency detail")}>
              <Pick label={tr("Window")} value={st.win} width="w-20" options={schema.window_sizes.map((v) => ({ v, l: String(v) }))} onChange={(win) => patch({ win })} />
              <Pick label={tr("Shape")} width="w-24" value={st.window} options={schema.windows.map((v) => ({ v, l: WINDOW_NAMES[v] ?? v }))} onChange={(window) => patch({ window })} />
              <Slider label={tr("Overlap")} value={st.overlap} min={0} max={95} step={5} unit=" %" onChange={(overlap) => patch({ overlap })} />
              <button className="btn btn-sm" onClick={() => void spec.refetch()} title={tr("Draw the spectrogram again")}>{tr("Re-analyse")}</button>
            </Group>
            <Group two label={tr("Scale")}>
              <Pick label={tr("Frequency")} value={st.scale} width="w-20" options={schema.scales.map((v) => ({ v, l: SCALE_NAMES[v] }))} onChange={(scale) => patch({ scale })} />
              <Toggle on={ultra} disabled={nyquist <= 20000} title={nyquist <= 20000 ? tr("This file has no sound above {0} kHz", nyquist / 1000) : tr("Show everything up to {0} kHz", nyquist / 1000)} onChange={(v) => { setUltra(v); setView((x) => ({ ...x, f0: v ? x.f0 : Math.min(x.f0, 19000), f1: v ? nyquist : Math.min(x.f1, 20000) })); }}>
                {tr("Ultrasonic")}
              </Toggle>
            </Group>
            <Group two label={tr("Zoom")}>
              {([[tr("Time"), zoomT], [tr("Frequency"), zoomF]] as const).map(([l, z]) => (
                <div key={l} className="flex items-center gap-1">
                  <span className="me-auto pe-1 text-[12px] text-muted">{l}</span>
                  <button className="btn btn-sm" onClick={() => z(1 / 0.6)} aria-label={tr("Zoom out {0}", l.toLowerCase())}>−</button>
                  <button className="btn btn-sm" onClick={() => z(0.6)} aria-label={tr("Zoom in {0}", l.toLowerCase())}>+</button>
                </div>
              ))}
              <button className="btn btn-sm" onClick={fit} title={tr("Show everything (0)")}>{tr("Fit")}</button>
            </Group>
            <Group two label={tr("Colour and level")}>
              <Pick label={tr("Colours")} value={map} width="w-24" options={Object.keys(schema.colormaps).map((v) => ({ v, l: v[0].toUpperCase() + v.slice(1) }))} onChange={setMap} />
              <div className="flex gap-1" role="group" aria-label={tr("Sensitivity")}>
                {(["low", "medium", "high"] as const).map((k) => (
                  <button key={k} className="btn btn-sm" title={tr("Show the loudest {0} dB", RANGE[k])} onClick={() => setLevels({ hi: auto.hi, lo: Math.max(-160, auto.hi - RANGE[k]) })}>
                    {k === "low" ? tr("Low") : k === "medium" ? tr("Mid") : tr("High")}
                  </button>
                ))}
              </div>
              <Slider label={tr("From")} value={lo} min={-160} max={-10} step={5} unit={tr(" dB")} onChange={(v) => setLevels({ lo: Math.min(v, hi - 5), hi })} />
              <Slider label={tr("To")} value={hi} min={-100} max={0} step={5} unit={tr(" dB")} onChange={(v) => setLevels({ lo: Math.min(lo, v - 5), hi: v })} />
            </Group>
            <Group two label={tr("Picture")}>
              <Toggle on={st.clean} title={tr("Remove steady background noise from the picture. The sound stays the same")} onChange={(clean) => patch({ clean })}>{tr("Clean")}</Toggle>
              <Toggle on={st.sharpen} title={tr("Make thin steady lines stand out")} onChange={(sharpen) => patch({ sharpen })}>{tr("Sharpen")}</Toggle>
              <Toggle on={st.hires} title={tr("Twice the pixels and 95 % overlap. Slower")} onChange={(hires) => patch({ hires })}>{tr("Hi-res")}</Toggle>
              <Toggle on={grid} title={tr("Grid lines (G)")} onChange={setGrid}>{tr("Grid")}</Toggle>
            </Group>
          </>
        )}
        {tab === "analyse" && (
          <>
            <Group label={selection ? tr("Runs on the selected time") : tr("Runs on the whole sound. Select a part to narrow it down")}>
              {Object.entries(schema.analyses).filter(([k]) => k !== "enf_compare").map(([k, l]) => (
                <button key={k} className="btn btn-sm" disabled={k in running} onClick={() => void analyse(k)}>
                  {k in running && <Loader2 className="h-3.5 w-3.5 animate-spin" />} {l}
                </button>
              ))}
            </Group>
            <Group label={tr("50 or 60 Hz depends on the country")}>
              <Pick label={tr("Mains hum")} value={mains} options={[{ v: 0, l: tr("Find it") }, { v: 50, l: tr("50 Hz") }, { v: 60, l: tr("60 Hz") }]} onChange={setMains} />
              <button className="btn btn-sm" onClick={() => setWorld(true)}><Globe className="h-3.5 w-3.5" />{tr(" World map")}</button>
              {world && <MainsMap hz={mains === 50 || mains === 60 ? mains : null} onClose={() => setWorld(false)} />}
            </Group>
          </>
        )}
        {tab === "edit" && (
          <>
            <Group label={tr("Works on a copy. The original file never changes")}>
              <EditForm key={selection ? `${selection.f0}-${selection.f1}` : "none"} ops={schema.edits} selection={selection} busy={editing} onApply={(s) => void apply([...history.steps, s])} />
            </Group>
            <Group label={tr("Applied, in order")}>
              {history.steps.length ? (
                history.steps.map((s, i) => (
                  <span key={i} className="chip h-7 bg-raised text-fg" data-testid="edit-step">
                    {describe(s, schema)}
                    <button className="ms-1 text-muted hover:text-fg" disabled={editing} aria-label={tr("Remove {0}", describe(s, schema))} onClick={() => void apply(history.steps.filter((_, j) => j !== i))}>×</button>
                  </span>
                ))
              ) : (
                <span className="text-[12px] text-muted">{tr("None. This is the original.")}</span>
              )}
              {history.steps.length > 0 && <button className="btn btn-sm" disabled={editing} onClick={() => void apply([])}>{tr("Back to original")}</button>}
            </Group>
          </>
        )}
        {tab === "compare" && (
          <>
            <Group label={tr("Second recording")}>
              <Pick label={tr("B")} width="w-56" value={bId ?? 0} options={[{ v: 0, l: others.length ? tr("Pick a recording") : tr("No other recording") }, ...others.map((i) => ({ v: i.id, l: i.name }))]} onChange={(v) => { setB(v || null); setMode(v ? (mode === "off" ? "both" : mode) : "off"); setListen("A"); }} />
              <label className="flex items-center gap-1.5 text-[12px] text-muted" title={tr("Which moment of B lines up with 0:00 of A")}>
                {tr("B starts at")}
                <input className="input h-7 w-20 tabular-nums" inputMode="decimal" value={offsetText} onChange={(e) => setOffset(e.target.value)} />s
              </label>
            </Group>
            <Group label={tr("Show")}>
              {([["both", tr("A above B")], ["difference", tr("Difference")], ["overlay", tr("Overlay")], ["off", tr("Only A")]] as const).map(([k, l]) => (
                <button key={k} className={`btn btn-sm ${mode === k ? "border-accent/60 bg-accent/15 text-accent" : ""}`} aria-pressed={mode === k} disabled={bId === null} onClick={() => setMode(k)}>{l}</button>
              ))}
            </Group>
            <Group label={tr("Waveforms under the picture, on the same time axis")}>
              <Pick label={tr("Add track")} width="w-56" value={0} options={[{ v: 0, l: tr("Pick a recording") }, ...others.filter((i) => !tracks.includes(i.id)).map((i) => ({ v: i.id, l: i.name }))]} onChange={(v) => v && setTracks((t) => [...t, v])} />
            </Group>
          </>
        )}
        {tab === "export" && (
          <>
            <Group label={tr("This view, with axes and drawings")}>
              <button className="btn btn-sm" disabled={!!saving} onClick={() => void save("png", async () => [await post<Exported>(`/api/audio/${id}/export/png`, viewIn())])}>{saving === "png" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr(" Picture (PNG)")}</button>
            </Group>
            <Group label={tr("{0}, 24-bit{1}", sound.recipe.length ? tr("With your edits") : tr("Unedited"), selection ? tr(", selected time only") : "")}>
              <button className="btn btn-sm" disabled={!!saving} onClick={() => void save("wav", async () => [await post<Exported>(`/api/audio/${id}/export/wav`, { recipe: sound.recipe, t0: selection?.t0, t1: selection?.t1 })])}>{saving === "wav" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr(" Sound (WAV)")}</button>
            </Group>
            <Group label={tr("File facts, this view and {0}", plural(inReport.length, "result"))}>
              <button className="btn btn-sm btn-primary" disabled={!!saving} onClick={() => void save("report", async () => (await post<{ files: Exported[] }>(`/api/audio/${id}/report`, { results: inReport, view: viewIn() })).files)}>{saving === "report" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr(" Report (PDF and Markdown)")}</button>
            </Group>
          </>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="flex w-11 shrink-0 flex-col items-center gap-1 border-e border-line bg-panel py-2" role="toolbar" aria-label={tr("Drawing tools")} aria-orientation="vertical">
          {TOOLS.map(({ tool: k, label, key, icon: Icon }) => (
            <button key={k} aria-pressed={tool === k} aria-label={label} title={`${label} (${key.toUpperCase()})`} onClick={() => setTool(k)} className={`grid h-8 w-8 place-items-center rounded-md ${tool === k ? "bg-accent/15 text-accent" : "text-muted hover:bg-raised hover:text-fg"}`}>
              <Icon className="h-4 w-4" />
            </button>
          ))}
          <div className="my-1 h-px w-6 bg-line" />
          {INKS.map((c) => (
            <button key={c} aria-label={tr("Ink {0}", c)} aria-pressed={ink === c} title={tr("Ink colour")} onClick={() => setInk(c)} className="grid h-6 w-6 place-items-center">
              <span className={`h-3.5 w-3.5 rounded-full ${ink === c ? "outline-2 outline-offset-2 outline-accent" : ""}`} style={{ background: c }} />
            </button>
          ))}
        </div>

        <div className="relative flex min-w-0 flex-1 flex-col">
          <Overview {...wave} onRange={(t0, t1) => setView((v) => ({ ...v, t0, t1 }))} />
          <WaveLane {...wave} onSeek={player.seek} />
          {err ? (
            <ErrorState error={err} onRetry={() => void reload().then(() => Promise.all([spec.refetch(), comparing ? b.retry() : null, comparing ? specB.refetch() : null]))} />
          ) : (
            <Plot
              {...shared}
              testId="spectrogram"
              picture={picture}
              matrix={m ?? null}
              title={title}
              tool={tool}
              color={ink}
              annotations={marks.data}
              selection={selection}
              marks={overlay.marks}
              lines={overlay.lines}
              onSize={onSize}
              onSelect={setSelection}
              onSeek={player.seek}
              onDraw={(shape, points) => (shape === "note" ? setNote(points[0]) : void addMark(shape, points))}
              onErase={(a) => void erase(a)}
            />
          )}
          {!err && comparing && mode === "both" && (
            <Plot {...shared} testId="spectrogram-b" picture={pictureB} matrix={matrixB} title={b.jobId ? tr("B: preparing…") : `B: ${bName}`} selection={selection} onSelect={setSelection} onSeek={player.seek} />
          )}
          {tracks.map((t) => {
            const it = items.find((i) => i.id === t);
            return it && <TrackLane key={t} item={it} view={view} width={size.w} onOpen={() => onOpen(t)} onRemove={() => setTracks((x) => x.filter((y) => y !== t))} />;
          })}
          {editJob && (
            <div className="absolute inset-x-0 bottom-0 border-t border-line bg-panel/95 px-4 pb-3">
              <JobProgress jobId={editJob} />
            </div>
          )}
        </div>

        <div className="flex w-[86px] shrink-0 gap-1.5 border-s border-line bg-panel pt-3 ps-2">
          <div className="w-[50px] shrink-0">
            <ColourScale lut={lut} lo={lo} hi={hi} />
          </div>
          <LevelMeter {...wave} />
        </div>

        {sideOpen && (
          <aside className="flex w-[330px] shrink-0 flex-col border-s border-line" data-testid="audio-side">
            <div className="flex shrink-0 border-b border-line px-1" role="tablist" aria-label={tr("Side panel")}>
              {([["results", tr("Results"), results.data?.length], ["spectrum", tr("Spectrum"), 0], ["marks", tr("Drawings"), marks.data?.length], ["info", tr("File"), 0], ["exports", tr("Saved"), files.length]] as [SideTab, string, number | undefined][]).map(([k, l, n]) => (
                <button key={k} role="tab" aria-selected={side === k} onClick={() => setSide(k)} className={`-mb-px border-b-2 px-2 py-2 text-[12.5px] whitespace-nowrap ${side === k ? "border-accent text-accent" : "border-transparent text-muted hover:text-fg"}`}>
                  {l}
                  {n ? <span className="ms-1 text-xs tabular-nums opacity-80">{n}</span> : null}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3 pb-14">
              {side === "results" && (
                <div className="space-y-3">
                  {Object.entries(running).map(([k, job]) => (
                    <div key={k} className="panel px-3 pt-3 pb-3 text-[12.5px]">
                      <b>{schema.analyses[k]}</b>
                      {job && <JobProgress jobId={job} />}
                    </div>
                  ))}
                  {results.error && <ErrorState error={results.error} onRetry={() => void results.refetch()} />}
                  {results.data?.map((r) => (
                    <ResultCard key={r.id} r={r} evidenceId={id} shown={shownId === r.id} onShow={drawable(r) ? () => setShown(shownId === r.id ? null : r.id) : null} inReport={!left.has(r.id)} onReport={(v) => setLeft((s) => { const n = new Set(s); if (v) n.delete(r.id); else n.add(r.id); return n; })} onSeek={jump} onExported={exported} />
                  ))}
                  {results.data?.length === 0 && Object.keys(running).length === 0 && (
                    <div className="text-[12.5px] text-muted">
                      <p>{tr("Nothing measured yet.")}</p>
                      <button className="btn btn-sm mt-3" onClick={() => setTab("analyse")}>{tr("Show the analyses")}</button>
                    </div>
                  )}
                </div>
              )}
              {side === "spectrum" && <SpectrumPanel id={id} sound={sound} channel={channel} settings={st} selection={selection} onExported={exported} />}
              {side === "marks" && <MarksPanel id={id} list={marks.data ?? []} onGo={(a) => jump(a.t_start)} />}
              {side === "info" && <InfoPanel item={item} sound={sound} />}
              {side === "exports" && <ExportsPanel list={files} />}
            </div>
          </aside>
        )}
      </div>

      <PlayerBar src={src} duration={sound.duration} selection={selection} loop={loop} onLoop={setLoop} rate={rate} onRate={setRate} listen={listen} onListen={comparing && b.sound ? setListen : null} onClearSelection={() => setSelection(null)} onZoomSelection={zoomToSelection} toggle={player.toggle} stop={player.stop} />

      {note && (
        <NoteModal
          onClose={() => setNote(null)}
          onSave={(text) => {
            void addMark("note", [note], text);
            setNote(null);
          }}
        />
      )}
    </div>
  );
}

const NO_STEPS: Step[] = [];
const Dot = ({ c }: { c: string }): ReactNode => <span className="mx-1 inline-block h-2 w-2 rounded-full" style={{ background: c }} />;

const drawable = (r: Result) => r.result.found && ["harmonics", "resampling", "edits", "enf"].includes(r.kind);

function overlayOf(r: Result | undefined): { marks?: { t: number; label: string }[]; lines?: { f: number; label: string }[] } {
  if (!r || !drawable(r)) return {};
  if (r.kind === "edits") return { marks: r.result.candidates.map((c: { t: number; confidence: string }) => ({ t: c.t, label: `${c.t.toFixed(2)} s, ${c.confidence}` })) };
  if (r.kind === "resampling") return { lines: [{ f: r.result.cutoff_hz, label: tr("ends at {0} kHz", (r.result.cutoff_hz / 1000).toFixed(2)) }] };
  if (r.kind === "enf") return { lines: r.result.harmonics.filter((h: { share: number }) => h.share >= 0.2).map((h: { freq: number }) => ({ f: h.freq, label: tr("Mains hum {0} Hz", h.freq) })) };
  return { lines: r.result.partials.map((p: { n: number; freq: number }) => ({ f: p.freq, label: tr("{0}: {1} Hz", p.n, p.freq.toFixed(1)) })) };
}

function NoteModal({ onClose, onSave }: { onClose: () => void; onSave: (text: string) => void }) {
  const [text, setText] = useState("");
  return (
    <Modal title={tr("Add a note")} onClose={onClose} width={420}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) onSave(text.trim());
        }}
      >
        <input className="input" autoFocus maxLength={200} value={text} onChange={(e) => setText(e.target.value)} aria-label={tr("Note")} placeholder={tr("Describe what you hear")} />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
          <button className="btn btn-primary" disabled={!text.trim()}>{tr("Add note")}</button>
        </div>
      </form>
    </Modal>
  );
}
