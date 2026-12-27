import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Field } from "@/components/ui";
import { get } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { tr } from "@/lib/i18n";

/** A field that saves when you leave it. A refused value stays, with the reason under it. */
export function SavedInput({ label, hint, value, onSave, unit, ...rest }: { label: string; hint?: ReactNode; value: string | number; onSave: (v: string) => Promise<void>; unit?: string } & Pick<React.InputHTMLAttributes<HTMLInputElement>, "type" | "min" | "max" | "step" | "list" | "placeholder" | "maxLength">) {
  const [v, setV] = useState(String(value));
  const [problem, setProblem] = useState("");
  useEffect(() => { setV(String(value)); setProblem(""); }, [value]);
  const commit = async () => {
    if (v.trim() === String(value)) return setProblem("");
    if (rest.type === "number") {
      const n = Number(v);
      if (!v.trim() || !Number.isFinite(n) || n < Number(rest.min) || n > Number(rest.max)) return setProblem(tr("Enter a number from {0} to {1}", rest.min, rest.max));
    }
    try {
      await onSave(v.trim());
      setProblem("");
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };
  return (
    <Field label={label} hint={problem ? <span className="text-danger" role="alert">{problem}</span> : hint}>
      <span className="flex items-center gap-2">
        <input className={`input ${problem ? "border-danger" : ""} ${unit ? "w-28" : ""}`} aria-invalid={!!problem} {...rest} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => void commit()} onKeyDown={(e) => e.key === "Enter" && void commit()} />
        {unit && <span className="text-[13px] text-muted">{unit}</span>}
      </span>
    </Field>
  );
}

export function ZoneInput({ value, pc, onSave }: { value: string; pc: string; onSave: (v: string) => Promise<void> }) {
  const { data: zones } = useQuery({ queryKey: ["timezones"], queryFn: () => get<string[]>("/api/cases/timezones"), staleTime: Infinity });
  return (
    <>
      <SavedInput label={tr("Timezone of new projects")} value={value} list="settings-zones" placeholder={pc} hint={tr("Empty means the zone of this PC, now {0}.", pc)} onSave={onSave} />
      <datalist id="settings-zones">{zones?.map((z) => <option key={z} value={z} />)}</datalist>
    </>
  );
}
