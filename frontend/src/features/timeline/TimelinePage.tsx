import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, CalendarPlus, Clock, Download, EyeOff, FileUp, Images, Key, Loader2, Maximize2, MessageSquarePlus, Pencil, RotateCcw, ScanEye, Trash2, X,
} from "lucide-react";
import { SendToBoard } from "@/features/board/send";
import { Modal } from "@/components/Modal";
import { api, get, post } from "@/lib/api";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { toast, useUi } from "@/lib/stores";
import { errorMessage, formatBytes, plural } from "@/lib/format";
import { formatTime } from "@/lib/time";
import { EventDialog } from "./EventDialog";
import { EmptyState, ErrorState, Field, Loading } from "@/components/ui";
import { AccountFilter } from "@/features/library/LibraryPage";
import { DAY, HOUR, spanLabel } from "./scale";
import { CANVAS_H, setLowLanes, TimelineCanvas, type TimelineHandle } from "./TimelineCanvas";
import { prepare, type Mode, type TimelineData, type TimelineItem } from "./types";
import { caseUrl } from "@/lib/caseSwitch";
import { tr, tx } from "@/lib/i18n";

const PRESETS: [string, number][] = [["1 h", HOUR], ["12 h", 12 * HOUR], ["24 h", DAY], ["7 d", 7 * DAY]];

function loadMode(): Mode {
  try {
    return localStorage.getItem("trace.timelineMode") === "post" ? "post" : "capture";
  } catch {
    return "capture";
  }
}

const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");

const lowWindow = window.matchMedia("(max-height: 849px)");
const onLowWindow = (cb: () => void) => {
  lowWindow.addEventListener("change", cb);
  return () => lowWindow.removeEventListener("change", cb);
};

