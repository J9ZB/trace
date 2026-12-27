import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, FileWarning, FolderInput, FolderUp, HardDriveUpload, Loader2, Upload } from "lucide-react";
import { post, type ImportReport, type Job } from "@/lib/api";
import { uploadBatch } from "@/lib/upload";
import { waitForJob } from "@/lib/ws";
import { toast } from "@/lib/stores";
import { useSearchParams } from "react-router-dom";
import { PlatformExportTab } from "./PlatformExportTab";
import { CaptureTab } from "./CaptureTab";
import { ManualPostTab } from "./ManualPostTab";
import { AnalysisFollowup } from "./AnalysisFollowup";
import { errorMessage, formatBytes, plural, shortHash } from "@/lib/format";
import { PageHeader, ProgressBar, Section, Stat } from "@/components/ui";
import { JobProgress } from "@/components/JobProgress";
import { KindChip } from "@/components/evidence";
import { filesFromDrop, filesFromInput, type PickedFile } from "./collectFiles";
import { tr, tx } from "@/lib/i18n";
import { serverText } from "@/lib/serverText";

const TABS = [
  { id: "device", label: tr("From device") },
  { id: "facebook", label: tr("Facebook export") },
  { id: "instagram", label: tr("Instagram / TikTok export") },
  { id: "url", label: tr("Web page") },
  { id: "manual", label: tr("Add a post") },
] as const;
type TabId = (typeof TABS)[number]["id"];

type Stage =
  | { kind: "idle" }
  | { kind: "uploading"; done: number; total: number; bytes: number; totalBytes: number }
  | { kind: "importing"; jobId: string }
  | { kind: "report"; report: ImportReport }
  | { kind: "error"; message: string };

