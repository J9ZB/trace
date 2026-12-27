import { useQuery } from "@tanstack/react-query";
import { get, post, type Coverage, type Job } from "./api";
import { toast, useJobs } from "./stores";
import { errorMessage } from "./format";
import { tr } from "@/lib/i18n";

export function useCoverage(enabled: boolean) {
  return useQuery({ queryKey: ["analysis", "coverage"], queryFn: () => get<Coverage>("/api/analysis/coverage"), enabled });
}

/** The analysis job currently queued or running, if any (from the WebSocket-fed store). */
export function useRunningAnalysis(): Job | undefined {
  return useJobs((s) => Object.values(s.jobs).find((j) => j.type === "analysis.run" && (j.status === "running" || j.status === "queued")));
}

export async function startAnalysis(force = false): Promise<Job | null> {
  try {
    const job = await post<Job>("/api/analysis/run", { force });
    useJobs.getState().upsert(job);
    toast.info(force ? tr("Reading all files again") : tr("Started"), tr("Progress is shown in the bar below."));
    return job;
  } catch (e) {
    toast.error(tr("Could not start"), errorMessage(e));
    return null;
  }
}
