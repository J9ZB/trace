import { useEffect, useRef, useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Download, FolderOpen, Images, Loader2, Plus, ShieldCheck, Upload, X } from "lucide-react";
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
  type LibraryItem,
} from "@/lib/api";
import { settleBoard } from "@/features/board/store";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { waitForJob } from "@/lib/ws";
import { toast, useUi } from "@/lib/stores";
import { errorMessage, formatBytes, plural, shortHash } from "@/lib/format";
import { formatTime, localTimeZone } from "@/lib/time";
import { EmptyState, ErrorState, Field, Loading, ProgressBar, Section } from "@/components/ui";
import { JobProgress } from "@/components/JobProgress";
import { Thumb } from "@/components/evidence";
import { CaseMark, Lamp } from "./Lamp";
import { caseChanged } from "@/lib/caseSwitch";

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
      <Lamp seed={current?.path ?? "trace"}>
        <div className="flex min-h-[25rem] flex-col justify-end px-8 pt-8 pb-7">
          {isLoading ? <Loading /> : error ? <ErrorState error={error} onRetry={() => refetch()} /> : current ? <CurrentCase c={current} onNew={() => setShowNew(true)} /> : <NoCase onNew={() => setShowNew(true)} />}
        </div>
      </Lamp>
      <div className="space-y-6 p-8">
        {showNew && <NewCaseForm onClose={() => setShowNew(false)} />}
        {current && <CaseFacts c={current} />}
        <div className="grid items-start gap-6 xl:grid-cols-[3fr_2fr]">
          <OpenCase />
          <ImportArchive />
        </div>
      </div>
    </>
  );
}

