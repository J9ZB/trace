import { AlertTriangle, CheckCircle2, Loader2, Play, RotateCcw, X } from "lucide-react";
import { post, type Job } from "@/lib/api";
import { toast, useJobs } from "@/lib/stores";
import { errorMessage, plural } from "@/lib/format";
import { ProgressBar } from "@/components/ui";

export interface ScanCoverage {
  total: number;
  scanned: number;
  stale: number;
  errors: { evidence_id: number; error: string }[];
}

export interface ScanStatusBase {
  ready: boolean;
  problem: string;
  coverage: ScanCoverage;
  running: boolean;
  sample: { every_s: number; max_frames: number };
}

/** The OCR / object-detection job for this kind that is queued or running, if any. */
export function useRunningScan(kind: "ocr" | "objects"): Job | undefined {
  return useJobs((s) => Object.values(s.jobs).find((j) => j.type === `scan.${kind}` && (j.status === "running" || j.status === "queued")));
}

async function start(kind: "ocr" | "objects", force: boolean) {
  try {
    const job = await post<Job>(kind === "ocr" ? "/api/texts/run" : "/api/objects/run", { force });
    useJobs.getState().upsert(job);
  } catch (e) {
    toast.error(kind === "ocr" ? "Could not start OCR" : "Could not start object detection", errorMessage(e));
  }
}

/** Coverage, live progress and run buttons for one scan kind. */
export function ScanBar({ kind, status, detail }: { kind: "ocr" | "objects"; status: ScanStatusBase; detail: React.ReactNode }) {
  const job = useRunningScan(kind);
  const { coverage: c } = status;
  const pending = c.total - c.scanned;
  const noun = kind === "ocr" ? "read for text" : "scanned for objects";
  if (!status.ready) {
    return (
      <div className="flex items-start gap-2 rounded-md border border-warn/40 bg-warn/5 px-3 py-2.5 text-xs text-warn" data-testid={`${kind}-unavailable`}>
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{status.problem}</span>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-line bg-panel px-3 py-2 text-xs" data-testid={`${kind}-scanbar`}>
      {job ? (
        <span className="flex min-w-0 items-center gap-2 text-accent">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span className="max-w-[28rem] truncate">{job.message || "Starting…"}</span>
          <ProgressBar value={job.progress} className="w-32" />
          <button className="btn btn-ghost btn-sm h-6 px-1.5" onClick={() => post(`/api/jobs/${job.id}/cancel`)} aria-label="Cancel">
            <X className="h-3.5 w-3.5" />
          </button>
        </span>
      ) : pending === 0 && c.total > 0 ? (
        <span className="flex items-center gap-1.5 text-ok">
          <CheckCircle2 className="h-3.5 w-3.5" /> All {c.total} images and videos {noun}
        </span>
      ) : c.total === 0 ? (
        <span className="text-muted">No images or videos in this case yet</span>
      ) : (
        <span className="text-warn">
          {c.scanned} of {c.total} {noun}
          {c.stale > 0 && ` · ${c.stale} with older settings`}
        </span>
      )}
      <span className="text-faint">{detail}</span>
      {c.errors.length > 0 && <span className="text-danger">{plural(c.errors.length, "item")} could not be read</span>}
      <span className="ml-auto flex gap-2">
        {!job && pending > 0 && (
          <button className="btn btn-sm btn-primary" onClick={() => start(kind, false)} data-testid={`${kind}-run`}>
            <Play className="h-3.5 w-3.5" /> {kind === "ocr" ? "Read text" : "Detect objects"} in {pending} {pending === 1 ? "item" : "items"}
          </button>
        )}
        {!job && c.scanned > 0 && (
          <button className="btn btn-sm" onClick={() => start(kind, true)} title="Run again on every image and video">
            <RotateCcw className="h-3.5 w-3.5" /> Run again on all
          </button>
        )}
      </span>
    </div>
  );
}
