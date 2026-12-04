import { CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { startAnalysis, useCoverage, useRunningAnalysis } from "@/lib/analysis";
import { ProgressBar } from "./ui";

/** Sidebar block: analysis coverage, "Update analysis" button, live progress. */
export function AnalysisStatus() {
  const { data } = useCoverage(true);
  const running = useRunningAnalysis();
  if (!data) return null;
  const pct = Math.round(data.fraction * 100);

  return (
    <div className="rounded-md border border-line bg-bg p-2.5" data-testid="analysis-status">
      <div className="mb-1.5 flex items-center justify-between text-[11px]">
        <span className="font-medium text-muted">Analysis coverage</span>
        <span className="tabular-nums text-faint">
          {data.analysed}/{data.total} · {pct}%
        </span>
      </div>
      <ProgressBar value={running ? running.progress : data.fraction} />
      <div className="mt-2 flex items-center gap-2">
        {running ? (
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] text-accent">
            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
            <span className="truncate" title={running.message}>{running.message || "Analysing…"}</span>
          </span>
        ) : data.pending === 0 ? (
          <span className="flex flex-1 items-center gap-1.5 text-[11px] text-ok">
            <CheckCircle2 className="h-3 w-3" /> Analysis up to date
          </span>
        ) : (
          <span className="flex-1 text-[11px] text-warn">{data.pending} item(s) not analysed</span>
        )}
        {!running && data.pending > 0 && (
          <button className="btn btn-sm h-6 px-2 text-[11px]" onClick={() => startAnalysis(false)}>
            <RefreshCw className="h-3 w-3" /> Update analysis
          </button>
        )}
      </div>
    </div>
  );
}
