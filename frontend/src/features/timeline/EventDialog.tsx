import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Modal } from "@/components/Modal";
import { Field } from "@/components/ui";
import { api, get, post } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { useCurrentCase } from "@/lib/queries";
import { toast, useUi, type EventStart } from "@/lib/stores";
import { wall } from "./scale";
import type { TimelineItem } from "./types";
import { tr } from "@/lib/i18n";

function toLocalInput(isoUtc: string | null | undefined, zone: string): string {
  if (!isoUtc) return "";
  const w = wall(Date.parse(isoUtc), zone);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${w.y}-${p(w.mo + 1)}-${p(w.d)}T${p(w.h)}:${p(w.mi)}`;
}

/** Adds an event to the timeline or changes one. `start` fills in what another screen already knows. */
export function EventDialog({ edit, start, caseTz, onClose, onSaved }: { edit?: TimelineItem; start?: EventStart; caseTz: string; onClose: () => void; onSaved: () => void }) {
  const { data: zones } = useQuery({ queryKey: ["timezones"], queryFn: () => get<string[]>("/api/cases/timezones"), staleTime: Infinity });
  const [f, setF] = useState({
    kind: edit?.kind ?? "external",
    title: edit?.title ?? start?.title ?? "",
    description: edit?.text ?? start?.description ?? "",
    start: toLocalInput(edit?.time_utc ?? start?.time_utc, caseTz),
    end: toLocalInput(edit?.time_end_utc, caseTz),
    tz: caseTz,
    color: edit?.color ?? "",
  });
  const tzOk = !zones || zones.includes(f.tz);
  const save = useMutation({
    mutationFn: () => {
      const body = { title: f.title, description: f.description, time_local: f.start, end_local: f.end || null, tz: f.tz, color: f.color };
      return edit ? api(`/api/timeline/events/${edit.event_id}`, { method: "PATCH", json: body }) : post("/api/timeline/events", { ...body, kind: f.kind, evidence_id: start?.evidence_id ?? null, post_id: start?.post_id ?? null });
    },
    onSuccess: () => {
      toast.success(edit ? tr("Event updated") : tr("Event added"));
      onSaved();
      onClose();
    },
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={edit ? tr("Edit event") : tr("New event")} onClose={onClose}>
      <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }} data-testid="event-form">
        {!edit && (
          <div className="flex rounded-md border border-line-strong p-0.5 text-xs" role="radiogroup" aria-label={tr("Event kind")}>
            {[["external", tr("External event")], ["note", tr("Note")]].map(([k, l]) => (
              <button type="button" key={k} role="radio" aria-checked={f.kind === k} onClick={() => setF({ ...f, kind: k })} className={`flex-1 rounded px-2 py-1 ${f.kind === k ? "bg-raised text-accent" : "text-muted"}`}>{l}</button>
            ))}
          </div>
        )}
        <Field label={tr("Title *")}><input className="input" value={f.title} onChange={set("title")} aria-label={tr("Event title")} autoFocus /></Field>
        <Field label={tr("Description")}><textarea className="input h-auto min-h-[60px] py-2" value={f.description} onChange={set("description")} aria-label={tr("Event description")} dir="auto" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("Starts *")}><input type="datetime-local" className="input" value={f.start} onChange={set("start")} aria-label={tr("Event start")} /></Field>
          <Field label={tr("Ends (optional)")}><input type="datetime-local" className="input" value={f.end} onChange={set("end")} aria-label={tr("Event end")} /></Field>
        </div>
        <Field label={tr("…in this timezone")} hint={tzOk ? tr("Stored as UTC; what you typed is kept with the timezone.") : tr("Unknown timezone")}>
          <input className={`input ${tzOk ? "" : "border-danger"}`} list="tz-list-event" value={f.tz} onChange={set("tz")} aria-label={tr("Event timezone")} />
          <datalist id="tz-list-event">{zones?.map((z) => <option key={z} value={z} />)}</datalist>
        </Field>
        <Field label={tr("Colour")}>
          <div className="flex gap-1.5">
            {["", "#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#ec4899"].map((col) => (
              <button type="button" key={col || "default"} onClick={() => setF({ ...f, color: col })} aria-label={col ? tr("Colour {0}", col) : tr("Default colour")} aria-pressed={f.color === col}
                className={`h-6 w-6 rounded-full border-2 ${f.color === col ? "border-fg" : "border-transparent"}`} style={{ background: col || (f.kind === "note" ? "#64748b" : "#a855f7") }} />
            ))}
          </div>
        </Field>
        {save.error && <div className="text-xs text-danger">{errorMessage(save.error)}</div>}
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <button type="button" className="btn btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
          <button type="submit" className="btn btn-primary" disabled={!f.title.trim() || !f.start || !tzOk || save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 animate-spin" />} {edit ? tr("Save") : tr("Add event")}</button>
        </div>
      </form>
    </Modal>
  );
}

/** The same form on every other screen, opened with what is known there. */
export function EventWindow() {
  const start = useUi((s) => s.event);
  const setEvent = useUi((s) => s.setEvent);
  const { data: c } = useCurrentCase();
  const qc = useQueryClient();
  if (!start || !c) return null;
  return <EventDialog start={start} caseTz={c.timezone_default} onClose={() => setEvent(null)} onSaved={() => void qc.invalidateQueries({ queryKey: ["timeline"] })} />;
}