export function CollectPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get("tab"))?.id ?? "device") as TabId;
  return (
    <>
      <PageHeader title={tr("Import")} subtitle={tr("Add files, a social media export, a web page or a post. Trace makes its own copy, so your files are never changed.")} />
      <div className="mx-auto max-w-6xl p-6">
        <div className="mb-5 flex gap-1 border-b border-line" role="tablist" aria-label={tr("What to import")}>
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setParams(t.id === "device" ? {} : { tab: t.id }, { replace: true })}
              className={`-mb-px border-b-2 px-3 py-2 text-[13px] ${tab === t.id ? "border-accent font-medium text-accent" : "border-transparent text-muted hover:text-fg"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {tab === "device" && <FromDevice />}
        {tab === "facebook" && <PlatformExportTab key="fb" platforms={["facebook"]} />}
        {tab === "instagram" && <PlatformExportTab key="ig" platforms={["instagram", "tiktok"]} />}
        {tab === "url" && <CaptureTab />}
        {tab === "manual" && <ManualPostTab />}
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
      toast.success(tr("Import finished"), tr("{0} imported · {1} duplicates · {2} skipped", c.imported, c.duplicates, c.skipped));
    } else setStage({ kind: "error", message: done.status === "cancelled" ? tr("Import cancelled. Files imported before cancelling are kept.") : done.error ?? tr("Import failed") });
    void qc.invalidateQueries();
  };

  const uploadFiles = async (picked: PickedFile[]) => {
    if (picked.length === 0 || busy) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const batch = await uploadBatch(picked, (p) => setStage({ kind: "uploading", ...p }), ctrl.signal);
      await finishJob(await post<Job>(`/api/evidence/uploads/${batch}/commit`));
    } catch (e) {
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
        <div className="mt-3 text-[15px] font-medium">{tr("Drop files or folders here")}</div>
        <div className="mt-1 text-[13px] text-muted">{tr("Subfolders are included. Pictures, videos, sound, documents and any other file.")}</div>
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
            <Upload className="h-4 w-4" />{tr(" Choose files")}
          </button>
          <button className="btn" disabled={busy} onClick={() => folderRef.current?.click()}>
            <FolderUp className="h-4 w-4" />{tr(" Choose folder")}
          </button>
        </div>
      </div>

      <Section title={tr("Import from a folder path")} actions={<span className="text-xs text-faint">{tr("Faster for very large folders.")}</span>}>
        <div className="flex gap-2">
          <textarea
            className="input h-auto min-h-[60px] py-2 font-mono text-xs"
            placeholder={tr("One file or folder path per line, e.g.\nC:\\Users\\me\\Pictures\\trip")}
            value={paths}
            onChange={(e) => setPaths(e.target.value)}
            rows={3}
          />
          <button className="btn self-start" disabled={busy || !paths.trim()} onClick={importPaths}>
            <FolderInput className="h-4 w-4" />{tr(" Import")}
          </button>
        </div>
      </Section>

      {stage.kind === "uploading" && (
        <div className="panel p-4 text-xs text-muted">
          <div className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            <span className="flex-1">
              {tx("Uploading {0} of {1} · {2} / {3}", stage.done + 1, stage.total, formatBytes(stage.bytes), formatBytes(stage.totalBytes))}
            </span>
            <button className="btn btn-ghost btn-sm" onClick={() => abortRef.current?.abort()}>{tr("Cancel")}</button>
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
          <div className="font-medium text-danger">{tr("The import stopped")}</div>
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
      title={tr("Import report")}
      actions={
        <button className="btn btn-ghost btn-sm" onClick={onDismiss}>
          {tr("Dismiss")}
        </button>
      }
    >
      <div data-testid="import-report">
        <div className="grid gap-3 sm:grid-cols-4">
          <Stat label={tr("Files found")} value={c.total} />
          <Stat label={tr("Imported")} value={<span className="text-ok">{c.imported}</span>} />
          <Stat label={tr("Duplicates")} value={<span className={c.duplicates ? "text-warn" : ""}>{c.duplicates}</span>} hint={tr("Already here, not copied again")} />
          <Stat label={tr("Skipped")} value={<span className={c.skipped ? "text-danger" : ""}>{c.skipped}</span>} />
        </div>
        {report.analysis_job && <AnalysisFollowup jobId={report.analysis_job} />}

        {report.imported.length > 0 && (
          <ReportTable icon={<CheckCircle2 className="h-4 w-4 text-ok" />} title={plural(report.imported.length, "file") + tr(" imported")}>
            <thead>
              <tr><Th>{tr("ID")}</Th><Th>{tr("Name")}</Th><Th>{tr("Kind")}</Th><Th>{tr("Type")}</Th><Th>{tr("Size")}</Th><Th>{tr("SHA-256")}</Th></tr>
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
              <tr><Th>{tr("Name")}</Th><Th>{tr("Same as file #")}</Th><Th>{tr("SHA-256")}</Th></tr>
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
          <ReportTable icon={<FileWarning className="h-4 w-4 text-danger" />} title={plural(report.skipped.length, "file") + tr(" skipped")}>
            <thead>
              <tr><Th>{tr("Name")}</Th><Th>{tr("Path")}</Th><Th>{tr("Reason")}</Th></tr>
            </thead>
            <tbody>
              {report.skipped.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  <Td>{r.name}</Td>
                  <Td className="mono max-w-80 truncate text-faint" title={r.path}>{r.path}</Td>
                  <Td className="text-danger">{serverText(r.reason)}</Td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        )}
      </div>
    </Section>
  );
}

function ReportTable({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="mt-5">
      <div className="mb-2 flex items-center gap-2 text-[13px] font-medium">{icon}{title}</div>
      <div className="max-h-96 overflow-auto rounded-md border border-line">
        <table className="w-full text-start text-xs">{children}</table>
      </div>
    </div>
  );
}

const Th = ({ children }: { children: React.ReactNode }) => (
  <th className="sticky top-0 bg-panel-2 px-3 py-2 text-xs font-medium text-faint">{children}</th>
);
const Td = ({ children, className = "", title }: { children: React.ReactNode; className?: string; title?: string }) => (
  <td className={`px-3 py-1.5 ${className}`} title={title}>{children}</td>
);

function HashCell({ hash }: { hash: string }) {
  return (
    <button
      className="hover:text-accent"
      title={tr("{0}\nClick to copy", hash)}
      onClick={() => {
        void navigator.clipboard.writeText(hash);
        toast.info(tr("SHA-256 copied"));
      }}
    >
      {shortHash(hash, 16)}
    </button>
  );
}
