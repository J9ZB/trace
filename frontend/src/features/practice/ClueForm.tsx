import { useState } from "react";
import { Crop, X } from "lucide-react";
import { Field } from "@/components/ui";
import { PhotoDialog } from "@/features/landmark/dialogs";
import { caseUrl } from "@/lib/caseSwitch";
import { LEVELS, type ClueValues, type Crop4, type Level } from "./types";
import { tr } from "@/lib/i18n";

/** A part of a picture, in its own shape. */
export function CropView({ id, frame, crop, className = "" }: { id: number; frame: number | null; crop: Crop4 | null; className?: string }) {
  const [size, setSize] = useState<[number, number] | null>(null);
  const [x, y, w, h] = crop ?? [0, 0, 1, 1];
  return (
    <div className={`relative overflow-hidden rounded bg-well ${className}`} style={{ aspectRatio: size ? `${size[0] * w} / ${size[1] * h}` : "4 / 3" }}>
      <img src={caseUrl(`/api/browser/reverse/picture/${id}${frame !== null ? `?frame=${frame}` : ""}`)} alt="" draggable={false} onLoad={(e) => setSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
        className="absolute max-w-none" style={{ width: `${100 / w}%`, height: size ? `${100 / h}%` : undefined, left: `${(-x / w) * 100}%`, top: `${(-y / h) * 100}%` }} />
    </div>
  );
}

const EMPTY: ClueValues = { saw: "", means: "", checked: "", source: "", confidence: "medium", evidence_id: null, frame: null, crop: null };

export function ClueForm({ start, onSave, onCancel, saveLabel = tr("Save clue") }: { start?: Partial<ClueValues>; onSave: (v: ClueValues) => Promise<boolean>; onCancel: () => void; saveLabel?: string }) {
  const [v, setV] = useState<ClueValues>({ ...EMPTY, ...start });
  const [pick, setPick] = useState(false);
  const [busy, setBusy] = useState(false);
  const area = (k: "saw" | "means" | "checked", label: string, placeholder: string, autoFocus = false) => (
    <Field label={label}><textarea dir="auto" className="input min-h-[62px]" rows={2} maxLength={5000} autoFocus={autoFocus} value={v[k]} placeholder={placeholder} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>
  );
  const save = async () => {
    setBusy(true);
    if (!(await onSave(v))) setBusy(false);
  };
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!busy && v.saw.trim()) void save(); }}>
      <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
        <div className="space-y-3">
          {area("saw", tr("What do you see?"), tr("A blue road sign with a white arrow, bottom left"), !start?.saw)}
          {area("means", tr("What does it tell you?"), tr("This style of sign is used in…"))}
          {area("checked", tr("How did you check it?"), tr("Compared with street photos of…"))}
        </div>
        <div>
          <span className="label">{tr("Where in the picture")}</span>
          {v.evidence_id !== null ? (
            <div className="relative">
              <button type="button" className="block w-full" onClick={() => setPick(true)} title={tr("Mark another part")}><CropView id={v.evidence_id} frame={v.frame} crop={v.crop} className="max-h-56 w-full" /></button>
              <button type="button" className="btn btn-sm absolute top-1 end-1 !px-1.5" aria-label={tr("Remove the picture")} title={tr("Remove the picture")} onClick={() => setV({ ...v, evidence_id: null, frame: null, crop: null })}><X className="h-3.5 w-3.5" /></button>
            </div>
          ) : <button type="button" className="btn w-full" onClick={() => setPick(true)}><Crop className="h-4 w-4" />{tr(" Mark the part")}</button>}
        </div>
      </div>
      <Field label={tr("Source")}><input dir="auto" className="input" maxLength={5000} value={v.source} placeholder={tr("Link, book or tool")} onChange={(e) => setV({ ...v, source: e.target.value })} /></Field>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1" role="radiogroup" aria-label={tr("How sure")}>
          {(Object.keys(LEVELS) as Level[]).map((l) => <button key={l} type="button" role="radio" aria-checked={v.confidence === l} className={`btn btn-sm ${v.confidence === l ? "border-accent text-accent" : ""}`} onClick={() => setV({ ...v, confidence: l })}>{LEVELS[l]}</button>)}
        </div>
        <button type="button" className="btn btn-ghost ms-auto" onClick={onCancel}>{tr("Cancel")}</button>
        <button className="btn btn-primary" disabled={busy || !v.saw.trim()}>{saveLabel}</button>
      </div>
      {pick && <PhotoDialog title={tr("Mark the part you mean")} start={v.evidence_id !== null ? { evidence_id: v.evidence_id, frame: v.frame, crop: v.crop } : null} onClose={() => setPick(false)} onUse={(c) => { setV({ ...v, evidence_id: c.evidence_id, frame: c.frame, crop: c.crop }); setPick(false); }} />}
    </form>
  );
}
