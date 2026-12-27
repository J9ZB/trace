import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronUp, Loader2, X } from "lucide-react";
import { useJobs } from "@/lib/stores";
import { post, type Job } from "@/lib/api";
import { jobLabel } from "@/lib/ws";
import { ProgressBar } from "./ui";
import { plural } from "@/lib/format";
import { tr } from "@/lib/i18n";

const statusColor: Record<Job["status"], string> = {
  queued: "text-faint",
  running: "text-accent",
  done: "text-ok",
  failed: "text-danger",
  cancelled: "text-warn",
};

/** Jobs live in the status bar, so they never cover the work. The list opens above the bar when asked for. */
export function JobTray() {
  const jobMap = useJobs((s) => s.jobs);
  const remove = useJobs((s) => s.remove);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [open]);

  const sorted = Object.values(jobMap).sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (sorted.length === 0) return null;
  const active = sorted.filter((j) => j.status === "queued" || j.status === "running");
  const finished = sorted.filter((j) => !active.includes(j));
  const failed = finished.filter((j) => j.status === "failed").length;
  const now = active.find((j) => j.status === "running") ?? active[0];

  const clear = async () => {
    await post("/api/jobs/clear");
    remove(finished.map((j) => j.id));
  };

  return (
    <div
      ref={root}
      className="relative shrink-0"
      data-testid="job-tray"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
      }}
    >
      <button className="flex h-8 items-center gap-2 rounded-md px-2 text-xs text-lamp-ink transition-colors hover:bg-lamp hover:text-fg" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {now ? <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden /> : failed ? <AlertTriangle className="h-3.5 w-3.5 text-danger" aria-hidden /> : <CheckCircle2 className="h-3.5 w-3.5 text-ok" aria-hidden />}
        {now ? (
          <>
            <span className="max-w-40 truncate text-fg">{active.length > 1 ? tr("{0} jobs running", active.length) : jobLabel(now.type)}</span>
            <span className="w-8 text-end tabular-nums">{Math.round(now.progress * 100)}%</span>
          </>
        ) : (
          <span>{failed ? tr("{0} failed", plural(failed, "job")) : tr("Jobs done")}</span>
        )}
        <ChevronUp className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && (
        <section className="absolute end-0 bottom-10 w-88 overflow-hidden rounded-lg border border-line-strong bg-panel-2 shadow-2xl shadow-black/60" aria-label={tr("Jobs")}>
          <div className="flex h-10 items-center border-b border-line px-3">
            <h2 className="flex-1 text-[13px] font-semibold">{tr("Jobs")}</h2>
            {finished.length > 0 && <button className="text-xs text-muted hover:text-fg" onClick={clear}>{tr("Clear finished")}</button>}
          </div>
          <ul className="max-h-80 overflow-y-auto">
            {sorted.slice(0, 20).map((j) => {
              const busy = j.status === "running" || j.status === "queued";
              return (
                <li key={j.id} className="border-b border-line px-3 py-2 last:border-0">
                  <div className="flex items-center gap-2">
                    <span className="flex-1 truncate text-xs font-medium">{jobLabel(j.type)}</span>
                    <span className={`text-xs tabular-nums ${statusColor[j.status]}`}>{j.status === "running" ? `${Math.round(j.progress * 100)}%` : j.status}</span>
                    {busy && (
                      <button className="text-faint hover:text-danger" title={tr("Cancel")} aria-label={tr("Cancel job")} onClick={() => post(`/api/jobs/${j.id}/cancel`)}>
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  {busy && <ProgressBar value={j.progress} className="mt-1.5" />}
                  <div className={`mt-1 text-xs ${j.status === "failed" ? "break-words text-danger" : "truncate text-faint"}`} title={j.error ?? j.message}>
                    {j.status === "failed" ? j.error : j.message}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
