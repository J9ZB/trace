import { useQuery } from "@tanstack/react-query";
import { get, post, type Coverage, type Job } from "./api";
import { toast, useJobs } from "./stores";
import { errorMessage } from "./format";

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
    toast.info(force ? "Re-analysing all evidence" : "Analysis started", "Progress is shown in the sidebar and the job tray.");
    return job;
  } catch (e) {
    toast.error("Could not start analysis", errorMessage(e));
    return null;
  }
}