function NoCase({ onNew }: { onNew: () => void }) {
  return (
    <>
      <h1 className="title max-w-3xl text-[clamp(56px,8vw,112px)] !leading-[0.88]">Find what the picture gives away</h1>
      <p className="mt-5 max-w-xl text-[16px] leading-relaxed text-lamp-ink">
        Photos, video, audio and posts go in as copies, get hashed, and stay on this PC. Start a case, or open one below.
      </p>
      <div className="mt-6">
        <button className="btn btn-primary btn-lg" onClick={onNew}>
          <Plus className="h-4.5 w-4.5" /> New case
        </button>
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
      await caseChanged(qc);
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

function CurrentCase({ c, onNew }: { c: CaseInfo; onNew: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const zone = useDisplayZone();
  const [exporting, setExporting] = useState<Job | null>(null);

  const close = async () => {
    if (!(await settleBoard())) return;
    await post("/api/cases/close");
    await caseChanged(qc);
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

  return (
    <div data-testid="current-case">
      <h1 dir="auto" className="title line-clamp-3 max-w-5xl text-[clamp(56px,8vw,112px)] !leading-[0.9] break-words" title={c.name}>{c.name}</h1>
      {c.description && <p dir="auto" className="mt-4 line-clamp-3 max-w-2xl text-[16px] leading-relaxed text-lamp-ink">{c.description}</p>}
      <dl className="mt-4 flex max-w-[62%] flex-wrap gap-x-8 gap-y-1 text-[13px] text-lamp-ink [&_dd]:font-medium [&_dd]:text-fg [&>div]:flex [&>div]:gap-2">
        <div><dt>Evidence</dt><dd>{plural(c.evidence_count, "item")}, {formatBytes(c.evidence_bytes)}</dd></div>
        {c.examiner_name && <div><dt>Examiner</dt><dd>{c.examiner_name}</dd></div>}
        <div><dt>Timezone</dt><dd>{c.timezone_default}</dd></div>
        <div><dt>Created</dt><dd className="tabular-nums">{formatTime(c.created_at, zone, { seconds: false })}</dd></div>
      </dl>
      <div className="mt-6 flex flex-wrap gap-2">
        {c.evidence_count === 0 ? (
          <button className="btn btn-primary btn-lg" onClick={() => navigate("/collect")}>
            <Upload className="h-4.5 w-4.5" /> Import files
          </button>
        ) : (
          <>
            <button className="btn btn-primary btn-lg" onClick={() => navigate("/library")}>
              <Images className="h-4.5 w-4.5" /> Open library
            </button>
            <button className="btn btn-lamp btn-lg" onClick={() => navigate("/collect")}>Import files</button>
          </>
        )}
        <button className="btn btn-lamp btn-lg" onClick={doExport} disabled={!!exporting}>
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />} Export
        </button>
        <button className="btn btn-lamp btn-lg" onClick={() => navigate("/session")}>Edit info</button>
        <button className="btn btn-lamp btn-lg" onClick={close}>Close case</button>
        <button className="btn btn-lamp btn-lg" onClick={onNew}><Plus className="h-4 w-4" /> New case</button>
      </div>
      {c.evidence_count > 0 && <Latest count={c.evidence_count} />}
    </div>
  );
}

/** The newest evidence, straight from the library. A click opens the item. */
function Latest({ count }: { count: number }) {
  const setOpenEvidence = useUi((s) => s.setOpenEvidence);
  const { data } = useQuery({
    queryKey: ["evidence", "latest", count], // more items, same case: keep the old strip until the new one is here
    queryFn: () => get<{ items: LibraryItem[] }>("/api/evidence?limit=16&desc=true"),
    placeholderData: keepPreviousData,
  });
  return (
    <ul className="mt-7 flex h-24 gap-2 overflow-hidden" aria-label="Newest evidence">
      {data?.items.map((it) => (
        <li key={it.id} className="shrink-0">
          <button className="block h-24 w-32 overflow-hidden rounded-md focus-visible:-outline-offset-2" onClick={() => setOpenEvidence(it.id)} aria-label={`Open ${it.original_name}`} title={it.original_name}>
            <Thumb id={it.id} kind={it.kind} hasThumb={it.has_thumb} className="h-full w-full" />
          </button>
        </li>
      ))}
    </ul>
  );
}

const KIND_NAMES: Record<string, [string, string]> = {
  image: ["photo or image", "photos and images"],
  video: ["video", "videos"],
  audio: ["audio file", "audio files"],
  document: ["document", "documents"],
  webcapture: ["page capture", "page captures"],
  model3d: ["3D model", "3D models"],
  other: ["other file", "other files"],
};

function CaseFacts({ c }: { c: CaseInfo }) {
  const { data: exports } = useQuery({ queryKey: ["exports", c.path], queryFn: () => get<{ name: string; size: number }[]>("/api/cases/current/exports") });
  const kinds = Object.entries(c.evidence_by_kind).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  const fact = (key: string, n: number, what: string) => (
    <div key={key} className="flex flex-col-reverse justify-end">
      <dt className="mt-1 text-[13px] text-muted">{what}</dt>
      <dd className="font-display text-[44px] leading-none font-extrabold">{n.toLocaleString("en-US")}</dd>
    </div>
  );
  return (
    <section aria-label="Case contents">
      <dl className="flex flex-wrap gap-x-12 gap-y-5">
        {kinds.map(([k, n]) => fact(k, n ?? 0, (KIND_NAMES[k] ?? KIND_NAMES.other)[n === 1 ? 0 : 1]))}
        {fact("posts", c.post_count, c.post_count === 1 ? "post" : "posts")}
        {fact("log", c.log_count, "log entries, hash-chained")}
      </dl>
      <div className="mono mt-4 truncate text-faint" title={c.path}>{c.path}</div>
      {exports && exports.length > 0 && (
        <div className="mt-5 max-w-3xl">
          <h2 className="mb-2 text-[15px] font-semibold">Exports</h2>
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
      await caseChanged(qc);
      toast.success("Case opened", c.name);
      navigate(c.evidence_count ? "/library" : "/collect");
    },
    onError: (e) => toast.error("Could not open case", errorMessage(e)),
  });

  const all: CaseSummary[] = [...(data?.recent ?? []), ...(data?.in_root ?? [])];

  return (
    <Section title="Open a case" className="flex flex-col">
      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : all.length === 0 ? (
        <EmptyState icon={<FolderOpen className="h-8 w-8" strokeWidth={1.4} />} title="No cases yet" body={<>New cases are created in <span className="mono">{data?.cases_root}</span></>} />
      ) : (
        <ul className="-mx-2 max-h-[26rem] space-y-0.5 overflow-y-auto" data-testid="case-list">
          {all.map((c) => {
            const isCurrent = data?.current === c.path;
            return (
              <li key={c.path}>
                <button
                  className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-raised disabled:cursor-default"
                  disabled={isCurrent || !!c.error || open.isPending}
                  onClick={() => open.mutate(c.path)}
                >
                  <CaseMark path={c.path} on={isCurrent} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-semibold">{c.name}</div>
                    {/* truncate from the left so the distinguishing folder name stays visible */}
                    <div className="mono truncate text-left text-faint [direction:rtl]" title={c.path}>
                      <bdi>{c.path}</bdi>
                    </div>
                  </div>
                  <div className="shrink-0 text-right text-xs text-faint">
                    {c.error ? <span className="text-danger">{c.error}</span> : isCurrent ? <span className="text-accent">Open now</span> : plural(c.evidence_count ?? 0, "item")}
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
      await caseChanged(qc);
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
