import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, FileArchive, FolderInput, FolderUp, Loader2 } from "lucide-react";
import { post, type Job, type PlatformImportResult } from "@/lib/api";
import { uploadBatch, type UploadProgress } from "@/lib/upload";
import { waitForJob } from "@/lib/ws";
import { toast } from "@/lib/stores";
import { useDisplayZone } from "@/lib/queries";
import { platformLabel, useAccounts } from "@/lib/accounts";
import { errorMessage, formatBytes, plural } from "@/lib/format";
import { formatTime } from "@/lib/time";
import { ProgressBar, Section, Stat } from "@/components/ui";
import { JobProgress } from "@/components/JobProgress";
import { filesFromInput } from "./collectFiles";
import { AnalysisFollowup } from "./AnalysisFollowup";

const HOWTO: Record<string, string> = {
  facebook:
    "Facebook → Settings & privacy → Accounts Centre → Your information and permissions → Download your information. Choose Format: JSON and Media quality: High. Select the downloaded .zip here (or the folder you extracted it to).",
  instagram:
    "Instagram → Settings → Accounts Centre → Your information and permissions → Download your information. Choose Format: JSON. Select the .zip or the extracted folder.",
  tiktok:
    "TikTok → Settings and privacy → Account → Download your data. Choose File format: JSON. Select the .zip or the extracted user_data_tiktok.json folder. TikTok exports contain post details and links, not the video files.",
};

type Stage =
  | { kind: "idle" }
  | ({ kind: "uploading" } & UploadProgress)
  | { kind: "importing"; jobId: string }
  | { kind: "done"; result: PlatformImportResult }
  | { kind: "error"; message: string };

export function PlatformExportTab({ platforms }: { platforms: string[] }) {
  const qc = useQueryClient();
  const [platform, setPlatform] = useState(platforms[0]);
  const [accountId, setAccountId] = useState<string>("");
  const [path, setPath] = useState("");
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const zipRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const { data: accounts } = useAccounts();
  const mine = (accounts ?? []).filter((a) => a.platform === platform);
  const busy = stage.kind === "uploading" || stage.kind === "importing";
  const label = platformLabel(platform);

  const run = async (body: { batch_id?: string; path?: string }) => {
    const job = await post<Job>("/api/collect/platform-export", { platform, account_id: accountId ? Number(accountId) : null, ...body });
    setStage({ kind: "importing", jobId: job.id });
    const done = await waitForJob<PlatformImportResult>(job.id);
    void qc.invalidateQueries();
    if (done.status === "done" && done.result) {
      setStage({ kind: "done", result: done.result });
      const c = done.result.counts;
      toast.success(`${label} export imported`, `${plural(c.posts_new, "new post")} · ${plural(c.media_imported, "media file")}`);
    } else setStage({ kind: "error", message: done.status === "cancelled" ? "Import cancelled. Items recorded before cancelling are kept." : done.error ?? "Import failed" });
  };

  const upload = async (files: FileList | null) => {
    const picked = filesFromInput(files);
    if (!picked.length || busy) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const batch = await uploadBatch(picked, (p) => setStage({ kind: "uploading", ...p }), ctrl.signal);
      await run({ batch_id: batch });
    } catch (e) {
      setStage({ kind: "error", message: errorMessage(e) });
    } finally {
      abortRef.current = null;
    }
  };

  return (
    <div className="space-y-5">
      <Section
        title={platforms.length > 1 ? "Platform export" : `${label} export`}
        actions={
          platforms.length > 1 ? (
            <div className="flex rounded-md border border-line-strong p-0.5" role="radiogroup" aria-label="Platform">
              {platforms.map((p) => (
                <button
                  key={p}
                  role="radio"
                  aria-checked={platform === p}
                  disabled={busy}
                  onClick={() => {
                    setPlatform(p);
                    setAccountId("");
                    setStage({ kind: "idle" });
                  }}
                  className={`rounded px-3 py-1 text-xs ${platform === p ? "bg-raised text-accent" : "text-muted"}`}
                >
                  {platformLabel(p)}
                </button>
              ))}
            </div>
          ) : undefined
        }
      >
        <p className="mb-4 text-[13px] leading-relaxed text-muted">{HOWTO[platform]}</p>
        <div className="grid gap-4 md:grid-cols-[1fr_1fr]">
          <label className="block">
            <span className="label">Subject account</span>
            <select className="input" value={accountId} onChange={(e) => setAccountId(e.target.value)} disabled={busy} aria-label="Subject account">
              <option value="">Detect from the export's profile information</option>
              {mine.map((a) => (
                <option key={a.id} value={a.id}>
                  @{a.handle}
                  {a.display_name ? ` (${a.display_name})` : ""}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-[11px] text-faint">Posts and media are linked to this account. Re-importing the same export adds nothing new.</span>
          </label>
          <div>
            <span className="label">Export</span>
            <div className="flex flex-wrap gap-2">
              <input ref={zipRef} type="file" accept=".zip,application/zip" className="hidden" data-testid="export-zip-input" onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} />
              <input ref={folderRef} type="file" className="hidden" data-testid="export-folder-input" {...({ webkitdirectory: "", directory: "" } as Record<string, string>)} onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} />
              <button className="btn btn-primary" disabled={busy} onClick={() => zipRef.current?.click()}>
                <FileArchive className="h-4 w-4" /> Choose .zip
              </button>
              <button className="btn" disabled={busy} onClick={() => folderRef.current?.click()}>
                <FolderUp className="h-4 w-4" /> Choose extracted folder
              </button>
            </div>
          </div>
        </div>
        <div className="mt-4 flex gap-2 border-t border-line pt-4">
          <input
            className="input font-mono text-xs"
            placeholder={`…or a path on this PC, e.g. C:\\Users\\me\\Downloads\\${platform}-export.zip`}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            aria-label="Export path"
          />
          <button
            className="btn"
            disabled={busy || !path.trim()}
            onClick={async () => {
              try {
                await run({ path: path.trim().replace(/^"|"$/g, "") });
              } catch (e) {
                setStage({ kind: "error", message: errorMessage(e) });
              }
            }}
          >
            <FolderInput className="h-4 w-4" /> Import from path
          </button>
        </div>
      </Section>

      {stage.kind === "uploading" && (
        <div className="panel p-4 text-xs text-muted">
          <div className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            <span className="flex-1">
              Uploading {Math.min(stage.done + 1, stage.total)} of {stage.total} · {formatBytes(stage.bytes)} / {formatBytes(stage.totalBytes)}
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
        <div className="rounded-lg border border-danger/40 bg-danger/10 p-4 text-[13px]" data-testid="export-error">
          <div className="font-medium text-danger">{label} export was not imported</div>
          <div className="mt-1 text-muted">{stage.message}</div>
        </div>
      )}
      {stage.kind === "done" && <ExportReport r={stage.result} onDismiss={() => setStage({ kind: "idle" })} />}
    </div>
  );
}

