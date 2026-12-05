import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, CalendarPlus, Clock, Download, EyeOff, FileUp, Images, Key, Loader2, Maximize2, MessageSquarePlus, Pencil, RotateCcw, ScanEye, Trash2, X,
} from "lucide-react";
import { api, get, post, type CaseInfo } from "@/lib/api";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { toast, useUi } from "@/lib/stores";
import { errorMessage, formatBytes } from "@/lib/format";
import { formatTime, offsetLabel, type TzMode, localTimeZone } from "@/lib/time";
import { EmptyState, ErrorState, Field, Loading } from "@/components/ui";
import { AccountFilter } from "@/features/library/LibraryPage";
import { DAY, HOUR, spanLabel, wall } from "./scale";
import { CANVAS_H, TimelineCanvas, type TimelineHandle } from "./TimelineCanvas";
import { prepare, type Mode, type TimelineData, type TimelineItem } from "./types";

const PRESETS: [string, number][] = [["1 h", HOUR], ["12 h", 12 * HOUR], ["24 h", DAY], ["7 d", 7 * DAY]];

function loadMode(): Mode {
  try {
    return localStorage.getItem("trace.timelineMode") === "post" ? "post" : "capture";
  } catch {
    return "capture";
  }
}

const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");

export function TimelinePage() {
  const qc = useQueryClient();
  const zone = useDisplayZone();
  const { data: c } = useCurrentCase();
  const [params, setParams] = useSearchParams();
  const account = params.get("account") ?? "";
  const [mode, setModeState] = useState<Mode>(loadMode);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [until, setUntil] = useState<number | null>(null);
  const [legend, setLegend] = useState(false);
  const [dialog, setDialog] = useState<null | { kind: "event"; edit?: TimelineItem } | { kind: "csv" }>(null);
  const [exported, setExported] = useState<{ name: string; sha256: string; size: number; url: string } | null>(null);
  const [view, setView] = useState<{ start: number; end: number } | null>(null);
  const canvas = useRef<TimelineHandle>(null);

  const query = useQuery({
    queryKey: ["timeline", account],
    queryFn: () => get<TimelineData>(`/api/timeline${account ? `?account_id=${account}` : ""}`),
  });
  const data = query.data;
  const prepared = useMemo(() => prepare(data?.items ?? [], mode), [data, mode]);
  const byKey = useMemo(() => new Map(prepared.map((p) => [p.item.key, p])), [prepared]);
  const sel = [...selected].map((k) => byKey.get(k)).filter((p) => p !== undefined);
  const single = sel.length === 1 ? sel[0] : null;

  // forget selected keys that are gone after a refetch
  useEffect(() => {
    setSelected((s) => {
      const next = new Set([...s].filter((k) => byKey.has(k)));
      return next.size === s.size ? s : next;
    });
  }, [byKey]);

  const setMode = (m: Mode) => {
    setModeState(m);
    try {
      localStorage.setItem("trace.timelineMode", m);
    } catch {
      /* private mode */
    }
  };
  const setAccount = (a: string) => {
    const next = new URLSearchParams(params);
    if (a) next.set("account", a);
    else next.delete("account");
    setParams(next, { replace: true });
  };
  const refresh = () => void qc.invalidateQueries({ queryKey: ["timeline"] });

  // the full extent: placed times plus the other end of every capture ↔ post pair and event end times
  const [lo, hi] = useMemo(() => {
    if (!prepared.length) return [null, null];
    let a = Infinity;
    let b = -Infinity;
    for (const p of prepared) for (const t of [p.t, p.tEnd, p.capture, p.post]) if (t != null) { a = Math.min(a, t); b = Math.max(b, t); }
    return [a, b];
  }, [prepared]);
  const beforeUntil = until === null ? prepared.length : prepared.filter((p) => p.t <= until).length;

  const hide = useMutation({
    mutationFn: (keys: string[]) => post<{ hidden: string[] }>("/api/timeline/hide", { keys }),
    onSuccess: (r) => {
      toast.success(`Removed ${r.hidden.length} item(s) from the timeline`, "The evidence is untouched; use “Restore removed” to bring them back.");
      setSelected(new Set());
      refresh();
    },
    onError: (e) => toast.error("Could not remove", errorMessage(e)),
  });
  const restore = useMutation({
    mutationFn: () => api<{ restored: string[] }>("/api/timeline/hide", { method: "DELETE" }),
    onSuccess: (r) => {
      toast.success(`Restored ${r.restored.length} item(s)`);
      refresh();
    },
  });
  const delEvents = useMutation({
    mutationFn: async (ids: number[]) => {
      for (const id of ids) await api(`/api/timeline/events/${id}`, { method: "DELETE" });
      return ids.length;
    },
    onSuccess: (n) => {
      toast.success(`Deleted ${n} event(s)`);
      setSelected(new Set());
      refresh();
    },
    onError: (e) => toast.error("Could not delete", errorMessage(e)),
  });

  const exportAs = async (format: "csv" | "json" | "png") => {
    try {
      let r;
      if (format === "png") {
        const v = canvas.current!.view();
        const header = [
          `${c?.name ?? "Case"} — timeline`,
          `${prepared.length} items · view ${formatTime(iso(v.start), zone)} → ${formatTime(iso(v.end), zone)} · placed by ${mode === "capture" ? "capture" : "post"} time${until !== null ? ` · until ${formatTime(iso(until), zone)}` : ""}`,
        ];
        r = await post<{ name: string; sha256: string; size: number; url: string }>("/api/timeline/export/png", {
          png_base64: canvas.current!.toPNG(header), mode, view_start: iso(v.start), view_end: iso(v.end), timezone: zone,
        });
      } else {
        r = await post<{ name: string; sha256: string; size: number; url: string }>("/api/timeline/export", {
          format, mode, account_id: account ? Number(account) : null, until: until !== null ? iso(until) : null,
        });
      }
      setExported(r);
      toast.success(`Exported ${r.name}`, `Saved in the case's exports folder · SHA-256 ${r.sha256.slice(0, 12)}…`);
    } catch (e) {
      toast.error("Export failed", errorMessage(e));
    }
  };

  const selEvents = sel.filter((p) => p.item.lane === "external");
  const selHideable = sel.filter((p) => p.item.lane !== "external");
  const firstMedia = sel.find((p) => p.item.evidence_id && p.item.lane === "capture");

  return (
    <div className="flex flex-col">
      {/* header */}
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2 border-b border-line px-6 pt-4 pb-3">
        <div className="min-w-0">
          <h1 className="text-[19px] font-semibold tracking-tight">Timeline</h1>
          <div className="mt-0.5 text-xs text-muted" data-testid="timeline-range">
            {lo !== null && hi !== null ? (
              <>
                {prepared.length.toLocaleString("en-US")} items · from <span className="mono text-fg">{formatTime(iso(lo), zone)}</span> to{" "}
                <span className="mono text-fg">{formatTime(iso(hi), zone)}</span>, span {spanLabel(hi - lo)}
              </>
            ) : "No timed items"}
          </div>
        </div>
        <div className="flex-1" />
        <ZoneSelect caseInfo={c} />
        <div className="flex rounded-md border border-line-strong p-0.5 text-xs" role="radiogroup" aria-label="Place media by">
          {(["capture", "post"] as const).map((m) => (
            <button key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={`rounded px-2.5 py-1 ${mode === m ? "bg-raised text-accent" : "text-muted hover:text-fg"}`}>
              By {m} time
            </button>
          ))}
        </div>
        <AccountFilter value={account} onChange={setAccount} />
      </div>

      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-6 py-2" role="toolbar" aria-label="Timeline tools">
        <button className="btn btn-sm" onClick={() => setDialog({ kind: "event" })}><CalendarPlus className="h-3.5 w-3.5" /> New event</button>
        <button className="btn btn-sm" onClick={() => setDialog({ kind: "csv" })}><FileUp className="h-3.5 w-3.5" /> Import events</button>
        <Link className="btn btn-sm" to="/collect?tab=manual"><MessageSquarePlus className="h-3.5 w-3.5" /> Post</Link>
        <span className="mx-1 h-5 w-px bg-line" />
        <button className="btn btn-sm" disabled={selEvents.length !== 1} onClick={() => setDialog({ kind: "event", edit: selEvents[0].item })} title="Rename or edit the selected event"><Pencil className="h-3.5 w-3.5" /> Rename</button>
        <button className="btn btn-sm" disabled={!selEvents.length || delEvents.isPending} onClick={() => delEvents.mutate(selEvents.map((p) => p.item.event_id!))} title="Delete the selected events"><Trash2 className="h-3.5 w-3.5" /> Delete</button>
        <ShowInLibrary id={firstMedia?.item.evidence_id ?? null} />
        <button className="btn btn-sm" disabled={!selHideable.length || hide.isPending} onClick={() => hide.mutate(selHideable.map((p) => p.item.key))} title="Remove the selected media / posts from the timeline (the evidence is not changed)"><EyeOff className="h-3.5 w-3.5" /> Remove selected</button>
        {(data?.counts.hidden ?? 0) > 0 && <button className="btn btn-sm btn-ghost" onClick={() => restore.mutate()}><RotateCcw className="h-3.5 w-3.5" /> Restore removed ({data!.counts.hidden})</button>}
        <button className="btn btn-sm btn-ghost" disabled={!selected.size && until === null} onClick={() => { setSelected(new Set()); setUntil(null); }}><X className="h-3.5 w-3.5" /> Clear</button>
        <span className="mx-1 h-5 w-px bg-line" />
        {PRESETS.map(([l, ms]) => <button key={l} className="btn btn-sm btn-ghost" onClick={() => canvas.current?.zoomTo(ms)}>{l}</button>)}
        <button className="btn btn-sm btn-ghost" onClick={() => canvas.current?.fit()}><Maximize2 className="h-3.5 w-3.5" /> Fit</button>
        <button className={`btn btn-sm ${until !== null ? "text-warn" : ""}`} onClick={() => {
          if (until !== null) return setUntil(null);
          const v = canvas.current!.view();
          setUntil(v.start + (v.end - v.start) * 0.75);
        }} title="A marker you can drag: everything after it is dimmed and left out of CSV/JSON exports">
          <Clock className="h-3.5 w-3.5" /> {until !== null ? "Remove until marker" : "Until marker"}
        </button>
        <span className="flex-1" />
        <button className={`btn btn-sm btn-ghost ${legend ? "text-accent" : ""}`} onClick={() => setLegend(!legend)} aria-pressed={legend}><Key className="h-3.5 w-3.5" /> Legend</button>
        <div className="flex items-center gap-1" role="group" aria-label="Export">
          <Download className="h-3.5 w-3.5 text-faint" />
          {(["png", "csv", "json"] as const).map((f) => <button key={f} className="btn btn-sm" disabled={!prepared.length} onClick={() => void exportAs(f)}>{f.toUpperCase()}</button>)}
        </div>
      </div>

      {legend && <Legend />}
      {(data?.counts.flagged ?? 0) > 0 && (
        <div className="flex items-center gap-2 border-b border-danger/30 bg-danger/10 px-6 py-1.5 text-xs text-danger" data-testid="timeline-flags">
          <AlertTriangle className="h-3.5 w-3.5" /> {data!.counts.flagged} item(s) captured after they were posted — impossible as recorded (red). Check their time sources.
        </div>
      )}
      {until !== null && (
        <div className="border-b border-warn/30 bg-warn/10 px-6 py-1.5 text-xs text-warn" data-testid="timeline-until">
          Until {formatTime(iso(until), zone)}: {beforeUntil.toLocaleString("en-US")} of {prepared.length.toLocaleString("en-US")} items before the marker. Later items are dimmed and left out of CSV / JSON exports.
        </div>
      )}
      {exported && (
        <div className="flex items-center gap-3 border-b border-line bg-panel-2 px-6 py-1.5 text-xs" data-testid="timeline-exported">
          <span>Exported <span className="mono">{exported.name}</span> · {formatBytes(exported.size)} · SHA-256 <span className="mono text-faint">{exported.sha256}</span></span>
          <span className="flex-1" />
          <a className="btn btn-sm" href={`${exported.url}?download=true`}>Download</a>
          <button className="text-faint hover:text-fg" onClick={() => setExported(null)} aria-label="Dismiss"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {/* body */}
      <div className="flex items-start">
        <div className="min-w-0 flex-1 p-4">
          {query.isLoading ? <Loading /> : query.error ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : !prepared.length ? (
            <EmptyState
              icon={<Clock className="h-8 w-8" />}
              title={account ? "Nothing timed for this account" : "Nothing on the timeline yet"}
              body="Media appear once the metadata analysis has found their capture time; posts need a posted time. You can also add external events or import them from a CSV."
              action={<div className="flex gap-2"><Link className="btn btn-primary" to="/collect">Collect evidence</Link><button className="btn" onClick={() => setDialog({ kind: "event" })}>New event</button></div>}
            />
          ) : (
            <div className="panel overflow-hidden" style={{ minHeight: CANVAS_H }}>
              <TimelineCanvas
                ref={canvas}
                items={prepared}
                mode={mode}
                zone={zone}
                selected={selected}
                until={until}
                onUntil={setUntil}
                onView={setView}
                onSelect={(keys, additive) => setSelected((s) => {
                  if (!additive) return new Set(keys);
                  const n = new Set(s);
                  keys.forEach((k) => (n.has(k) ? n.delete(k) : n.add(k)));
                  return n;
                })}
              />
            </div>
          )}
          {prepared.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-x-4 text-[11px] text-faint">
              <span>{data!.counts.capture} media · {data!.counts.post} posts · {data!.counts.external} events</span>
              {data!.counts.weak > 0 && <span className="text-warn">{data!.counts.weak} with weak times (dashed)</span>}
              {data!.counts.no_time > 0 && <span>{data!.counts.no_time} media without any time are not shown</span>}
              {view && <span className="mono">view {formatTime(iso(view.start), zone, { seconds: false })} → {formatTime(iso(view.end), zone, { seconds: false })}</span>}
              <span className="ml-auto">Drag to pan · wheel to zoom · Ctrl+click to select several · drag the overview bar to jump</span>
            </div>
          )}
        </div>
        {sel.length > 0 && (
          <aside className="sticky top-0 max-h-screen w-[340px] shrink-0 overflow-y-auto border-l border-line bg-panel p-4" data-testid="timeline-panel">
            {single ? <ItemPanel p={single.item} placed={single.t} fallback={single.fallback} mode={mode} onEdit={() => setDialog({ kind: "event", edit: single.item })} onFocus={() => canvas.current?.centerOn(single.t)} /> : (
              <div className="space-y-2 text-[13px]">
                <div className="font-medium">{sel.length} items selected</div>
                <div className="text-xs text-muted">{selHideable.length} media / posts · {selEvents.length} events</div>
                <ul className="space-y-1 text-xs">{sel.slice(0, 30).map((p) => <li key={p.item.key} className="truncate"><span className="mono text-faint">{formatTime(iso(p.t), zone, { seconds: false })}</span> {p.item.title || p.item.text}</li>)}</ul>
              </div>
            )}
          </aside>
        )}
      </div>

      {dialog?.kind === "event" && <EventDialog edit={dialog.edit} caseTz={c?.timezone_default ?? "UTC"} onClose={() => setDialog(null)} onSaved={refresh} />}
      {dialog?.kind === "csv" && <CsvDialog caseTz={c?.timezone_default ?? "UTC"} onClose={() => setDialog(null)} onSaved={refresh} />}
    </div>
  );
}

function ShowInLibrary({ id }: { id: number | null }) {
  const navigate = useNavigate();
  const open = useUi((s) => s.setOpenEvidence);
  return (
    <button className="btn btn-sm" disabled={id === null} onClick={() => { navigate("/library"); open(id); }} title="Open the selected media in the Library">
      <Images className="h-3.5 w-3.5" /> Show in library
    </button>
  );
}

function ZoneSelect({ caseInfo }: { caseInfo: CaseInfo | null | undefined }) {
  const mode = useUi((s) => s.tzMode);
  const setMode = useUi((s) => s.setTzMode);
  const now = new Date();
  const opts: { m: TzMode; label: string; zone: string }[] = [
    { m: "utc", label: "UTC", zone: "UTC" },
    { m: "case", label: "Case", zone: caseInfo?.timezone_default || "UTC" },
    { m: "local", label: "PC", zone: localTimeZone() },
  ];
  return (
    <div className="flex rounded-md border border-line-strong p-0.5 text-xs" role="radiogroup" aria-label="Timeline timezone">
      {opts.map((o) => (
        <button key={o.m} role="radio" aria-checked={mode === o.m} onClick={() => setMode(o.m)} title={o.zone} className={`rounded px-2.5 py-1 ${mode === o.m ? "bg-raised text-accent" : "text-muted hover:text-fg"}`}>
          {o.label} <span className="text-faint">{offsetLabel(now, o.zone)}</span>
        </button>
      ))}
    </div>
  );
}

function Legend() {
  const row = "flex items-center gap-2";
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2 border-b border-line bg-panel-2 px-6 py-2.5 text-xs text-muted" data-testid="timeline-legend">
      <span className={row}><span className="h-4 w-4 rounded border-2 border-accent" /> Image</span>
      <span className={row}><span className="h-4 w-4 rounded border-2 border-blue" /> Video</span>
      <span className={row}><span className="h-4 w-4 rounded border-2 border-warn" /> Audio</span>
      <span className={row}><span className="h-4 w-4 rounded border-2 border-dashed border-muted" /> Weak time (file modified date) or placed at the other time</span>
      <span className={row}><span className="h-4 w-4 rounded border-2 border-danger" /> Captured after posting (impossible)</span>
      <span className={row}><span className="h-3 w-6 rounded-sm border-l-2 border-fg bg-raised" /> Post (T = has text)</span>
      <span className={row}><span className="h-3 w-6 rounded-sm border-l-[3px] border-[#a855f7] bg-[#a855f733]" /> External event</span>
      <span className={row}><span className="h-3 w-6 rounded-sm border border-dashed border-[#64748b]" /> Note</span>
      <span className={row}><span className="h-px w-6 bg-line-strong" /> Capture ↔ post connector</span>
      <span className={row}><span className="rounded-full bg-raised px-1.5 text-[10px] text-fg">2</span> Position in a stack</span>
      <span className={row}><span className="rounded-full bg-accent px-1.5 text-[10px] text-bg">+3</span> More items here — zoom in</span>
    </div>
  );
}

