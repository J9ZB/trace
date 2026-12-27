import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Check, Loader2, Pencil, Play, Plus, Save, Square, UserRound, X } from "lucide-react";
import { get, patch, post, put, type AccountRow, type CaseInfo } from "@/lib/api";
import { PLATFORMS, accountLabel, platformLabel, useAccounts, useExamSession, type SessionState } from "@/lib/accounts";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { toast } from "@/lib/stores";
import { errorMessage, plural } from "@/lib/format";
import { formatTime, offsetLabel } from "@/lib/time";
import { Field, Loading, PageHeader, Section } from "@/components/ui";
import { tr, tx } from "@/lib/i18n";
import { safeUrl } from "@/lib/safeUrl";

export function SessionPage() {
  const { data: c } = useCurrentCase();
  if (!c) return <Loading />;
  return (
    <>
      <PageHeader title={tr("Project")} subtitle={tr("Name and details, the accounts you look at, and work sessions")} />
      <div className="mx-auto max-w-4xl space-y-5 p-6">
        <ExamSessions />
        <Accounts />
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
      toast.success(tr("Saved"));
    },
    onError: (e) => toast.error(tr("Could not save"), errorMessage(e)),
  });

  const dirty = form.name !== c.name || form.description !== c.description || form.timezone_default !== c.timezone_default || form.examiner_name !== c.examiner_name;
  const tzValid = !zones || zones.includes(form.timezone_default);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <Section title={tr("About this project")}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <Field label={tr("Name *")}>
            <input className="input" value={form.name} onChange={set("name")} required />
          </Field>
          <Field label={tr("Your name")} hint={tr("Shown in the activity log.")}>
            <input className="input" value={form.examiner_name} onChange={set("examiner_name")} />
          </Field>
        </div>
        <Field
          label={tr("Timezone")}
          hint={tzValid ? tr("{0} is currently {1}. Stored times are always UTC; this only changes how “Project” time is shown.", form.timezone_default, offsetLabel(new Date(), form.timezone_default)) : tr("Unknown timezone")}
        >
          <input className={`input ${tzValid ? "" : "border-danger"}`} list="tz-list-session" value={form.timezone_default} onChange={set("timezone_default")} />
          <datalist id="tz-list-session">{zones?.map((z) => <option key={z} value={z} />)}</datalist>
        </Field>
        <Field label={tr("Description")}>
          <textarea className="input h-auto min-h-[80px] py-2" value={form.description} onChange={set("description")} />
        </Field>
        <div className="flex items-center gap-3 border-t border-line pt-4 text-xs text-muted">
          <span className="flex-1">
            {tx("Created {0} · {1}", formatTime(c.created_at, zone), <span className="mono">{c.path}</span>)}
          </span>
          <button className="btn btn-primary" type="submit" disabled={!dirty || !tzValid || !form.name.trim() || save.isPending}>
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}{tr(" Save")}
          </button>
        </div>
      </form>
    </Section>
  );
}


function duration(a: string, b: string | null) {
  const ms = (b ? Date.parse(b) : Date.now()) - Date.parse(a);
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? tr("{0} min", m) : tr("{0} h {1} min", Math.floor(m / 60), m % 60);
}

