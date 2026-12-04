import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Save } from "lucide-react";
import { get, patch, type CaseInfo } from "@/lib/api";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { toast } from "@/lib/stores";
import { errorMessage } from "@/lib/format";
import { formatTime, offsetLabel } from "@/lib/time";
import { Field, Loading, PageHeader, Section } from "@/components/ui";

export function SessionPage() {
  const { data: c } = useCurrentCase();
  if (!c) return <Loading />;
  return (
    <>
      <PageHeader title="Session" subtitle="Examiner and case information. Every change is written to the audit log." />
      <div className="mx-auto max-w-3xl space-y-5 p-6">
        <CaseInfoForm c={c} />
      </div>
    </>
  );
}

function CaseInfoForm({ c }: { c: CaseInfo }) {
  const qc = useQueryClient();
  const zone = useDisplayZone();
  const { data: zones } = useQuery({ queryKey: ["timezones"], queryFn: () => get<string[]>("/api/cases/timezones"), staleTime: Infinity });
  const [form, setForm] = useState({ name: c.name, description: c.description, timezone_default: c.timezone_default, examiner_name: c.examiner_name });
  useEffect(() => {
    setForm({ name: c.name, description: c.description, timezone_default: c.timezone_default, examiner_name: c.examiner_name });
  }, [c.name, c.description, c.timezone_default, c.examiner_name]);

  const save = useMutation({
    mutationFn: () => patch<CaseInfo>("/api/cases/current", form),
    onSuccess: async () => {
      await qc.invalidateQueries();
      toast.success("Case information saved");
    },
    onError: (e) => toast.error("Could not save", errorMessage(e)),
  });

  const dirty = form.name !== c.name || form.description !== c.description || form.timezone_default !== c.timezone_default || form.examiner_name !== c.examiner_name;
  const tzValid = !zones || zones.includes(form.timezone_default);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <Section title="Case information">
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Case name *">
            <input className="input" value={form.name} onChange={set("name")} required />
          </Field>
          <Field label="Examiner name" hint="Recorded as the actor on new audit log entries.">
            <input className="input" value={form.examiner_name} onChange={set("examiner_name")} />
          </Field>
        </div>
        <Field
          label="Case timezone"
          hint={tzValid ? `${form.timezone_default} is currently ${offsetLabel(new Date(), form.timezone_default)}. Stored times are always UTC; this only changes how “Case” mode displays them.` : "Unknown timezone"}
        >
          <input className={`input ${tzValid ? "" : "border-danger"}`} list="tz-list-session" value={form.timezone_default} onChange={set("timezone_default")} />
          <datalist id="tz-list-session">{zones?.map((z) => <option key={z} value={z} />)}</datalist>
        </Field>
        <Field label="Description / scope">
          <textarea className="input h-auto min-h-[80px] py-2" value={form.description} onChange={set("description")} />
        </Field>
        <div className="flex items-center gap-3 border-t border-line pt-4 text-xs text-muted">
          <span className="flex-1">
            Created {formatTime(c.created_at, zone)} · <span className="mono">{c.path}</span>
          </span>
          <button className="btn btn-primary" type="submit" disabled={!dirty || !tzValid || !form.name.trim() || save.isPending}>
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save
          </button>
        </div>
      </form>
    </Section>
  );
}
