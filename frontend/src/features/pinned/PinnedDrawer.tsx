import { useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ArrowDown, ArrowUp, ChevronDown, Clock, FileText, FolderPlus, GripVertical, Loader2, Mountain, Network, PinOff, Satellite, Sun, Trash2, X } from "lucide-react";
import { KindIcon } from "@/components/evidence";
import { ErrorState, Loading } from "@/components/ui";
import { api, patch, post, put } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage } from "@/lib/format";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { toast, useUi } from "@/lib/stores";
import { formatTime } from "@/lib/time";
import { boardPin, layoutOf, mapAddress, matching, movePin, moveSection, openPin, refreshPins, stepPin, TYPE_NAME, typeOf, usePins, type Layout, type Pinned, type PinnedItem, type PinSection, pinTitle } from "./pins";
import { tr, tx } from "@/lib/i18n";

const MIME = "application/x-trace-pin";

/** What you want at hand, next to every screen. It stays open while you work, until you close it. */
export function PinnedDrawer() {
  const open = useUi((s) => s.pinned);
  const { data: current } = useCurrentCase();
  if (!open || !current) return null;
  return <Drawer key={current.path} casePath={current.path} />;
}

function Drawer({ casePath }: { casePath: string }) {
  const close = () => useUi.getState().setPinned(false);
  const setReport = useUi((s) => s.setReport);
  const qc = useQueryClient();
  const { data, error, refetch } = usePins();
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [more, setMore] = useState<number | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const [naming, setNaming] = useState(false);
  const types = useMemo(() => [...new Set(data?.pins.map(typeOf))].sort((a, b) => (TYPE_NAME[a] ?? a).localeCompare(TYPE_NAME[b] ?? b)), [data]);
  const shown = useMemo(() => new Set(matching(data?.pins ?? [], q, types.includes(type) ? type : "").map((p) => p.id)), [data, q, type, types]);
  const filtered = !!data && shown.size < data.pins.length;

  const latest = useRef(0);
  const sending = useRef<Promise<unknown>>(Promise.resolve());
  /** Shows the new order at once; the server answers with the order it stored. */
  const arrange = async (change: (l: Layout) => Layout) => {
    await qc.cancelQueries({ queryKey: ["pins"] });
    const before = qc.getQueryData<Pinned>(["pins"]); // read after the wait: a quick second click builds on the first
    if (!before) return;
    const layout = change(layoutOf(before));
    const mine = ++latest.current;
    const pin = new Map(before.pins.map((p) => [p.id, p]));
    const section = new Map(before.sections.map((s) => [s.id, s]));
    qc.setQueryData<Pinned>(["pins"], {
      sections: layout.flatMap((l) => (l.section_id === null ? [] : [section.get(l.section_id)!])),
      pins: layout.flatMap((l) => l.pins.map((id) => ({ ...pin.get(id)!, section_id: l.section_id }))),
    });
    const send = sending.current.then(() => put<Pinned>("/api/pins/order", { layout })); // one after another
    sending.current = send.catch(() => undefined);
    try {
      const stored = await send;
      if (mine === latest.current) qc.setQueryData(["pins"], stored);
    } catch (e) {
      toast.error(tr("The order could not be saved"), errorMessage(e));
      await refreshPins(qc);
    }
  };
  const guard = async (what: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast.error(what, errorMessage(e));
    }
    await refreshPins(qc);
  };
  const drop = (e: DragEvent, section: number | null, before: number | null) => {
    const id = Number(e.dataTransfer.getData(MIME));
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    setDragged(null);
    void arrange((l) => movePin(l, id, section, before));
  };

  const rows = (section: number | null) => {
    const pins = data!.pins.filter((p) => p.section_id === section && shown.has(p.id));
    return (
      <ul className="space-y-px">
        {pins.map((p) => (
          <li key={p.id} draggable data-testid="pinned-item" onDragStart={(e) => { e.dataTransfer.setData(MIME, String(p.id)); e.dataTransfer.effectAllowed = "move"; setDragged(p.id); }} onDragEnd={() => setDragged(null)}
            className={dragged === p.id ? "opacity-40" : ""}>
            <DropLine onDrop={(e) => drop(e, section, p.id)}>
              <Row pin={p} open={more === p.id} casePath={casePath} onToggle={() => setMore(more === p.id ? null : p.id)} onStep={(by) => void arrange((l) => stepPin(l, p.id, by))}
                onNote={(note) => guard(tr("The note could not be saved"), () => patch(`/api/pins/${p.id}`, { note }))} onRemove={() => guard(tr("Could not unpin"), () => api(`/api/pins/${p.id}`, { method: "DELETE" }))} />
            </DropLine>
          </li>
        ))}
        {!pins.length && section !== null && !filtered && <li className="mx-4 rounded-md border border-dashed border-line-strong px-3 py-3 text-xs text-muted">{tr("Drag something here")}</li>}
      </ul>
    );
  };

  return (
    <aside className="flex w-[384px] max-w-full shrink-0 flex-col border-e border-line-strong bg-panel max-[1279px]:absolute max-[1279px]:inset-y-0 max-[1279px]:start-0 max-[1279px]:z-[35] max-[1279px]:shadow-[18px_0_40px_rgb(0_0_0/0.45)]" aria-label={tr("Pinned")} data-testid="pinned"
      onKeyDown={(e) => e.key === "Escape" && !e.defaultPrevented && !(e.target as Element).matches("input, textarea") && close()}>
      <header className="shrink-0 border-b border-line px-4 pt-4 pb-3">
        <div className="flex items-center gap-2">
          <h2 className="title flex-1 text-[34px]">{tr("Pinned")}</h2>
          <button className="btn btn-sm btn-primary" onClick={() => setReport(true)}><FileText className="h-3.5 w-3.5" />{tr(" Make a report")}</button>
          <button className="btn btn-ghost btn-sm" onClick={close} aria-label={tr("Close pinned")}><X className="h-4 w-4" /></button>
        </div>
        {!!data?.pins.length && (
          <div className="mt-3 flex gap-2">
            <input className="input min-w-0 flex-1" type="search" placeholder={tr("Search pinned")} aria-label={tr("Search pinned")} value={q} onChange={(e) => setQ(e.target.value)} />
            {types.length > 1 && (
              <select className="input w-36" aria-label={tr("Show")} value={types.includes(type) ? type : ""} onChange={(e) => setType(e.target.value)}>
                <option value="">{tr("Everything")}</option>
                {types.map((t) => <option key={t} value={t}>{TYPE_NAME[t] ?? t}</option>)}
              </select>
            )}
          </div>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : !data ? <Loading /> : (
          <>
            {!data.pins.length && !data.sections.length && (
              <div className="px-4 pt-8">
                <p className="title text-[27px] text-balance">{tr("Nothing pinned yet")}</p>
                <p className="mt-3 text-[13.5px] leading-relaxed text-muted">{tx("Press {0} on a file, a video frame, a post or a place to keep it here. You can make a report from your pinned items.", <b className="text-fg">{tr("Pin")}</b>)}</p>
              </div>
            )}
            {filtered && !shown.size && <p className="px-4 pt-6 text-[13px] text-muted">{tr("Nothing pinned fits this search.")}</p>}
            <div className="pt-2" onDragOver={(e) => e.dataTransfer.types.includes(MIME) && e.preventDefault()} onDrop={(e) => drop(e, null, null)}>{rows(null)}</div>
            {data.sections.map((s, i) => (
              <section key={s.id} className="mt-4" aria-label={s.name} onDragOver={(e) => e.dataTransfer.types.includes(MIME) && e.preventDefault()} onDrop={(e) => drop(e, s.id, null)} data-testid="pinned-section">
                <SectionHead s={s} first={i === 0} last={i === data.sections.length - 1} onStep={(by) => void arrange((l) => moveSection(l, s.id, by))}
                  onEdit={(v) => guard(tr("The section could not be saved"), () => patch(`/api/pins/sections/${s.id}`, v))} onDelete={() => guard(tr("The section could not be deleted"), () => api(`/api/pins/sections/${s.id}`, { method: "DELETE" }))} />
                {rows(s.id)}
              </section>
            ))}
            <div className="px-4 pt-5">
              {naming ? (
                <form className="flex gap-2" onSubmit={(e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get("name")).trim();
                  if (!name) return setNaming(false);
                  void guard(tr("The section could not be added"), () => post("/api/pins/sections", { name })).then(() => setNaming(false));
                }}>
                  <input name="name" className="input min-w-0 flex-1" autoFocus maxLength={200} placeholder={tr("Name of the section")} aria-label={tr("Name of the section")} onKeyDown={(e) => e.key === "Escape" && setNaming(false)} />
                  <button className="btn">{tr("Add")}</button>
                </form>
              ) : <button className="btn btn-sm" onClick={() => setNaming(true)}><FolderPlus className="h-3.5 w-3.5" />{tr(" New section")}</button>}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

/** In a narrow window the list lies over the screen, so it steps aside for what was just opened. */
const uncover = () => window.innerWidth < 1280 && useUi.getState().setPinned(false);

/** A line above the row shows where a dragged pin would land. */
function DropLine({ onDrop, children }: { onDrop: (e: DragEvent) => void; children: ReactNode }) {
  const [over, setOver] = useState(false);
  return (
    <div className={`border-t-2 ${over ? "border-accent" : "border-transparent"}`} onDragOver={(e) => { if (e.dataTransfer.types.includes(MIME)) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={(e) => { setOver(false); onDrop(e); }}>
      {children}
    </div>
  );
}

function SectionHead({ s, first, last, onStep, onEdit, onDelete }: { s: PinSection; first: boolean; last: boolean; onStep: (by: -1 | 1) => void; onEdit: (v: { name?: string; text?: string }) => void; onDelete: () => void }) {
  const [edit, setEdit] = useState(false);
  return (
    <div className="px-4 pb-1.5">
      <div className="flex items-center gap-0.5">
        <input key={s.name} className="title -ms-1.5 min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-1 text-[21px] outline-none hover:border-line-strong focus:border-accent/70" defaultValue={s.name} maxLength={200} aria-label={tr("Name of the section")}
          onBlur={(e) => { const name = e.target.value.trim(); if (!name) e.target.value = s.name; else if (name !== s.name) onEdit({ name }); }} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        <button className="btn btn-ghost btn-sm" onClick={() => onStep(-1)} disabled={first} aria-label={tr("Move section {0} up", s.name)} title={tr("Move up")}><ArrowUp className="h-3.5 w-3.5" /></button>
        <button className="btn btn-ghost btn-sm" onClick={() => onStep(1)} disabled={last} aria-label={tr("Move section {0} down", s.name)} title={tr("Move down")}><ArrowDown className="h-3.5 w-3.5" /></button>
        <button className="btn btn-ghost btn-sm" onClick={onDelete} aria-label={tr("Delete section {0}", s.name)} title={tr("Delete this section. Its items stay pinned.")}><Trash2 className="h-3.5 w-3.5" /></button>
      </div>
      {edit || s.text ? (
        <Note key={s.text} label={tr("Text of the section")} value={s.text} placeholder={tr("Text for the report")} focus={edit && !s.text} onSave={(text) => { onEdit({ text }); setEdit(false); }} />
      ) : <button className="text-xs text-faint hover:text-fg" onClick={() => setEdit(true)}>{tr("Write a text for the report")}</button>}
    </div>
  );
}

function Note({ label, value, placeholder, focus, onSave }: { label: string; value: string; placeholder: string; focus?: boolean; onSave: (v: string) => void }) {
  return <textarea className="input h-auto min-h-[58px] py-1.5 leading-snug" dir="auto" autoFocus={focus} aria-label={label} placeholder={placeholder} defaultValue={value} maxLength={5000} rows={Math.min(8, value.split("\n").length + 1)} onBlur={(e) => e.target.value.trim() !== value && onSave(e.target.value.trim())} />;
}

function Row({ pin: p, open, casePath, onToggle, onStep, onNote, onRemove }: { pin: PinnedItem; open: boolean; casePath: string; onToggle: () => void; onStep: (by: -1 | 1) => void; onNote: (v: string) => void; onRemove: () => void }) {
  const navigate = useNavigate();
  const zone = useDisplayZone();
  const [busy, setBusy] = useState(false);
  const where = mapAddress(p);
  const go = () => {
    openPin(p, navigate);
    uncover();
  };
  const toBoard = async () => {
    setBusy(true);
    try {
      await boardPin(p, casePath);
      toast.success(tr("Added to the board"));
    } catch (e) {
      toast.error(tr("Could not add to the board"), errorMessage(e));
    }
    setBusy(false);
  };
  return (
    <div className={`px-2 ${open ? "bg-panel-2 pb-3" : "hover:bg-panel-2"}`}>
      <div className="flex items-center gap-1">
        <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-line-strong" aria-hidden />
        <button className="flex min-w-0 flex-1 items-center gap-3 rounded-md py-1.5 text-start focus-visible:-outline-offset-2" onClick={go} disabled={p.gone} title={p.gone ? tr("This item was deleted") : tr("Open {0}", pinTitle(p))}>
          <span className="grid h-12 w-16 shrink-0 place-items-center overflow-hidden rounded bg-well text-muted">
            {p.thumb && !p.gone ? <img src={caseUrl(p.thumb)} alt="" draggable={false} loading="lazy" className="h-full w-full object-cover" /> : <PinIcon pin={p} />}
          </span>
          <span className="min-w-0 flex-1">
            <span className={`line-clamp-2 text-[13.5px] leading-snug font-medium break-words ${p.gone ? "text-faint line-through" : ""}`} dir="auto">{pinTitle(p)}</span>
            <span className="block truncate text-xs text-muted">{p.gone ? tr("Deleted") : p.note || p.detail || (p.time_utc ? formatTime(p.time_utc, zone) : "")}</span>
          </span>
        </button>
        <button className="btn btn-ghost btn-sm" aria-expanded={open} aria-label={tr("More for {0}", pinTitle(p))} title={tr("Note, order and where to send it")} onClick={onToggle}><ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} /></button>
        <button className="btn btn-ghost btn-sm" aria-label={tr("Unpin {0}", pinTitle(p))} title={tr("Unpin")} onClick={onRemove}><PinOff className="h-3.5 w-3.5" /></button>
      </div>
      {open && (
        <div className="mt-1 space-y-2 pe-1 ps-5">
          <Note key={p.note} label={tr("Note")} value={p.note} placeholder={tr("Note, also shown in the report")} onSave={onNote} />
          <div className="flex flex-wrap gap-1.5">
            {!p.gone && (
              <>
                <button className="btn btn-sm" onClick={() => void toBoard()} disabled={busy}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Network className="h-3.5 w-3.5" />}{tr(" To board")}</button>
                <button className="btn btn-sm" title={tr("Add an event with this")} onClick={() => useUi.getState().setEvent({ title: pinTitle(p).slice(0, 200), description: p.note, time_utc: p.time_utc, evidence_id: p.kind === "evidence" ? p.ref_id : p.evidence_id ?? null, post_id: p.kind === "post" ? p.ref_id : null })}><Clock className="h-3.5 w-3.5" />{tr(" To timeline")}</button>
                {where && p.kind !== "place" && <button className="btn btn-sm" onClick={() => { navigate(where); uncover(); }}><Satellite className="h-3.5 w-3.5" />{tr(" To map")}</button>}
              </>
            )}
            <button className="btn btn-sm" onClick={() => onStep(-1)} aria-label={tr("Move {0} up", pinTitle(p))}><ArrowUp className="h-3.5 w-3.5" />{tr(" Up")}</button>
            <button className="btn btn-sm" onClick={() => onStep(1)} aria-label={tr("Move {0} down", pinTitle(p))}><ArrowDown className="h-3.5 w-3.5" />{tr(" Down")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function PinIcon({ pin }: { pin: PinnedItem }) {
  if (pin.kind === "sun") return <Sun className="h-5 w-5" aria-hidden />;
  if (pin.kind === "horizon") return <Mountain className="h-5 w-5" aria-hidden />;
  if (pin.kind === "place") return <Satellite className="h-5 w-5" aria-hidden />;
  if (pin.kind === "post") return <FileText className="h-5 w-5" aria-hidden />;
  return <KindIcon kind={pin.type} />;
}
