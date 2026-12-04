import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, FileWarning, FolderInput, FolderUp, HardDriveUpload, Loader2, Upload } from "lucide-react";
import { post, uploadWithProgress, type ImportReport, type Job } from "@/lib/api";
import { waitForJob } from "@/lib/ws";
import { toast, useJobs } from "@/lib/stores";
import { Link } from "react-router-dom";
import { errorMessage, formatBytes, plural, shortHash } from "@/lib/format";
import { PageHeader, ProgressBar, Section, Stat } from "@/components/ui";
import { JobProgress } from "@/components/JobProgress";
import { KindChip } from "@/components/evidence";
import { filesFromDrop, filesFromInput, type PickedFile } from "./collectFiles";

const FUTURE_TABS = [
  { label: "Facebook export", phase: 2 },
  { label: "Instagram / TikTok export", phase: 2 },
  { label: "URL capture", phase: 2 },
  { label: "Manual post entry", phase: 2 },
];

type Stage =
  | { kind: "idle" }
  | { kind: "uploading"; done: number; total: number; bytes: number; totalBytes: number }
  | { kind: "importing"; jobId: string }
  | { kind: "report"; report: ImportReport }
  | { kind: "error"; message: string };

export function CollectPage() {
  return (
    <>
      <PageHeader title="Collect" subtitle="Evidence intake. Every file is copied into the case, hashed (SHA-256 + MD5) and logged. Your originals are never modified." />
      <div className="mx-auto max-w-6xl p-6">
        <div className="mb-5 flex gap-1 border-b border-line" role="tablist">
          <button role="tab" aria-selected className="-mb-px border-b-2 border-accent px-3 py-2 text-[13px] font-medium text-accent">
            From device
          </button>
          {import.meta.env.DEV &&
            FUTURE_TABS.map((t) => (
              <span key={t.label} className="px-3 py-2 text-[13px] text-faint opacity-60" title={`Coming in phase ${t.phase} (dev build only)`}>
                {t.label} <span className="chip bg-raised text-[10px]">P{t.phase}</span>
              </span>
            ))}
        </div>
        <FromDevice />
      </div>
    </>
  );
}

