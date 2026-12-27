import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import type { Selection } from "./Plot";
import type { OpSchema, Step } from "./types";
import { tr } from "@/lib/i18n";

export function Group({ label, children, two }: { label: string; children: ReactNode; two?: boolean }) {
  return (
    <div className="flex flex-col justify-between border-e border-line px-2 last:border-e-0" role="group" aria-label={label}>
      <div className={two ? "grid grid-flow-col grid-rows-2 items-center gap-x-2 gap-y-1.5" : "flex min-h-8 flex-wrap items-center gap-2"}>{children}</div>
      <div className="mt-1 text-[10.5px] text-faint">{label}</div>
    </div>
  );
}

export function Pick<T extends string | number>({ label, value, options, onChange, width = "w-28" }: { label: string; value: T; options: { v: T; l: string }[]; onChange: (v: T) => void; width?: string }) {
  return (
    <label className="flex items-center justify-between gap-1.5 text-[12px] whitespace-nowrap text-muted">
      {label}
      <select aria-label={label} className={`input h-7 ${width}`} value={value} onChange={(e) => onChange((typeof value === "number" ? Number(e.target.value) : e.target.value) as T)}>
        {options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.l}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Toggle({ on, onChange, children, title, disabled }: { on: boolean; onChange: (v: boolean) => void; children: ReactNode; title: string; disabled?: boolean }) {
  return (
    <button aria-pressed={on} disabled={disabled} title={title} onClick={() => onChange(!on)} className={`btn btn-sm ${on ? "border-accent/60 bg-accent/15 text-accent hover:bg-accent/20" : ""}`}>
      {children}
    </button>
  );
}

export function Slider({ label, value, min, max, step, onChange, unit }: { label: string; value: number; min: number; max: number; step: number; unit: string; onChange: (v: number) => void }) {
  return (
    <label className="flex items-center gap-1.5 text-[12px] text-muted">
      {label}
      <input type="range" className="w-16 accent-[var(--color-accent)]" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="w-12 whitespace-nowrap text-fg tabular-nums">
        {value}
        {unit}
      </span>
    </label>
  );
}

/** Pick an edit, set its values, apply. The selection fills in frequencies. */
export function EditForm({ ops, selection, busy, onApply }: { ops: OpSchema[]; selection: Selection | null; busy: boolean; onApply: (s: Step) => void }) {
  const [op, setOp] = useState("bandpass");
  const [vals, setVals] = useState<Record<string, string>>({});
  const o = ops.find((x) => x.op === op) ?? ops[0];
  const key = (name: string) => `${o.op}.${name}`;
  const fromSelection = (name: string): number | null => {
    if (!selection) return null;
    if (o.op === "bandpass") return Math.max(1, Math.round(name === "low" ? selection.f0 : selection.f1));
    if (o.op === "highpass") return Math.max(1, Math.round(selection.f0));
    if (o.op === "lowpass") return Math.max(1, Math.round(selection.f1));
    if (o.op === "notch" && name === "freq") return Math.max(1, Math.round((selection.f0 + selection.f1) / 2));
    return null;
  };
  const text = (p: OpSchema["params"][number]) => vals[key(p.name)] ?? String(fromSelection(p.name) ?? p.default);
  const ok = o.params.every((p) => text(p).trim() !== "" && Number(text(p)) >= p.min && Number(text(p)) <= p.max);
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok && !busy) onApply({ op: o.op, ...Object.fromEntries(o.params.map((p) => [p.name, Number(text(p))])) });
      }}
    >
      <select className="input h-7 w-28" aria-label={tr("Edit")} value={o.op} onChange={(e) => setOp(e.target.value)}>
        {ops.map((x) => (
          <option key={x.op} value={x.op}>
            {x.label}
          </option>
        ))}
      </select>
      {o.params.map((p) => (
        <label key={p.name} className="flex items-center gap-1.5 text-[12px] text-muted" title={tr("{0} to {1} {2}", p.min, p.max, p.unit)}>
          {p.label}
          <input className="input h-7 w-20 tabular-nums" inputMode="decimal" value={text(p)} onChange={(e) => setVals((v) => ({ ...v, [key(p.name)]: e.target.value }))} />
          {p.unit}
        </label>
      ))}
      <button className="btn btn-sm btn-primary" disabled={!ok || busy}>
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr(" Apply")}
      </button>
    </form>
  );
}