function ExportReport({ r, onDismiss }: { r: PlatformImportResult; onDismiss: () => void }) {
  const zone = useDisplayZone();
  const c = r.counts;
  return (
    <Section title={`${r.label} import report`} actions={<button className="btn btn-ghost btn-sm" onClick={onDismiss}>Dismiss</button>}>
      <div className="space-y-4" data-testid="export-report">
        <div className="grid gap-3 sm:grid-cols-5">
          <Stat label="New posts" value={<span className="text-ok">{c.posts_new}</span>} hint={c.posts_existing ? `${c.posts_existing} already in the case` : `${c.posts_found} found`} />
          <Stat label="Media imported" value={c.media_imported} hint={`${c.media_files} file(s) referenced`} />
          <Stat label="Already in case" value={c.media_duplicates} hint="Same SHA-256 — linked, not copied" />
          <Stat label="Missing media" value={<span className={c.media_missing ? "text-warn" : ""}>{c.media_missing}</span>} hint="Listed in the JSON, file not in the export" />
          <Stat label="JSON files read" value={c.source_files} hint="Kept as evidence" />
        </div>
        <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
          <dt className="text-muted">Account</dt>
          <dd>
            @{r.account.handle}
            {r.account.display_name ? ` · ${r.account.display_name}` : ""} {r.account.created && <span className="chip ml-1 bg-accent/15 text-accent">new</span>}
          </dd>
          <dt className="text-muted">Source</dt>
          <dd className="min-w-0">
            <span className="mono break-all">{r.source.name}</span>
            {r.source.sha256 && <div className="mono text-[11px] break-all text-faint">SHA-256 {r.source.sha256}</div>}
          </dd>
          <dt className="text-muted">Layout</dt>
          <dd className="text-muted">{r.layout || "—"}</dd>
        </dl>
        {r.analysis_job && <AnalysisFollowup jobId={r.analysis_job} />}
        {r.warnings.length > 0 && (
          <div className="flex gap-2 rounded-md border border-warn/40 bg-warn/10 p-3 text-xs text-warn">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <div className="space-y-1">{r.warnings.map((w, i) => <div key={i}>{w}</div>)}</div>
          </div>
        )}
        {r.missing.length > 0 && (
          <details className="rounded-md border border-line bg-panel-2 p-3 text-xs">
            <summary className="cursor-pointer text-muted">{plural(r.missing.length, "media file")} listed in the export but not found</summary>
            <ul className="mono mt-2 space-y-0.5 text-faint">{r.missing.map((m, i) => <li key={i}>{m.uri}</li>)}</ul>
          </details>
        )}
        {r.posts.length > 0 && (
          <div>
            <div className="mb-2 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-ok" />
              <span className="text-[13px] font-medium">{plural(c.posts_new, "new post")}</span>
              <span className="flex-1" />
              <Link className="btn btn-sm" to={`/library?view=posts&account=${r.account.id}`}>Open posts in Library</Link>
            </div>
            <div className="max-h-80 overflow-auto rounded-md border border-line">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-panel-2 text-[11px] text-faint">
                  <tr><th className="px-3 py-1.5 font-medium">Posted</th><th className="px-3 py-1.5 font-medium">Kind</th><th className="px-3 py-1.5 font-medium">Text</th><th className="px-3 py-1.5 font-medium">Media</th></tr>
                </thead>
                <tbody>
                  {r.posts.map((p) => (
                    <tr key={p.id} className="border-t border-line">
                      <td className="mono px-3 py-1.5 whitespace-nowrap">{p.posted_at_utc ? formatTime(p.posted_at_utc, zone, { seconds: false }) : "—"}</td>
                      <td className="px-3 py-1.5">{p.kind}</td>
                      <td className="max-w-md truncate px-3 py-1.5" dir="auto">{p.title && p.kind === "album" ? <b className="mr-1">{p.title}</b> : null}{p.text || <span className="text-faint">(no text)</span>}</td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-muted">{p.media}{p.missing ? <span className="text-warn"> ({p.missing} missing)</span> : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}