function FromDevice() {
  const qc = useQueryClient();
  const filesRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [drag, setDrag] = useState(false);
  const [paths, setPaths] = useState("");
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const busy = stage.kind === "uploading" || stage.kind === "importing";

  const finishJob = async (job: Job) => {
    setStage({ kind: "importing", jobId: job.id });
    const done = await waitForJob<ImportReport>(job.id);
    if (done.status === "done" && done.result) {
      setStage({ kind: "report", report: done.result });
      const c = done.result.counts;
      toast.success("Import finished", `${c.imported} imported · ${c.duplicates} duplicates · ${c.skipped} skipped`);
    } else setStage({ kind: "error", message: done.status === "cancelled" ? "Import cancelled. Files imported before cancelling are kept." : done.error ?? "Import failed" });
    void qc.invalidateQueries();
  };

  const uploadFiles = async (picked: PickedFile[]) => {
    if (picked.length === 0 || busy) return;
    const totalBytes = picked.reduce((a, p) => a + p.file.size, 0);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let batch: string | null = null;
    try {
      batch = (await post<{ batch_id: string }>("/api/evidence/uploads")).batch_id;
      let sent = 0;
      for (let i = 0; i < picked.length; i++) {
        const p = picked[i];
        setStage({ kind: "uploading", done: i, total: picked.length, bytes: sent, totalBytes });
        const form = new FormData();
        form.append("file", p.file, p.file.name);
        form.append("relative_path", p.relativePath);
        form.append("last_modified", String(p.file.lastModified));
        await uploadWithProgress(
          `/api/evidence/uploads/${batch}/files`,
          form,
          (loaded) => setStage({ kind: "uploading", done: i, total: picked.length, bytes: sent + loaded, totalBytes }),
          ctrl.signal,
        );
        sent += p.file.size;
      }
      await finishJob(await post<Job>(`/api/evidence/uploads/${batch}/commit`));
    } catch (e) {
      if (batch) void fetch(`/api/evidence/uploads/${batch}`, { method: "DELETE" });
      setStage({ kind: "error", message: errorMessage(e) });
    } finally {
      abortRef.current = null;
    }
  };

  const importPaths = async () => {
    const list = paths.split(/\r?\n/).map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
    if (!list.length) return;
    try {
      await finishJob(await post<Job>("/api/evidence/import-paths", { paths: list }));
    } catch (e) {
      setStage({ kind: "error", message: errorMessage(e) });
    }
  };

  return (
    <div className="space-y-5">
      <div
        data-testid="dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={async (e) => {
          e.preventDefault();
          setDrag(false);
          if (busy) return;
          void uploadFiles(await filesFromDrop(e.dataTransfer));
        }}
        className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors ${
          drag ? "border-accent bg-accent/8" : "border-line-strong bg-panel"
        }`}
      >
        <HardDriveUpload className={`h-10 w-10 ${drag ? "text-accent" : "text-faint"}`} strokeWidth={1.3} />
        <div className="mt-3 text-[15px] font-medium">Drop files or folders here</div>
        <div className="mt-1 text-[13px] text-muted">Folders are imported recursively. File type is detected from content, not from the extension.</div>
        <div className="mt-5 flex gap-2">
          <input ref={filesRef} type="file" multiple className="hidden" data-testid="file-input" onChange={(e) => { void uploadFiles(filesFromInput(e.target.files)); e.target.value = ""; }} />
          <input
            ref={folderRef}
            type="file"
            className="hidden"
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(e) => { void uploadFiles(filesFromInput(e.target.files)); e.target.value = ""; }}
          />
          <button className="btn btn-primary" disabled={busy} onClick={() => filesRef.current?.click()}>
            <Upload className="h-4 w-4" /> Choose files
          </button>
          <button className="btn" disabled={busy} onClick={() => folderRef.current?.click()}>
            <FolderUp className="h-4 w-4" /> Choose folder
          </button>
        </div>
      </div>

      <Section title="Import from a path on this PC" actions={<span className="text-[11px] text-faint">Best for very large folders — nothing is uploaded, files are read in place.</span>}>
        <div className="flex gap-2">
          <textarea
            className="input h-auto min-h-[60px] py-2 font-mono text-xs"
            placeholder={"One file or folder path per line, e.g.\nC:\\Users\\me\\Downloads\\evidence"}
            value={paths}
            onChange={(e) => setPaths(e.target.value)}
            rows={3}
          />
          <button className="btn self-start" disabled={busy || !paths.trim()} onClick={importPaths}>
            <FolderInput className="h-4 w-4" /> Import
          </button>
        </div>
      </Section>

      {stage.kind === "uploading" && (
        <div className="panel p-4 text-xs text-muted">
          <div className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            <span className="flex-1">
              Uploading {stage.done + 1} of {stage.total} · {formatBytes(stage.bytes)} / {formatBytes(stage.totalBytes)}
            </span>
            <button className="btn btn-ghost btn-sm" onClick={() => abortRef.current?.abort()}>Cancel</button>
          </div>
          <ProgressBar value={stage.totalBytes ? stage.bytes / stage.totalBytes : 0} className="mt-2" />
        </div>
      )}
      {stage.kind === "importing" && (
        <div className="panel p-4 pt-0">
          <JobProgress jobId={stage.jobId} />
        </div>
      )}
      {stage.kind === "error" && (
        <div className="rounded-lg border border-danger/40 bg-danger/10 p-4 text-[13px]">
          <div className="font-medium text-danger">Import did not complete</div>
          <div className="mt-1 text-muted">{stage.message}</div>
        </div>
      )}
      {stage.kind === "report" && <Report report={stage.report} onDismiss={() => setStage({ kind: "idle" })} />}
    </div>
  );
}

function Report({ report, onDismiss }: { report: ImportReport; onDismiss: () => void }) {
  const c = report.counts;
  return (
    <Section
      title="Import report"
      actions={
        <button className="btn btn-ghost btn-sm" onClick={onDismiss}>
          Dismiss
        </button>
      }
    >
      <div data-testid="import-report">
        <div className="grid gap-3 sm:grid-cols-4">
          <Stat label="Files seen" value={c.total} />
          <Stat label="Imported" value={<span className="text-ok">{c.imported}</span>} />
          <Stat label="Duplicates (by hash)" value={<span className={c.duplicates ? "text-warn" : ""}>{c.duplicates}</span>} hint="Already in this case — not copied again" />
          <Stat label="Skipped" value={<span className={c.skipped ? "text-danger" : ""}>{c.skipped}</span>} />
        </div>
        {report.analysis_job && <AnalysisFollowup jobId={report.analysis_job} />}

        {report.imported.length > 0 && (
          <ReportTable icon={<CheckCircle2 className="h-4 w-4 text-ok" />} title={plural(report.imported.length, "file") + " imported"}>
            <thead>
              <tr><Th>ID</Th><Th>Name</Th><Th>Kind</Th><Th>Type</Th><Th>Size</Th><Th>SHA-256</Th></tr>
            </thead>
            <tbody>
              {report.imported.map((r) => (
                <tr key={r.id} className="border-t border-line">
                  <Td className="tabular-nums text-faint">{r.id}</Td>
                  <Td className="max-w-64 truncate" title={r.name}>{r.name}</Td>
                  <Td><KindChip kind={r.kind} /></Td>
                  <Td className="text-muted">{r.mime}</Td>
                  <Td className="tabular-nums text-muted">{formatBytes(r.size)}</Td>
                  <Td className="mono"><HashCell hash={r.sha256} /></Td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        )}
        {report.duplicates.length > 0 && (
          <ReportTable icon={<Copy className="h-4 w-4 text-warn" />} title={plural(report.duplicates.length, "duplicate")}>
            <thead>
              <tr><Th>Name</Th><Th>Same bytes as evidence #</Th><Th>SHA-256</Th></tr>
            </thead>
            <tbody>
              {report.duplicates.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  <Td className="max-w-80 truncate" title={r.path}>{r.name}</Td>
                  <Td className="tabular-nums">{r.existing_id}</Td>
                  <Td className="mono"><HashCell hash={r.sha256} /></Td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        )}
        {report.skipped.length > 0 && (
          <ReportTable icon={<FileWarning className="h-4 w-4 text-danger" />} title={plural(report.skipped.length, "file") + " skipped"}>
            <thead>
              <tr><Th>Name</Th><Th>Path</Th><Th>Reason</Th></tr>
            </thead>
            <tbody>
              {report.skipped.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  <Td>{r.name}</Td>
                  <Td className="mono max-w-80 truncate text-faint" title={r.path}>{r.path}</Td>
                  <Td className="text-danger">{r.reason}</Td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        )}
      </div>
    </Section>
  );
}

function AnalysisFollowup({ jobId }: { jobId: string }) {
  const job = useJobs((s) => s.jobs[jobId]);
  const active = !job || job.status === "queued" || job.status === "running";
  return (
    <div className="mt-3 flex items-center gap-3 rounded-md border border-line bg-panel-2 px-3 py-2 text-xs" data-testid="import-analysis">
      {active ? <Loader2 className="h-4 w-4 animate-spin text-accent" /> : job.status === "done" ? <CheckCircle2 className="h-4 w-4 text-ok" /> : <FileWarning className="h-4 w-4 text-danger" />}
      <span className="min-w-0 flex-1 truncate text-muted">
        {active ? `Metadata analysis: ${job?.message ?? "queued"}` : job.status === "done" ? "Metadata analysis finished" : `Metadata analysis ${job.status}: ${job.error ?? job.message}`}
      </span>
      {active && job && <ProgressBar value={job.progress} className="w-40" />}
      {!active && (
        <>
          <Link to="/library" className="btn btn-sm">Open Library</Link>
          <Link to="/analysis" className="btn btn-sm">Open Analysis</Link>
        </>
      )}
    </div>
  );
}

function ReportTable({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="mt-5">
      <div className="mb-2 flex items-center gap-2 text-[13px] font-medium">{icon}{title}</div>
      <div className="max-h-96 overflow-auto rounded-md border border-line">
        <table className="w-full text-left text-xs">{children}</table>
      </div>
    </div>
  );
}

const Th = ({ children }: { children: React.ReactNode }) => (
  <th className="sticky top-0 bg-panel-2 px-3 py-2 text-[11px] font-medium text-faint">{children}</th>
);
const Td = ({ children, className = "", title }: { children: React.ReactNode; className?: string; title?: string }) => (
  <td className={`px-3 py-1.5 ${className}`} title={title}>{children}</td>
);

function HashCell({ hash }: { hash: string }) {
  return (
    <button
      className="hover:text-accent"
      title={`${hash}\nClick to copy`}
      onClick={() => {
        void navigator.clipboard.writeText(hash);
        toast.info("SHA-256 copied");
      }}
    >
      {shortHash(hash, 16)}
    </button>
  );
}