export function TimelinePage() {
  const low = useSyncExternalStore(onLowWindow, () => lowWindow.matches);
  setLowLanes(low);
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
      toast.success(tr("{0} hidden from the timeline", plural(r.hidden.length, "item")), tr("The files are not changed. Use “Show hidden” to bring them back."));
      setSelected(new Set());
      refresh();
    },
    onError: (e) => toast.error(tr("Could not remove"), errorMessage(e)),
  });
  const restore = useMutation({
    mutationFn: () => api<{ restored: string[] }>("/api/timeline/hide", { method: "DELETE" }),
    onSuccess: (r) => {
      toast.success(tr("{0} shown again", plural(r.restored.length, "item")));
      refresh();
    },
  });
  const delEvents = useMutation({
    mutationFn: async (ids: number[]) => {
      for (const id of ids) await api(`/api/timeline/events/${id}`, { method: "DELETE" });
      return ids.length;
    },
    onSuccess: (n) => {
      toast.success(tr("{0} deleted", plural(n, "event")));
      setSelected(new Set());
      refresh();
    },
    onError: (e) => toast.error(tr("Could not delete"), errorMessage(e)),
  });

  const exportAs = async (format: "csv" | "json" | "png") => {
    try {
      let r;
      if (format === "png") {
        const v = canvas.current!.view();
        const header = [
          tr("{0} — timeline", c?.name ?? tr("Trace")),
          tr("{0} items · view {1} → {2} · placed by {3} time{4}", prepared.length, formatTime(iso(v.start), zone), formatTime(iso(v.end), zone), mode === "capture" ? tr("capture") : tr("post"), until !== null ? tr(" · until {0}", formatTime(iso(until), zone)) : ""),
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
      toast.success(tr("Exported {0}", r.name), tr("Saved in the exports folder · SHA-256 {0}…", r.sha256.slice(0, 12)));
    } catch (e) {
      toast.error(tr("Export failed"), errorMessage(e));
    }
  };

  const selEvents = sel.filter((p) => p.item.lane === "external");
  const selHideable = sel.filter((p) => p.item.lane !== "external");
  const firstMedia = sel.find((p) => p.item.evidence_id && p.item.lane === "capture");

  return (
    <div className="flex flex-col">
      {/* header */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-6 pt-4 pb-3">
        <div className="min-w-0">
          <h1 className="title text-[34px]">{tr("Timeline")}</h1>
          <div className="mt-0.5 text-xs text-muted" data-testid="timeline-range">
            {lo !== null && hi !== null ? (
              <>
                {tx("{0} items · from {1} to {2}, span {3}", prepared.length.toLocaleString("en-US"), <span className="mono text-fg">{formatTime(iso(lo), zone)}</span>, <span className="mono text-fg">{formatTime(iso(hi), zone)}</span>, spanLabel(hi - lo))}
              </>
            ) : tr("No timed items")}
          </div>
        </div>
        <div className="flex-1" />
        <div className="flex rounded-md border border-line-strong p-0.5 text-xs" role="radiogroup" aria-label={tr("Show media by")}>
          {(["capture", "post"] as const).map((m) => (
            <button key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={`rounded px-2.5 py-1 ${mode === m ? "bg-raised text-accent" : "text-muted hover:text-fg"}`}>
              {m === "capture" ? tr("By time taken") : tr("By time posted")}
            </button>
          ))}
        </div>
        <AccountFilter value={account} onChange={setAccount} />
        <div className="flex items-center gap-1" role="group" aria-label={tr("Export")}>
          <Download className="h-3.5 w-3.5 text-faint" />
          {(["png", "csv", "json"] as const).map((f) => <button key={f} className="btn btn-sm" disabled={!prepared.length} onClick={() => void exportAs(f)}>{f.toUpperCase()}</button>)}
        </div>
      </div>

      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-6 py-2" role="toolbar" aria-label={tr("Timeline tools")}>
        <button className="btn btn-sm" onClick={() => setDialog({ kind: "event" })}><CalendarPlus className="h-3.5 w-3.5" />{tr(" New event")}</button>
        <button className="btn btn-sm" onClick={() => setDialog({ kind: "csv" })}><FileUp className="h-3.5 w-3.5" />{tr(" Import events")}</button>
        <Link className="btn btn-sm" to="/collect?tab=manual"><MessageSquarePlus className="h-3.5 w-3.5" />{tr(" Post")}</Link>
        <span className="mx-1 h-5 w-px bg-line" />
        <button className="btn btn-sm" disabled={selEvents.length !== 1} onClick={() => setDialog({ kind: "event", edit: selEvents[0].item })} title={tr("Rename or edit the selected event")}><Pencil className="h-3.5 w-3.5" />{tr(" Rename")}</button>
        <button className="btn btn-sm" disabled={!selEvents.length || delEvents.isPending} onClick={() => delEvents.mutate(selEvents.map((p) => p.item.event_id!))} title={tr("Delete the selected events")}><Trash2 className="h-3.5 w-3.5" />{tr(" Delete")}</button>
        <ShowInLibrary id={firstMedia?.item.evidence_id ?? null} />
        <button className="btn btn-sm" disabled={!selHideable.length || hide.isPending} onClick={() => hide.mutate(selHideable.map((p) => p.item.key))} title={tr("Remove the selected media / posts from the timeline (the files are not changed)")}><EyeOff className="h-3.5 w-3.5" />{tr(" Hide")}</button>
        {(data?.counts.hidden ?? 0) > 0 && <button className="btn btn-sm btn-ghost" onClick={() => restore.mutate()}><RotateCcw className="h-3.5 w-3.5" />{tx(" Show hidden ({0})", data!.counts.hidden)}</button>}
        <button className="btn btn-sm btn-ghost" disabled={!selected.size && until === null} onClick={() => { setSelected(new Set()); setUntil(null); }}><X className="h-3.5 w-3.5" />{tr(" Clear")}</button>
        <span className="mx-1 h-5 w-px bg-line" />
        {PRESETS.map(([l, ms]) => <button key={l} className="btn btn-sm btn-ghost" onClick={() => canvas.current?.zoomTo(ms)}>{l}</button>)}
        <button className="btn btn-sm btn-ghost" onClick={() => canvas.current?.fit()}><Maximize2 className="h-3.5 w-3.5" />{tr(" Fit")}</button>
        <button className={`btn btn-sm ${until !== null ? "text-warn" : ""}`} onClick={() => {
          if (until !== null) return setUntil(null);
          const v = canvas.current!.view();
          setUntil(v.start + (v.end - v.start) * 0.75);
        }} title={tr("A line you can drag. Everything after it is dimmed and left out of CSV and JSON exports")}>
          <Clock className="h-3.5 w-3.5" /> {until !== null ? tr("Remove end line") : tr("End line")}
        </button>
        <span className="flex-1" />
        <button className={`btn btn-sm btn-ghost ${legend ? "text-accent" : ""}`} onClick={() => setLegend(!legend)} aria-pressed={legend}><Key className="h-3.5 w-3.5" />{tr(" Legend")}</button>
      </div>

      {legend && <Legend />}
      {(data?.counts.flagged ?? 0) > 0 && (
        <div className="flex items-center gap-2 border-b border-danger/30 bg-danger/10 px-6 py-1.5 text-xs text-danger" data-testid="timeline-flags">
          <AlertTriangle className="h-3.5 w-3.5" />{tx(" {0} taken after posting (red), which cannot be right. Check the times.", plural(data!.counts.flagged, "item"))}
        </div>
      )}
      {until !== null && (
        <div className="border-b border-warn/30 bg-warn/10 px-6 py-1.5 text-xs text-warn" data-testid="timeline-until">
          {tx("Until {0}: {1} of {2} items before the end line. Later items are dimmed and left out of CSV / JSON exports.", formatTime(iso(until), zone), beforeUntil.toLocaleString("en-US"), prepared.length.toLocaleString("en-US"))}
        </div>
      )}
      {exported && (
        <div className="flex items-center gap-3 border-b border-line bg-panel-2 px-6 py-1.5 text-xs" data-testid="timeline-exported">
          <span>{tx("Exported {0} · {1} · SHA-256 {2}", <span className="mono">{exported.name}</span>, formatBytes(exported.size), <span className="mono text-faint">{exported.sha256}</span>)}</span>
          <span className="flex-1" />
          <a className="btn btn-sm" href={`${exported.url}?download=true`}>{tr("Download")}</a>
          <button className="text-faint hover:text-fg" onClick={() => setExported(null)} aria-label={tr("Dismiss")}><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {/* body */}
      <div className="flex items-start">
        <div className="min-w-0 flex-1 p-4">
          {query.isLoading ? <Loading /> : query.error ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : !prepared.length ? (
            <EmptyState
              icon={<Clock className="h-8 w-8" />}
              title={account ? tr("Nothing timed for this account") : tr("Nothing on the timeline yet")}
              body={tr("Photos and videos appear here when they have a date. You can also add your own events or import them from a CSV file.")}
              action={<div className="flex gap-2"><Link className="btn btn-primary" to="/collect">{tr("Import files")}</Link><button className="btn" onClick={() => setDialog({ kind: "event" })}>{tr("New event")}</button></div>}
            />
          ) : (
            <div className="panel overflow-hidden" style={{ minHeight: CANVAS_H }}>
              <TimelineCanvas
                low={low}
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
            <div className="mt-2 flex flex-wrap gap-x-4 text-xs text-faint">
              <span>{tx("{0} media · {1} posts · {2} events", data!.counts.capture, data!.counts.post, data!.counts.external)}</span>
              {data!.counts.weak > 0 && <span className="text-warn">{tx("{0} with uncertain times (dashed)", data!.counts.weak)}</span>}
              {data!.counts.no_time > 0 && <span>{tx("{0} media without any time are not shown", data!.counts.no_time)}</span>}
              {view && <span className="mono">{tx("view {0} → {1}", formatTime(iso(view.start), zone, { seconds: false }), formatTime(iso(view.end), zone, { seconds: false }))}</span>}
              <span className="ms-auto">{tr("Drag to pan · wheel to zoom · Ctrl+click to select several · drag the overview bar to jump")}</span>
            </div>
          )}
        </div>
        {sel.length > 0 && (
          <aside className="sticky top-0 max-h-[calc(100vh-44px)] w-[340px] shrink-0 overflow-y-auto border-s border-line bg-panel p-4" data-testid="timeline-panel">
            {single ? <ItemPanel p={single.item} placed={single.t} fallback={single.fallback} mode={mode} onEdit={() => setDialog({ kind: "event", edit: single.item })} onFocus={() => canvas.current?.centerOn(single.t)} /> : (
              <div className="space-y-2 text-[13px]">
                <div className="font-medium">{tx("{0} items selected", sel.length)}</div>
                <div className="text-xs text-muted">{tx("{0} media / posts · {1} events", selHideable.length, selEvents.length)}</div>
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
    <button className="btn btn-sm" disabled={id === null} onClick={() => { navigate("/library"); open(id); }} title={tr("Open the selected media in the Library")}>
      <Images className="h-3.5 w-3.5" />{tr(" In library")}
    </button>
  );
}

function Legend() {
  const row = "flex items-center gap-2";
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2 border-b border-line bg-panel-2 px-6 py-2.5 text-xs text-muted" data-testid="timeline-legend">
      <span className={row}><span className="h-4 w-4 rounded border-2 border-blue" />{tr(" Image")}</span>
      <span className={row}><span className="h-4 w-4 rounded border-2 border-accent" />{tr(" Video")}</span>
      <span className={row}><span className="h-4 w-4 rounded border-2 border-warn" />{tr(" Audio")}</span>
      <span className={row}><span className="h-4 w-4 rounded border-2 border-dashed border-muted" />{tr(" Uncertain time (date of the file)")}</span>
      <span className={row}><span className="h-4 w-4 rounded border-2 border-danger" />{tr(" Taken after posting (cannot be right)")}</span>
      <span className={row}><span className="h-3 w-6 rounded-sm border-s-2 border-fg bg-raised" />{tr(" Post (T = has text)")}</span>
      <span className={row}><span className="h-3 w-6 rounded-sm border-s-[3px] border-[#a855f7] bg-[#a855f733]" />{tr(" Event")}</span>
      <span className={row}><span className="h-3 w-6 rounded-sm border border-dashed border-[#64748b]" />{tr(" Note")}</span>
      <span className={row}><span className="h-px w-6 bg-line-strong" />{tr(" Same photo: taken and posted")}</span>
      <span className={row}>{tx("{0} Items at the same time", <span className="rounded-full bg-raised px-1.5 text-[11px] text-fg">2</span>)}</span>
      <span className={row}>{tx("{0} More items here, zoom in", <span className="rounded-full bg-accent px-1.5 text-[11px] text-bg">+3</span>)}</span>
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
          {p.has_thumb ? <img src={caseUrl(`/api/evidence/${p.evidence_id}/thumb`)} alt="" className="max-h-56 w-full object-contain" /> : <div className="py-10 text-center text-xs text-faint">{tx("{0} — no preview", p.kind)}</div>}
        </button>
      )}
      <div>
        <div className="text-xs text-faint">{p.lane === "capture" ? tr("Media · {0}", p.kind) : p.lane === "post" ? tr("Post · {0}", p.kind) : p.kind === "note" ? tr("Note") : tr("Event")}</div>
        <div className="mt-0.5 font-medium break-words" dir="auto">{p.lane === "post" ? (p.text || p.title || tr("(no text)")) : p.title}</div>
        {p.lane === "external" && p.text && <p className="mt-1 text-xs whitespace-pre-wrap text-muted" dir="auto">{p.text}</p>}
      </div>
      <dl className="grid grid-cols-[92px_1fr] gap-x-2 gap-y-1.5 text-xs">
        <dt className="text-muted">{tr("Placed at")}</dt>
        <dd className="mono">{formatTime(new Date(placed).toISOString(), zone)}{fallback && <div className="font-sans text-warn">{tx("no {0} time — placed at the {1} time", mode, mode === "capture" ? tr("post") : tr("capture"))}</div>}</dd>
        {p.lane === "capture" && <><dt className="text-muted">{tr("Taken")}</dt><dd className="mono">{formatTime(p.time_utc, zone)}</dd></>}
        {p.lane === "capture" && <><dt className="text-muted">{tr("Posted")}</dt><dd className="mono">{p.post_time_utc ? formatTime(p.post_time_utc, zone) : "—"}</dd></>}
        {p.time_end_utc && <><dt className="text-muted">{tr("Ends")}</dt><dd className="mono">{formatTime(p.time_end_utc, zone)}</dd></>}
        <dt className="text-muted">{tr("Time source")}</dt>
        <dd className={p.weak ? "text-warn" : "text-muted"}>{p.time_source || "—"}{p.weak && tr(" — weak")}</dd>
        {gap != null && (
          <>
            <dt className="text-muted">{tr("Gap")}</dt>
            <dd className={gap < 0 ? "font-medium text-danger" : ""}>{gap < 0 ? tr("taken {0} after posting", spanLabel(-gap * 1000)) : tr("posted {0} after it was taken", spanLabel(gap * 1000))}</dd>
          </>
        )}
        {p.account && <><dt className="text-muted">{tr("Account")}</dt><dd>@{p.account.handle}</dd></>}
        {p.hashtags && p.hashtags.length > 0 && <><dt className="text-muted">{tr("Hashtags")}</dt><dd className="text-accent">{p.hashtags.map((h) => `#${h}`).join(" ")}</dd></>}
        {p.sha256 && <><dt className="text-muted">{tr("SHA-256")}</dt><dd className="mono break-all text-[11px] text-faint">{p.sha256}</dd></>}
      </dl>
      {p.flag_note && <div className="flex gap-2 rounded-md border border-danger/40 bg-danger/10 p-2.5 text-xs text-danger"><AlertTriangle className="h-4 w-4 shrink-0" />{p.flag_note}</div>}
      <div className="flex flex-wrap gap-1.5">
        <button className="btn btn-sm" onClick={onFocus}>{tr("Centre")}</button>
        {p.evidence_id && (p.kind === "image" || p.kind === "video") && <button className="btn btn-sm" onClick={() => openViewer({ id: p.evidence_id! })}><ScanEye className="h-3.5 w-3.5" />{tr(" Open in viewer")}</button>}
        {p.evidence_id && <button className="btn btn-sm" onClick={() => openEv(p.evidence_id!)}>{tr("Open file")}</button>}
        {p.lane === "post" && p.post_id && <button className="btn btn-sm" onClick={() => openPost(p.post_id!)}>{tr("Open post")}</button>}
        {p.lane === "capture" && p.post_key && <button className="btn btn-sm" onClick={() => openPost(Number(p.post_key!.split(":")[1]))}>{tr("Open post")}</button>}
        {p.evidence_id ? <SendToBoard type="media" refId={p.evidence_id} /> : p.lane === "post" && p.post_id && <SendToBoard type="post" refId={p.post_id} />}
        {p.lane === "external" && <button className="btn btn-sm" onClick={onEdit}><Pencil className="h-3.5 w-3.5" />{tr(" Edit")}</button>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- dialogs

function CsvDialog({ caseTz, onClose, onSaved }: { caseTz: string; onClose: () => void; onSaved: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [tz, setTz] = useState(caseTz);
  const run = useMutation({
    mutationFn: async () => post<{ imported: number; sha256: string }>("/api/timeline/events/import", { csv: await file!.text(), filename: file!.name, tz }),
    onSuccess: (r) => {
      toast.success(tr("Imported {0} events", r.imported.toLocaleString("en-US")), tr("SHA-256 of the CSV: {0}…", r.sha256.slice(0, 16)));
      onSaved();
      onClose();
    },
  });
  return (
    <Modal title={tr("Import events from CSV")} onClose={onClose}>
      <div className="space-y-3 text-[13px]">
        <p className="text-muted">
          {tx("One event per row. Columns: {0}, {1} (required), and optionally {2}, {3}, {4}, {5} (external / note), {6}. A time with its own offset ({7} or {8}) keeps it; otherwise the row's timezone or the one below is used. If any row is invalid, nothing is imported.", <span className="mono text-fg">time</span>, <span className="mono text-fg">title</span>, <span className="mono">end_time</span>, <span className="mono">description</span>, <span className="mono">timezone</span>, <span className="mono">kind</span>, <span className="mono">color</span>, <span className="mono">+03:00</span>, <span className="mono">Z</span>)}
        </p>
        <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="events-csv-input" className="block text-xs" />
        <Field label={tr("Timezone for times without one")}><input className="input" value={tz} onChange={(e) => setTz(e.target.value)} aria-label={tr("CSV timezone")} /></Field>
        {run.error && <div className="rounded-md border border-danger/40 bg-danger/10 p-2.5 text-xs text-danger" data-testid="csv-error">{errorMessage(run.error)}</div>}
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <button className="btn btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
          <button className="btn btn-primary" disabled={!file || run.isPending} onClick={() => run.mutate()}>{run.isPending && <Loader2 className="h-4 w-4 animate-spin" />}{tr(" Import")}</button>
        </div>
      </div>
    </Modal>
  );
}
