import { CheckCircle2, Loader2 } from "lucide-react";
import { startAnalysis, useCoverage, useRunningAnalysis } from "@/lib/analysis";
import { tr, tx } from "@/lib/i18n";

/** Status bar item: how much of the case has been analysed, and the button to catch up. */
export function AnalysisStatus() {
  const { data } = useCoverage(true);
  const running = useRunningAnalysis();
  if (!data || data.total === 0) return null;
  const count = <span className="tabular-nums">{data.analysed}/{data.total}</span>;

  return (
    <div className="flex h-8 min-w-0 shrink-0 items-center gap-2 px-2 text-xs text-lamp-ink" data-testid="analysis-status">
      {running ? (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden />
          <span title={running.message}>{tr("Analysing")}</span> {count}
        </>
      ) : data.pending === 0 ? (
        <>
          <CheckCircle2 className="h-3.5 w-3.5 text-ok" aria-hidden />
          <span className="sr-only xl:not-sr-only">{tr("Analysis up to date")}</span> {count}
        </>
      ) : (
        <>
          <span className="text-warn">{tx("{0} not analysed", data.pending)}</span>
          <button className="btn btn-sm h-6" onClick={() => startAnalysis(false)}>{tr("Update analysis")}</button>
        </>
      )}
    </div>
  );
}
