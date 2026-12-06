import type { QueryClient } from "@tanstack/react-query";
import type { Job } from "./api";
import { useJobs } from "./stores";

const JOB_LABEL: Record<string, string> = {
  "evidence.import": "Import",
  "case.export": "Case export",
  "case.import": "Case import",
  "analysis.run": "Metadata analysis",
  "scan.ocr": "OCR (Texts)",
  "scan.objects": "Object detection",
};

export function jobLabel(type: string): string {
  return JOB_LABEL[type] ?? type;
}

const FINISHED = new Set(["done", "failed", "cancelled"]);

/** Keeps a WebSocket open to /api/ws, reconnecting with backoff. Returns a stop function. */
export function connectJobsSocket(qc: QueryClient): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let retry = 0;
  let ping: ReturnType<typeof setInterval> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/api/ws`);
    ws.onopen = () => {
      retry = 0;
      useJobs.getState().setConnected(true);
      ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), 20000);
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data as string) as { type: string; job?: Job; jobs?: Job[] };
      if (msg.type === "hello" && msg.jobs) useJobs.getState().replaceAll(msg.jobs);
      if (msg.type === "job" && msg.job) {
        const prev = useJobs.getState().jobs[msg.job.id];
        useJobs.getState().upsert(msg.job);
        if (FINISHED.has(msg.job.status) && (!prev || !FINISHED.has(prev.status))) {
          // anything a job touches may have changed
          void qc.invalidateQueries();
        }
      }
    };
    ws.onclose = () => {
      clearInterval(ping);
      useJobs.getState().setConnected(false);
      if (!stopped) timer = setTimeout(open, Math.min(5000, 300 * 2 ** retry++));
    };
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(ping);
    ws?.close();
  };
}

/** Resolve when a job reaches a final state (uses the WebSocket-fed store, polls as a fallback). */
export function waitForJob<R>(id: string): Promise<Job<R>> {
  return new Promise((resolve) => {
    const check = (job?: Job) => {
      if (job && FINISHED.has(job.status)) {
        unsub();
        clearInterval(poll);
        resolve(job as Job<R>);
      }
    };
    const unsub = useJobs.subscribe((s) => check(s.jobs[id]));
    const poll = setInterval(async () => {
      try {
        const res = await fetch(`/api/jobs/${id}`);
        if (res.ok) {
          const job = (await res.json()) as Job;
          useJobs.getState().upsert(job);
          check(job);
        }
      } catch {
        /* backend restarting */
      }
    }, 2000);
    check(useJobs.getState().jobs[id]);
  });
}
