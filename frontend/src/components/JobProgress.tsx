import { X } from "lucide-react";
import { useJobs } from "@/lib/stores";
import { post } from "@/lib/api";
import { ProgressBar } from "./ui";

/** Inline progress for one job, fed by the WebSocket. */
export function JobProgress({ jobId, cancellable = true }: { jobId: string; cancellable?: boolean }) {
  const job = useJobs((s) => s.jobs[jobId]);
  return (
    <div className="mt-4 text-xs text-muted" data-testid="job-progress">
      <div className="flex items-center gap-2">
        <span className="flex-1 truncate">{job?.message ?? "Starting…"}</span>
        <span className="tabular-nums">{Math.round((job?.progress ?? 0) * 100)}%</span>
        {cancellable && (
          <button className="btn btn-ghost btn-sm" onClick={() => post(`/api/jobs/${jobId}/cancel`)}>
            <X className="h-3.5 w-3.5" /> Cancel
          </button>
        )}
      </div>
      <ProgressBar value={job?.progress ?? 0} className="mt-1" />
    </div>
  );
}
