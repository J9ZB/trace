import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ImagePlus, Loader2, Save, X } from "lucide-react";
import { get, post, type ImportReport, type Job, type PostDetail } from "@/lib/api";
import { uploadBatch } from "@/lib/upload";
import { waitForJob } from "@/lib/ws";
import { toast } from "@/lib/stores";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { PLATFORMS, useAccounts } from "@/lib/accounts";
import { errorMessage, formatBytes } from "@/lib/format";
import { formatTime } from "@/lib/time";
import { Field, Section } from "@/components/ui";
import { filesFromInput, type PickedFile } from "./collectFiles";
import { tr, tx } from "@/lib/i18n";

const NEW = "__new__";

export function ManualPostTab() {
  const qc = useQueryClient();
  const zone = useDisplayZone();
  const { data: c } = useCurrentCase();
  const { data: accounts } = useAccounts();
  const { data: zones } = useQuery({ queryKey: ["timezones"], queryFn: () => get<string[]>("/api/cases/timezones"), staleTime: Infinity });
  const fileRef = useRef<HTMLInputElement>(null);
  const [platform, setPlatform] = useState("facebook");
  const [account, setAccount] = useState("");
  const [handle, setHandle] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [posted, setPosted] = useState("");
  const [tz, setTz] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [saved, setSaved] = useState<PostDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const tzValue = tz ?? c?.timezone_default ?? "UTC";
  const mine = (accounts ?? []).filter((a) => a.platform === platform);
  const accountChoice = account || (mine.length ? String(mine[0].id) : NEW);
  const tzValid = !zones || zones.includes(tzValue);
  const canSave = !busy && tzValid && (accountChoice !== NEW || handle.trim()) && (text.trim() || url.trim() || files.length);

  const reset = () => {
    setUrl("");
    setText("");
    setPosted("");
    setNotes("");
    setFiles([]);
  };

  const save = async () => {
    setError(null);
    try {
      let evidenceIds: number[] = [];
      if (files.length) {
        setBusy(tr("Uploading screenshots…"));
        const batch = await uploadBatch(files, () => undefined);
        setBusy(tr("Importing screenshots…"));
        const job = await waitForJob<ImportReport>((await post<Job>(`/api/evidence/uploads/${batch}/commit`)).id);
        if (job.status !== "done" || !job.result) throw new Error(job.error ?? tr("The screenshots could not be imported"));
        evidenceIds = [...job.result.imported.map((i) => i.id), ...job.result.duplicates.map((d) => d.existing_id)];
      }
      setBusy(tr("Saving post…"));
      const p = await post<PostDetail>("/api/posts", {
        platform,
        account_id: accountChoice === NEW ? null : Number(accountChoice),
        new_account: accountChoice === NEW ? { handle, display_name: displayName } : null,
        post_url: url.trim(),
        text,
        posted_local: posted || null,
        posted_tz: tzValue,
        notes,
        evidence_ids: evidenceIds,
      });
      setSaved(p);
      reset();
      setAccount(String(p.account?.id ?? ""));
      void qc.invalidateQueries();
      toast.success(tr("Post saved"), p.posted_at_utc ? tr("Posted {0}", formatTime(p.posted_at_utc, zone)) : undefined);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      <Section title={tr("Add a post by hand")}>
        <p className="mb-4 text-[13px] text-muted">{tr("For posts you cannot download: enter the text and the time shown on the page, and add your screenshots.")}</p>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave) void save();
          }}
        >
          <div className="grid gap-4 md:grid-cols-3">
            <Field label={tr("Platform")}>
              <select className="input" value={platform} onChange={(e) => { setPlatform(e.target.value); setAccount(""); }} aria-label={tr("Platform")}>
                {PLATFORMS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </Field>
            <Field label={tr("Account")}>
              <select className="input" value={accountChoice} onChange={(e) => setAccount(e.target.value)} aria-label={tr("Account")}>
                {mine.map((a) => <option key={a.id} value={a.id}>@{a.handle}{a.display_name ? ` (${a.display_name})` : ""}</option>)}
                <option value={NEW}>{tr("New account…")}</option>
              </select>
            </Field>
            {accountChoice === NEW ? (
              <div className="grid grid-cols-2 gap-2">
                <Field label={tr("Handle *")}>
                  <input className="input" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder={tr("@username")} aria-label={tr("Handle")} />
                </Field>
                <Field label={tr("Display name")}>
                  <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} aria-label={tr("Display name")} />
                </Field>
              </div>
            ) : <div />}
          </div>
          <Field label={tr("Post URL")}>
            <input className="input font-mono text-xs" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={tr("https://…")} aria-label={tr("Post URL")} />
          </Field>
          <Field label={tr("Post text")}>
            <textarea className="input h-auto min-h-[90px] py-2" dir="auto" value={text} onChange={(e) => setText(e.target.value)} aria-label={tr("Post text")} />
          </Field>
          <div className="grid gap-4 md:grid-cols-[220px_1fr]">
            <Field label={tr("Posted at")}>
              <input type="datetime-local" step={1} className="input" value={posted} onChange={(e) => setPosted(e.target.value)} aria-label={tr("Posted at")} />
            </Field>
            <Field label={tr("…in this timezone")} hint={tzValid ? tr("The timezone the page showed.") : tr("Unknown timezone")}>
              <input className={`input ${tzValid ? "" : "border-danger"}`} list="tz-list-manual" value={tzValue} onChange={(e) => setTz(e.target.value)} aria-label={tr("Post timezone")} />
              <datalist id="tz-list-manual">{zones?.map((z) => <option key={z} value={z} />)}</datalist>
            </Field>
          </div>
          <Field label={tr("Your notes")}>
            <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label={tr("Your notes")} />
          </Field>
          <div>
            <span className="label">{tr("Screenshots")}</span>
            <input ref={fileRef} type="file" multiple accept="image/*,video/*,application/pdf" className="hidden" data-testid="manual-files" onChange={(e) => { setFiles([...files, ...filesFromInput(e.target.files)]); e.target.value = ""; }} />
            <div className="flex flex-wrap items-center gap-2">
              {files.map((f, i) => (
                <span key={i} className="chip gap-1 bg-raised">
                  {f.file.name} <span className="text-faint">{formatBytes(f.file.size)}</span>
                  <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={tr("Remove {0}", f.file.name)}><X className="h-3 w-3" /></button>
                </span>
              ))}
              <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()}>
                <ImagePlus className="h-3.5 w-3.5" />{tr(" Add files")}
              </button>
            </div>
          </div>
          <div className="flex items-center gap-3 border-t border-line pt-4">
            <span className="flex-1 text-xs text-danger">{error}</span>
            {busy && <span className="flex items-center gap-1.5 text-xs text-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {busy}</span>}
            <button className="btn btn-primary" type="submit" disabled={!canSave}>
              <Save className="h-4 w-4" />{tr(" Save post")}
            </button>
          </div>
        </form>
      </Section>
      {saved && (
        <div className="panel flex items-start gap-3 p-4 text-[13px]" data-testid="manual-saved">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{tx("Post #{0} recorded for @{1}", saved.id, saved.account?.handle)}</div>
            <div className="mt-0.5 text-xs text-muted">
              {saved.posted_at_utc ? <>{tx("Posted {0} · stored as {1} (typed: {2})", formatTime(saved.posted_at_utc, zone), <span className="mono">{saved.posted_at_utc}</span>, saved.posted_time_input)}</> : tr("No posted time given")}
              {tx(" · {0} attachment(s)", saved.media.length)}
            </div>
          </div>
          <Link className="btn btn-sm" to={`/library?view=posts&account=${saved.account?.id ?? ""}`}>{tr("Open in Library")}</Link>
        </div>
      )}
    </div>
  );
}
