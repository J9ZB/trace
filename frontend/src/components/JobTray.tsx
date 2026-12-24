import { useState } from "react";
import { useLocation } from "react-router-dom";
import { ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import { useJobs } from "@/lib/stores";
import { post, type Job } from "@/lib/api";
import { jobLabel } from "@/lib/ws";
import { ProgressBar } from "./ui";

const statusColor: Record<Job["status"], string> = {
  queued: "text-faint",
  running: "text-accent",
  done: "text-ok",
  failed: "text-danger",
  cancelled: "text-warn",
};

export function JobTray() {
  const jobMap = useJobs((s) => s.jobs);
  const remove = useJobs((s) => s.remove);
  // null = automatic: expanded while something runs, collapsed when everything has finished
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  // the Audio Lab shows its own progress and needs the corner for its player: stay small and above it
  const { pathname } = useLocation();
  const audio = pathname === "/audio";
  // the timeline has its overview strip there
  const place = audio ? "bottom-14 w-[298px]" : pathname === "/timeline" ? "bottom-14 w-80" : "bottom-4 w-80";
  const jobs = Object.values(jobMap);
  if (jobs.length === 0) return null;

  const sorted = [...jobs].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const active = sorted.filter((j) => j.status === "queued" || j.status === "running");
  const finished = sorted.filter((j) => !active.includes(j));
  const open = userOpen ?? (active.length > 0 && !audio);
  const setOpen = (o: boolean) => setUserOpen(o);

  const clear = async () => {
    await post("/api/jobs/clear");
    remove(finished.map((j) => j.id));
  };

  return (
    <div className={`fixed right-4 z-40 ${place} rounded-lg border border-line-strong bg-panel-2 shadow-2xl shadow-black/50`} data-testid="job-tray">
      <div className="flex h-9 items-center gap-2 border-b border-line px-3">
        {active.length > 0 && <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />}
        <div className="flex-1 text-xs font-medium">
          {active.length > 0
            ? `${active.length} job${active.length > 1 ? "s" : ""} running`
            : `Jobs · ${finished.length} finished${finished.some((j) => j.status === "failed") ? " (some failed)" : ""}`}
        </div>
        {finished.length > 0 && (
          <button className="text-[11px] text-faint hover:text-fg" onClick={clear}>
            Clear finished
          </button>
        )}
        <button className="text-faint hover:text-fg" onClick={() => setOpen(!open)} aria-label={open ? "Collapse" : "Expand"}>
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
        </button>
      </div>
      {open && (
        <ul className="max-h-72 overflow-y-auto">
          {sorted.slice(0, 20).map((j) => (
            <li key={j.id} className="border-b border-line px-3 py-2 last:border-0">
              <div className="flex items-center gap-2">
                <span className="flex-1 truncate text-xs font-medium">{jobLabel(j.type)}</span>
                <span className={`text-[11px] ${statusColor[j.status]}`}>
                  {j.status === "running" ? `${Math.round(j.progress * 100)}%` : j.status}
                </span>
                {(j.status === "running" || j.status === "queued") && (
                  <button className="text-faint hover:text-danger" title="Cancel" aria-label="Cancel job" onClick={() => post(`/api/jobs/${j.id}/cancel`)}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {(j.status === "running" || j.status === "queued") && <ProgressBar value={j.progress} className="mt-1.5" />}
              <div className={`mt-1 truncate text-[11px] ${j.status === "failed" ? "text-danger" : "text-faint"}`} title={j.error ?? j.message}>
                {j.status === "failed" ? j.error : j.message}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
