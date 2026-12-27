import { Link } from "react-router-dom";
import { CheckCircle2, FileWarning, Loader2 } from "lucide-react";
import { useJobs } from "@/lib/stores";
import { ProgressBar } from "@/components/ui";
import { tr } from "@/lib/i18n";

/** Shows the metadata-analysis job that an import queued, then links to Library / Analysis. */
export function AnalysisFollowup({ jobId }: { jobId: string }) {
  const job = useJobs((s) => s.jobs[jobId]);
  const active = !job || job.status === "queued" || job.status === "running";
  return (
    <div className="mt-3 flex items-center gap-3 rounded-md border border-line bg-panel-2 px-3 py-2 text-xs" data-testid="import-analysis">
      {active ? <Loader2 className="h-4 w-4 animate-spin text-accent" /> : job.status === "done" ? <CheckCircle2 className="h-4 w-4 text-ok" /> : <FileWarning className="h-4 w-4 text-danger" />}
      <span className="min-w-0 flex-1 truncate text-muted">
        {active ? tr("Reading metadata: {0}", job?.message ?? tr("queued")) : job.status === "done" ? tr("Metadata is ready") : tr("Reading metadata {0}: {1}", job.status, job.error ?? job.message)}
      </span>
      {active && job && <ProgressBar value={job.progress} className="w-40" />}
      {!active && (
        <>
          <Link to="/library" className="btn btn-sm">{tr("Open Library")}</Link>
          <Link to="/analysis" className="btn btn-sm">{tr("Open Metadata")}</Link>
        </>
      )}
    </div>
  );
}
