import { useEffect, useRef, useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Briefcase, Download, FolderOpen, Loader2, Plus, ShieldCheck, Upload, X } from "lucide-react";
import {
  get,
  post,
  uploadWithProgress,
  type CaseImportResult,
  type CaseInfo,
  type CaseList,
  type CaseSummary,
  type ExportResult,
  type Job,
} from "@/lib/api";
import { settleBoard } from "@/features/board/store";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { waitForJob } from "@/lib/ws";
import { toast } from "@/lib/stores";
import { errorMessage, formatBytes, plural, shortHash } from "@/lib/format";
import { formatTime, localTimeZone } from "@/lib/time";
import { EmptyState, ErrorState, Field, Loading, PageHeader, ProgressBar, Section, Stat } from "@/components/ui";
import { JobProgress } from "@/components/JobProgress";

export function CasesPage() {
  const [params, setParams] = useSearchParams();
  const [showNew, setShowNew] = useState(params.get("new") === "1");
  const { data: current, isLoading, error, refetch } = useCurrentCase();

  useEffect(() => {
    if (params.get("new") === "1") {
      setShowNew(true);
      setParams({}, { replace: true });
    }
  }, [params, setParams]);

  return (
    <>
      <PageHeader
        title="Cases"
        subtitle="Each case is a self-contained folder with its own database, evidence and audit log."
        actions={
          <button className="btn btn-primary" onClick={() => setShowNew(true)}>
            <Plus className="h-4 w-4" /> New case
          </button>
        }
      />
      <div className="mx-auto max-w-6xl space-y-5 p-6">
        {showNew && <NewCaseForm onClose={() => setShowNew(false)} />}
        {isLoading ? <Loading /> : error ? <ErrorState error={error} onRetry={() => refetch()} /> : current ? <CurrentCase c={current} /> : null}
        <div className="grid gap-5 lg:grid-cols-2">
          <OpenCase />
          <ImportArchive />
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------------------

function NewCaseForm({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: zones } = useQuery({ queryKey: ["timezones"], queryFn: () => get<string[]>("/api/cases/timezones"), staleTime: Infinity });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tz, setTz] = useState(localTimeZone());
  const [examiner, setExaminer] = useState("");
  const create = useMutation({
    mutationFn: () => post<CaseInfo>("/api/cases", { name, description, timezone_default: tz, examiner_name: examiner }),
    onSuccess: async (c) => {
      await qc.invalidateQueries();
      toast.success("Case created", c.path);
      onClose();
      navigate("/collect");
    },
    onError: (e) => toast.error("Could not create case", errorMessage(e)),
  });
  const tzValid = !zones || zones.includes(tz);

  return (
    <Section
      title="New case"
      actions={
        <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </button>
      }
    >
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Field label="Case name *">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus required placeholder="e.g. Coursework case 01" />
        </Field>
        <Field label="Examiner name" hint="Recorded as the actor on every audit log entry.">
          <input className="input" value={examiner} onChange={(e) => setExaminer(e.target.value)} placeholder="Your name" />
        </Field>
        <Field label="Case timezone" hint={tzValid ? "Used when showing times in “Case” mode." : "Unknown timezone — pick one from the list."}>
          <input className={`input ${tzValid ? "" : "border-danger"}`} list="tz-list" value={tz} onChange={(e) => setTz(e.target.value)} />
          <datalist id="tz-list">{zones?.map((z) => <option key={z} value={z} />)}</datalist>
        </Field>
        <Field label="Description">
          <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Scope, request, notes" />
        </Field>
        <div className="flex items-center gap-2 md:col-span-2">
          <button className="btn btn-primary" type="submit" disabled={!name.trim() || !tzValid || create.isPending}>
            {create.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Create and open
          </button>
          <button className="btn btn-ghost" type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------

function CurrentCase({ c }: { c: CaseInfo }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const zone = useDisplayZone();
  const [exporting, setExporting] = useState<Job | null>(null);
  const { data: exports } = useQuery({ queryKey: ["exports", c.path], queryFn: () => get<{ name: string; size: number }[]>("/api/cases/current/exports") });

  const close = async () => {
    if (!(await settleBoard())) return;
    await post("/api/cases/close");
    await qc.invalidateQueries();
    toast.info("Case closed", c.name);
  };

  const doExport = async () => {
    try {
      const job = await post<Job>("/api/cases/current/export");
      setExporting(job);
      const done = await waitForJob<ExportResult>(job.id);
      setExporting(null);
      if (done.status === "done" && done.result) {
        toast.success("Case exported", `${done.result.archive} · SHA-256 ${shortHash(done.result.sha256)}`);
        void qc.invalidateQueries({ queryKey: ["exports"] });
      } else if (done.status === "failed") toast.error("Export failed", done.error ?? "");
    } catch (e) {
      setExporting(null);
      toast.error("Export failed", errorMessage(e));
    }
  };

  const kinds = Object.entries(c.evidence_by_kind).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));

  return (
    <section className="panel overflow-hidden" data-testid="current-case">
      <div className="flex items-start gap-4 border-b border-line bg-gradient-to-r from-accent/8 to-transparent p-5">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent/15 text-accent">
          <Briefcase className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-accent">Open case</div>
          <h2 className="text-lg font-semibold">{c.name}</h2>
          {c.description && <p className="mt-0.5 text-[13px] text-muted">{c.description}</p>}
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
            <span>Examiner: <span className="text-fg">{c.examiner_name || "—"}</span></span>
            <span>Timezone: <span className="text-fg">{c.timezone_default}</span></span>
            <span>Created: <span className="text-fg">{formatTime(c.created_at, zone)}</span></span>
          </div>
          <div className="mono mt-1 truncate text-faint" title={c.path}>{c.path}</div>
        </div>
        <div className="flex shrink-0 gap-2">
          <button className="btn" onClick={() => navigate("/session")}>Edit info</button>
          <button className="btn" onClick={doExport} disabled={!!exporting}>
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />} Export
          </button>
          <button className="btn" onClick={close}>Close case</button>
        </div>
      </div>
      <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Evidence items" value={c.evidence_count.toLocaleString("en-US")} hint={formatBytes(c.evidence_bytes)} />
        <Stat
          label="By kind"
          value={kinds.length ? kinds.length : 0}
          hint={kinds.length ? kinds.map(([k, n]) => `${n} ${k}`).join(" · ") : "Nothing imported yet"}
        />
        <Stat label="Audit log entries" value={c.log_count.toLocaleString("en-US")} hint="Hash-chained" />
        <Stat label="Exports" value={exports?.length ?? 0} hint=".tracecase archives" />
      </div>
      {c.evidence_count === 0 && (
        <div className="flex items-center gap-3 border-t border-line px-5 py-3 text-[13px] text-muted">
          This case has no evidence yet.
          <button className="btn btn-primary btn-sm" onClick={() => navigate("/collect")}>
            <Upload className="h-3.5 w-3.5" /> Import files
          </button>
        </div>
      )}
      {exports && exports.length > 0 && (
        <div className="border-t border-line px-5 py-3">
          <div className="mb-2 text-xs font-medium text-muted">Exports</div>
          <ul className="space-y-1">
            {exports.slice(0, 5).map((x) => (
              <li key={x.name} className="flex items-center gap-3 text-[13px]">
                <Archive className="h-3.5 w-3.5 text-faint" />
                <span className="mono flex-1 truncate">{x.name}</span>
                <span className="text-xs text-faint">{formatBytes(x.size)}</span>
                <a className="btn btn-sm" href={`/api/cases/current/exports/${encodeURIComponent(x.name)}`} download>
                  <Download className="h-3.5 w-3.5" /> Download
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------

function OpenCase() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["cases"], queryFn: () => get<CaseList>("/api/cases") });
  const [path, setPath] = useState("");
  const open = useMutation({
    mutationFn: async (p: string) => {
      if (!(await settleBoard())) throw new Error("The board of the current case has unsaved edits");
      return post<CaseInfo>("/api/cases/open", { path: p });
    },
    onSuccess: async (c) => {
      await qc.invalidateQueries();
      toast.success("Case opened", c.name);
      navigate("/collect");
    },
    onError: (e) => toast.error("Could not open case", errorMessage(e)),
  });

  const all: (CaseSummary & { recent: boolean })[] = [
    ...(data?.recent ?? []).map((c) => ({ ...c, recent: true })),
    ...(data?.in_root ?? []).map((c) => ({ ...c, recent: false })),
  ];

  return (
    <Section title="Open a case" className="flex flex-col">
      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : all.length === 0 ? (
        <EmptyState icon={<FolderOpen className="h-8 w-8" strokeWidth={1.4} />} title="No cases yet" body={<>New cases are created in <span className="mono">{data?.cases_root}</span></>} />
      ) : (
        <ul className="-mx-2 max-h-72 space-y-0.5 overflow-y-auto" data-testid="case-list">
          {all.map((c) => {
            const isCurrent = data?.current === c.path;
            return (
              <li key={c.path}>
                <button
                  className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-raised disabled:opacity-60"
                  disabled={isCurrent || !!c.error || open.isPending}
                  onClick={() => open.mutate(c.path)}
                >
                  <Briefcase className={`h-4 w-4 shrink-0 ${isCurrent ? "text-accent" : "text-faint"}`} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium">{c.name}</div>
                    {/* truncate from the left so the distinguishing folder name stays visible */}
                    <div className="mono truncate text-left text-faint [direction:rtl]" title={c.path}>
                      <bdi>{c.path}</bdi>
                    </div>
                  </div>
                  <div className="shrink-0 text-right text-[11px] text-faint">
                    {c.error ? <span className="text-danger">{c.error}</span> : isCurrent ? <span className="text-accent">Open now</span> : plural(c.evidence_count ?? 0, "item")}
                    {c.recent && !isCurrent && <div>recent</div>}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <form
        className="mt-4 flex gap-2 border-t border-line pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (path.trim()) open.mutate(path.trim().replace(/^"|"$/g, ""));
        }}
      >
        <input className="input" placeholder="Or paste a case folder path…" value={path} onChange={(e) => setPath(e.target.value)} />
        <button className="btn" type="submit" disabled={!path.trim() || open.isPending}>Open</button>
      </form>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------

function ImportArchive() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [path, setPath] = useState("");
  const [upload, setUpload] = useState<number | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [result, setResult] = useState<{ ok: true; r: CaseImportResult } | { ok: false; error: string } | null>(null);
  const busy = upload !== null || job !== null;

  const run = async (start: () => Promise<Job>) => {
    setResult(null);
    try {
      const j = await start();
      setUpload(null);
      setJob(j);
      const done = await waitForJob<CaseImportResult>(j.id);
      setJob(null);
      if (done.status === "done" && done.result) {
        setResult({ ok: true, r: done.result });
        void qc.invalidateQueries({ queryKey: ["cases"] });
      } else setResult({ ok: false, error: done.error ?? done.status });
    } catch (e) {
      setUpload(null);
      setJob(null);
      setResult({ ok: false, error: errorMessage(e) });
    }
  };

  const onFile = (f: File | undefined) => {
    if (!f) return;
    const form = new FormData();
    form.append("file", f);
    setUpload(0);
    void run(() => uploadWithProgress<Job>("/api/cases/import", form, (l, t) => setUpload(t ? l / t : 0)));
  };

  const openImported = useMutation({
    mutationFn: async (p: string) => {
      if (!(await settleBoard())) throw new Error("The board of the current case has unsaved edits");
      return post<CaseInfo>("/api/cases/open", { path: p });
    },
    onSuccess: async (c) => {
      await qc.invalidateQueries();
      toast.success("Case opened", c.name);
      setResult(null);
    },
    onError: (e) => toast.error("Could not open case", errorMessage(e)),
  });

  return (
    <Section title="Import a case archive (.tracecase)">
      <p className="mb-4 text-[13px] text-muted">
        Every file is checked against the archive manifest and every evidence item against its recorded SHA-256. If anything does not match, nothing is imported.
      </p>
      <div className="flex flex-wrap gap-2">
        <input ref={fileRef} type="file" accept=".tracecase,.zip" className="hidden" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
        <button className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
          <Upload className="h-4 w-4" /> Choose archive…
        </button>
      </div>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (path.trim()) void run(() => post<Job>("/api/cases/import-path", { path: path.trim().replace(/^"|"$/g, "") }));
        }}
      >
        <input className="input" placeholder="Or paste the archive's path on this PC…" value={path} onChange={(e) => setPath(e.target.value)} />
        <button className="btn" type="submit" disabled={!path.trim() || busy}>Import</button>
      </form>
      {upload !== null && (
        <div className="mt-4 text-xs text-muted">
          Uploading… {Math.round(upload * 100)}%
          <ProgressBar value={upload} className="mt-1" />
        </div>
      )}
      {job && <JobProgress jobId={job.id} />}
      {result?.ok === true && (
        <div className="mt-4 rounded-md border border-ok/40 bg-ok/8 p-3 text-[13px]" data-testid="import-result">
          <div className="flex items-center gap-2 font-medium text-ok">
            <ShieldCheck className="h-4 w-4" /> Archive verified and imported
          </div>
          <ul className="mt-2 space-y-0.5 text-xs text-muted">
            <li>{plural(result.r.files_verified, "file")} matched the manifest</li>
            <li>{plural(result.r.evidence_verified, "evidence item")} matched recorded SHA-256</li>
            <li>Audit chain: {result.r.audit_chain_ok ? "intact" : <span className="text-danger">BROKEN — inspect the Log after opening</span>}</li>
            <li className="mono truncate">Archive SHA-256 {result.r.archive_sha256}</li>
            <li className="mono truncate">{result.r.path}</li>
          </ul>
          <button className="btn btn-primary btn-sm mt-3" onClick={() => openImported.mutate(result.r.path)}>Open imported case</button>
        </div>
      )}
      {result?.ok === false && (
        <div className="mt-4 rounded-md border border-danger/40 bg-danger/10 p-3 text-[13px]" data-testid="import-error">
          <div className="font-medium text-danger">Import failed</div>
          <div className="mt-1 break-words text-xs text-muted">{result.error}</div>
        </div>
      )}
    </Section>
  );
}