function ExamSessions() {
  const qc = useQueryClient();
  const zone = useDisplayZone();
  const { data: c } = useCurrentCase();
  const { data } = useExamSession();
  const { data: accounts } = useAccounts();
  const [notes, setNotes] = useState("");
  const acc = (id: number | null) => accounts?.find((a) => a.id === id);
  const run = useMutation({
    mutationFn: (what: "start" | "stop") => post<SessionState>(`/api/session/${what}`, what === "start" ? { notes } : undefined),
    onSuccess: (_, what) => {
      setNotes("");
      void qc.invalidateQueries({ queryKey: ["session"] });
      toast.success(what === "start" ? tr("Session started") : tr("Session stopped"));
    },
    onError: (e) => toast.error(tr("Could not change the session"), errorMessage(e)),
  });
  const active = data?.active;
  return (
    <Section title={tr("Work session")}>
      <div data-testid="exam-session">
        {active ? (
          <div className="flex items-center gap-3 rounded-md border border-ok/40 bg-ok/10 p-3 text-[13px]">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-ok" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">{tx("Session #{0} running{1}", active.id, active.examiner ? tr(" for {0}", active.examiner) : "")}</div>
              <div className="text-xs text-muted">
                {tx("Started {0} · {1}{2}{3}", formatTime(active.started_at, zone), duration(active.started_at, null), active.account_id != null && tr(" · account {0}", acc(active.account_id) ? accountLabel(acc(active.account_id)!) : `#${active.account_id}`), active.notes && ` · ${active.notes}`)}
              </div>
            </div>
            <button className="btn" onClick={() => run.mutate("stop")} disabled={run.isPending}><Square className="h-3.5 w-3.5" />{tr(" Stop session")}</button>
          </div>
        ) : (
          <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); run.mutate("start"); }}>
            <Field label={tr("Purpose / notes (optional)")}>
              <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label={tr("Session notes")} />
            </Field>
            <button className="btn btn-primary" type="submit" disabled={run.isPending}><Play className="h-3.5 w-3.5" />{tr(" Start session")}</button>
          </form>
        )}
        {!active && (
          <p className="mt-2 text-xs text-faint">
            {tx("Optional. Keeps a note of when you worked on this{0}{1}.", c?.current_account ? tr(", looking at {0}", accountLabel(c.current_account)) : "", c?.examiner_name ? tr(", under the name {0}", c.examiner_name) : "")}
          </p>
        )}
        {data && data.history.filter((h) => h.ended_at).length > 0 && (
          <table className="mt-4 w-full text-start text-xs">
            <thead className="text-faint"><tr><th className="py-1 font-normal">#</th><th className="font-normal">{tr("Name")}</th><th className="font-normal">{tr("Started")}</th><th className="font-normal">{tr("Duration")}</th><th className="font-normal">{tr("Account")}</th><th className="font-normal">{tr("Notes")}</th></tr></thead>
            <tbody>
              {data.history.filter((h) => h.ended_at).map((h) => (
                <tr key={h.id} className="border-t border-line">
                  <td className="py-1.5 text-faint">{h.id}</td>
                  <td>{h.examiner || "—"}</td>
                  <td className="mono">{formatTime(h.started_at, zone, { seconds: false })}</td>
                  <td>{duration(h.started_at, h.ended_at)}</td>
                  <td>{h.account_id != null ? (acc(h.account_id) ? `@${acc(h.account_id)!.handle}` : `#${h.account_id}`) : "—"}</td>
                  <td className="text-muted">{h.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Section>
  );
}

function Accounts() {
  const qc = useQueryClient();
  const { data: accounts } = useAccounts();
  const [adding, setAdding] = useState(false);
  const setCurrent = useMutation({
    mutationFn: (id: number | null) => put("/api/accounts/current", { account_id: id }),
    onSuccess: () => void qc.invalidateQueries(),
    onError: (e) => toast.error(tr("Could not choose the account"), errorMessage(e)),
  });
  return (
    <Section title={tr("Accounts")} actions={!adding && <button className="btn btn-sm" onClick={() => setAdding(true)}><Plus className="h-3.5 w-3.5" />{tr(" Add account")}</button>}>
      {adding && <AccountForm onDone={() => setAdding(false)} />}
      {!accounts?.length && !adding ? (
        <p className="text-[13px] text-muted">{tr("No accounts yet. They are created when you import a platform export or record a post, or you can add one here.")}</p>
      ) : (
        <div className="divide-y divide-line" data-testid="accounts-table">
          {(accounts ?? []).map((a) => <AccountRowView key={a.id} a={a} onCurrent={(id) => setCurrent.mutate(id)} busy={setCurrent.isPending} />)}
        </div>
      )}
    </Section>
  );
}

function AccountRowView({ a, onCurrent, busy }: { a: AccountRow; onCurrent: (id: number | null) => void; busy: boolean }) {
  const [editing, setEditing] = useState(false);
  if (editing) return <div className="py-3"><AccountForm a={a} onDone={() => setEditing(false)} /></div>;
  return (
    <div className="flex items-center gap-3 py-2.5 text-[13px]" data-testid="account-row">
      <UserRound className={`h-4 w-4 shrink-0 ${a.current ? "text-accent" : "text-faint"}`} />
      <div className="min-w-0 flex-1">
        <div className="truncate"><span className="font-medium"><bdi>@{a.handle}</bdi></span>{a.display_name && <span className="text-muted"> · <bdi>{a.display_name}</bdi></span>} <span className="chip ms-1 bg-raised text-xs text-muted">{platformLabel(a.platform)}</span>{a.current && <span className="chip ms-1 bg-accent/12 text-xs text-accent">{tr("looking at now")}</span>}</div>
        <div className="text-xs text-faint">
          <Link className="hover:text-accent" to={`/library?view=posts&account=${a.id}`}>{plural(a.post_count, "post")}</Link> · <Link className="hover:text-accent" to={`/library?account=${a.id}`}>{plural(a.evidence_count, "file")}</Link> · <Link className="hover:text-accent" to={`/library?view=captures&account=${a.id}`}>{plural(a.capture_count, "saved page")}</Link>
          {a.profile_url && <> · <a className="mono hover:text-accent" href={safeUrl(a.profile_url) ?? undefined} target="_blank" rel="noreferrer noopener">{a.profile_url}</a></>}
          {a.notes && <> · {a.notes}</>}
        </div>
      </div>
      <button className="btn btn-sm btn-ghost" onClick={() => setEditing(true)} aria-label={tr("Edit @{0}", a.handle)}><Pencil className="h-3.5 w-3.5" /></button>
      {a.current ? (
        <button className="btn btn-sm" onClick={() => onCurrent(null)} disabled={busy}>{tr("Clear current")}</button>
      ) : (
        <button className="btn btn-sm" onClick={() => onCurrent(a.id)} disabled={busy}>{tr("Set as current")}</button>
      )}
    </div>
  );
}

function AccountForm({ a, onDone }: { a?: AccountRow; onDone: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ platform: a?.platform ?? "facebook", handle: a?.handle ?? "", display_name: a?.display_name ?? "", profile_url: a?.profile_url ?? "", notes: a?.notes ?? "" });
  const save = useMutation({
    mutationFn: () => (a ? patch(`/api/accounts/${a.id}`, { handle: f.handle, display_name: f.display_name, profile_url: f.profile_url, notes: f.notes }) : post("/api/accounts", f)),
    onSuccess: () => {
      void qc.invalidateQueries();
      toast.success(a ? tr("Account updated") : tr("Account added"));
      onDone();
    },
    onError: (e) => toast.error(tr("Could not save the account"), errorMessage(e)),
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="mb-3 grid gap-3 rounded-md border border-line p-3 md:grid-cols-[140px_1fr_1fr]" onSubmit={(e) => { e.preventDefault(); save.mutate(); }} data-testid="account-form">
      <Field label={tr("Platform")}>
        <select className="input" value={f.platform} onChange={set("platform")} disabled={!!a} aria-label={tr("Account platform")}>
          {PLATFORMS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
      </Field>
      <Field label={tr("Handle *")}><input className="input" value={f.handle} onChange={set("handle")} aria-label={tr("Account handle")} required /></Field>
      <Field label={tr("Display name")}><input className="input" value={f.display_name} onChange={set("display_name")} aria-label={tr("Account display name")} /></Field>
      <div className="md:col-span-2"><Field label={tr("Profile URL")}><input className="input font-mono text-xs" value={f.profile_url} onChange={set("profile_url")} placeholder={tr("https://…")} aria-label={tr("Profile URL")} /></Field></div>
      <Field label={tr("Notes")}><input className="input" value={f.notes} onChange={set("notes")} aria-label={tr("Account notes")} /></Field>
      <div className="flex justify-end gap-2 md:col-span-3">
        <button type="button" className="btn btn-sm btn-ghost" onClick={onDone}><X className="h-3.5 w-3.5" />{tr(" Cancel")}</button>
        <button type="submit" className="btn btn-sm btn-primary" disabled={!f.handle.trim() || save.isPending}><Check className="h-3.5 w-3.5" /> {a ? tr("Save") : tr("Add account")}</button>
      </div>
    </form>
  );
}