function ItemPanel({ p, placed, fallback, mode, onEdit, onFocus }: { p: TimelineItem; placed: number; fallback: boolean; mode: Mode; onEdit: () => void; onFocus: () => void }) {
  const zone = useDisplayZone();
  const openEv = useUi((s) => s.setOpenEvidence);
  const openViewer = useUi((s) => s.openViewer);
  const openPost = useUi((s) => s.setOpenPost);
  const gap = p.gap_seconds;
  return (
    <div className="space-y-4 text-[13px]">
      {p.lane === "capture" && p.evidence_id && (
        <button className="block w-full overflow-hidden rounded-md border border-line bg-raised" onClick={() => openEv(p.evidence_id!)}>
          {p.has_thumb ? <img src={`/api/evidence/${p.evidence_id}/thumb`} alt="" className="max-h-56 w-full object-contain" /> : <div className="py-10 text-center text-xs text-faint">{p.kind} — no preview</div>}
        </button>
      )}
      <div>
        <div className="text-[11px] tracking-wide text-faint uppercase">{p.lane === "capture" ? `Media · ${p.kind}` : p.lane === "post" ? `Post · ${p.kind}` : p.kind === "note" ? "Note" : "External event"}</div>
        <div className="mt-0.5 font-medium break-words" dir="auto">{p.lane === "post" ? (p.text || p.title || "(no text)") : p.title}</div>
        {p.lane === "external" && p.text && <p className="mt-1 text-xs whitespace-pre-wrap text-muted" dir="auto">{p.text}</p>}
      </div>
      <dl className="grid grid-cols-[92px_1fr] gap-x-2 gap-y-1.5 text-xs">
        <dt className="text-muted">Placed at</dt>
        <dd className="mono">{formatTime(new Date(placed).toISOString(), zone)}{fallback && <div className="font-sans text-warn">no {mode} time — placed at the {mode === "capture" ? "post" : "capture"} time</div>}</dd>
        {p.lane === "capture" && <><dt className="text-muted">Captured</dt><dd className="mono">{formatTime(p.time_utc, zone)}</dd></>}
        {p.lane === "capture" && <><dt className="text-muted">Posted</dt><dd className="mono">{p.post_time_utc ? formatTime(p.post_time_utc, zone) : "—"}</dd></>}
        {p.time_end_utc && <><dt className="text-muted">Ends</dt><dd className="mono">{formatTime(p.time_end_utc, zone)}</dd></>}
        <dt className="text-muted">Time source</dt>
        <dd className={p.weak ? "text-warn" : "text-muted"}>{p.time_source || "—"}{p.weak && " — weak"}</dd>
        {gap != null && (
          <>
            <dt className="text-muted">Gap</dt>
            <dd className={gap < 0 ? "font-medium text-danger" : ""}>{gap < 0 ? `captured ${spanLabel(-gap * 1000)} after posting` : `posted ${spanLabel(gap * 1000)} after capture`}</dd>
          </>
        )}
        {p.account && <><dt className="text-muted">Account</dt><dd>@{p.account.handle}</dd></>}
        {p.hashtags && p.hashtags.length > 0 && <><dt className="text-muted">Hashtags</dt><dd className="text-accent">{p.hashtags.map((h) => `#${h}`).join(" ")}</dd></>}
        {p.sha256 && <><dt className="text-muted">SHA-256</dt><dd className="mono break-all text-[10px] text-faint">{p.sha256}</dd></>}
      </dl>
      {p.flag_note && <div className="flex gap-2 rounded-md border border-danger/40 bg-danger/10 p-2.5 text-xs text-danger"><AlertTriangle className="h-4 w-4 shrink-0" />{p.flag_note}</div>}
      <div className="flex flex-wrap gap-1.5">
        <button className="btn btn-sm" onClick={onFocus}>Centre</button>
        {p.evidence_id && (p.kind === "image" || p.kind === "video") && <button className="btn btn-sm" onClick={() => openViewer({ id: p.evidence_id! })}><ScanEye className="h-3.5 w-3.5" /> Open in viewer</button>}
        {p.evidence_id && <button className="btn btn-sm" onClick={() => openEv(p.evidence_id!)}>Open evidence</button>}
        {p.lane === "post" && p.post_id && <button className="btn btn-sm" onClick={() => openPost(p.post_id!)}>Open post</button>}
        {p.lane === "capture" && p.post_key && <button className="btn btn-sm" onClick={() => openPost(Number(p.post_key!.split(":")[1]))}>Open post</button>}
        {p.lane === "external" && <button className="btn btn-sm" onClick={onEdit}><Pencil className="h-3.5 w-3.5" /> Edit</button>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- dialogs

function toLocalInput(isoUtc: string | null | undefined, zone: string): string {
  if (!isoUtc) return "";
  const w = wall(Date.parse(isoUtc), zone);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${w.y}-${p(w.mo + 1)}-${p(w.d)}T${p(w.h)}:${p(w.mi)}`;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[min(560px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-line-strong bg-panel p-5 shadow-2xl" aria-describedby={undefined}>
          <div className="mb-4 flex items-center">
            <Dialog.Title className="flex-1 text-[15px] font-semibold">{title}</Dialog.Title>
            <Dialog.Close className="text-faint hover:text-fg" aria-label="Close"><X className="h-4 w-4" /></Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function EventDialog({ edit, caseTz, onClose, onSaved }: { edit?: TimelineItem; caseTz: string; onClose: () => void; onSaved: () => void }) {
  const { data: zones } = useQuery({ queryKey: ["timezones"], queryFn: () => get<string[]>("/api/cases/timezones"), staleTime: Infinity });
  const [f, setF] = useState({
    kind: edit?.kind ?? "external",
    title: edit?.title ?? "",
    description: edit?.text ?? "",
    start: toLocalInput(edit?.time_utc, caseTz),
    end: toLocalInput(edit?.time_end_utc, caseTz),
    tz: caseTz,
    color: edit?.color ?? "",
  });
  const tzOk = !zones || zones.includes(f.tz);
  const save = useMutation({
    mutationFn: () => {
      const body = { title: f.title, description: f.description, time_local: f.start, end_local: f.end || null, tz: f.tz, color: f.color };
      return edit ? api(`/api/timeline/events/${edit.event_id}`, { method: "PATCH", json: body }) : post("/api/timeline/events", { ...body, kind: f.kind });
    },
    onSuccess: () => {
      toast.success(edit ? "Event updated" : "Event added");
      onSaved();
      onClose();
    },
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={edit ? "Edit event" : "New event"} onClose={onClose}>
      <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }} data-testid="event-form">
        {!edit && (
          <div className="flex rounded-md border border-line-strong p-0.5 text-xs" role="radiogroup" aria-label="Event kind">
            {[["external", "External event"], ["note", "Note"]].map(([k, l]) => (
              <button type="button" key={k} role="radio" aria-checked={f.kind === k} onClick={() => setF({ ...f, kind: k })} className={`flex-1 rounded px-2 py-1 ${f.kind === k ? "bg-raised text-accent" : "text-muted"}`}>{l}</button>
            ))}
          </div>
        )}
        <Field label="Title *"><input className="input" value={f.title} onChange={set("title")} aria-label="Event title" autoFocus /></Field>
        <Field label="Description"><textarea className="input h-auto min-h-[60px] py-2" value={f.description} onChange={set("description")} aria-label="Event description" dir="auto" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts *"><input type="datetime-local" className="input" value={f.start} onChange={set("start")} aria-label="Event start" /></Field>
          <Field label="Ends (optional)"><input type="datetime-local" className="input" value={f.end} onChange={set("end")} aria-label="Event end" /></Field>
        </div>
        <Field label="…in this timezone" hint={tzOk ? "Stored as UTC; what you typed is kept with the timezone." : "Unknown timezone"}>
          <input className={`input ${tzOk ? "" : "border-danger"}`} list="tz-list-event" value={f.tz} onChange={set("tz")} aria-label="Event timezone" />
          <datalist id="tz-list-event">{zones?.map((z) => <option key={z} value={z} />)}</datalist>
        </Field>
        <Field label="Colour">
          <div className="flex gap-1.5">
            {["", "#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#ec4899"].map((col) => (
              <button type="button" key={col || "default"} onClick={() => setF({ ...f, color: col })} aria-label={col ? `Colour ${col}` : "Default colour"} aria-pressed={f.color === col}
                className={`h-6 w-6 rounded-full border-2 ${f.color === col ? "border-fg" : "border-transparent"}`} style={{ background: col || (f.kind === "note" ? "#64748b" : "#a855f7") }} />
            ))}
          </div>
        </Field>
        {save.error && <div className="text-xs text-danger">{errorMessage(save.error)}</div>}
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!f.title.trim() || !f.start || !tzOk || save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 animate-spin" />} {edit ? "Save" : "Add event"}</button>
        </div>
      </form>
    </Modal>
  );
}

function CsvDialog({ caseTz, onClose, onSaved }: { caseTz: string; onClose: () => void; onSaved: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [tz, setTz] = useState(caseTz);
  const run = useMutation({
    mutationFn: async () => post<{ imported: number; sha256: string }>("/api/timeline/events/import", { csv: await file!.text(), filename: file!.name, tz }),
    onSuccess: (r) => {
      toast.success(`Imported ${r.imported.toLocaleString("en-US")} events`, `SHA-256 of the CSV: ${r.sha256.slice(0, 16)}…`);
      onSaved();
      onClose();
    },
  });
  return (
    <Modal title="Import events from CSV" onClose={onClose}>
      <div className="space-y-3 text-[13px]">
        <p className="text-muted">
          One event per row. Columns: <span className="mono text-fg">time</span>, <span className="mono text-fg">title</span> (required), and optionally{" "}
          <span className="mono">end_time</span>, <span className="mono">description</span>, <span className="mono">timezone</span>, <span className="mono">kind</span> (external / note), <span className="mono">color</span>.
          A time with its own offset (<span className="mono">+03:00</span> or <span className="mono">Z</span>) keeps it; otherwise the row's timezone or the one below is used. If any row is invalid, nothing is imported.
        </p>
        <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="events-csv-input" className="block text-xs" />
        <Field label="Timezone for times without one"><input className="input" value={tz} onChange={(e) => setTz(e.target.value)} aria-label="CSV timezone" /></Field>
        {run.error && <div className="rounded-md border border-danger/40 bg-danger/10 p-2.5 text-xs text-danger" data-testid="csv-error">{errorMessage(run.error)}</div>}
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!file || run.isPending} onClick={() => run.mutate()}>{run.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Import</button>
        </div>
      </div>
    </Modal>
  );
}
