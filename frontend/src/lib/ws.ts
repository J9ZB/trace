import type { QueryClient } from "@tanstack/react-query";
import type { Job } from "./api";
import { caseMayHaveChanged } from "./caseSwitch";
import { useJobs } from "./stores";
import { tr } from "@/lib/i18n";
import { localise } from "@/lib/serverText";

const JOB_LABEL: Record<string, string> = {
  "evidence.import": tr("Import"),
  "case.export": tr("Project export"),
  "case.import": tr("Project import"),
  "platform.import": tr("Social media import"),
  "url.capture": tr("Page capture"),
  "analysis.run": tr("Reading metadata"),
  "scan.ocr": tr("Reading text"),
  "scan.objects": tr("Finding objects"),
  "audio.prepare": tr("Preparing sound"),
  "audio.analyse": tr("Audio analysis"),
  "terrain.horizon": tr("Horizon"),
  "terrain.compare": tr("Skyline comparison"),
  "browser.record": tr("Saving a page"),
  "model3d.make": tr("3D model"),
  "model3d.setup": tr("3D download"),
  report: tr("Report"),
};

export function jobLabel(type: string): string {
  return JOB_LABEL[type] ?? type;
}

const FIXED = new Set(["audio-schema", "audio-spec", "audio-wave", "audio-spectrum"]);
const FINISHED = new Set(["done", "failed", "cancelled"]);

/** Keeps a WebSocket open to /api/ws, reconnecting with backoff. Returns a stop function. */
export function connectJobsSocket(qc: QueryClient): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let retry = 0;
  let ping: ReturnType<typeof setInterval> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  let greeting = false;
  // Watch the store, not the socket: the backup poll in waitForJob can be the first to see a job finish.
  const unwatch = useJobs.subscribe(({ jobs }, { jobs: before }) => {
    if (jobs === before) return;
    const ended = Object.values(jobs).some((j) => {
      const was = before[j.id];
      // the greeting lists old jobs too; only those we saw running are news
      return FINISHED.has(j.status) && (was ? !FINISHED.has(was.status) : !greeting);
    });
    // anything a job touches may have changed, except sound data: its keys name the exact file and edits
    if (ended) void qc.invalidateQueries({ predicate: (q) => !FIXED.has(String(q.queryKey[0])) });
  });
  const open = () => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/api/ws`);
    ws.onopen = () => {
      // Trace was started again: what could not be read while it was closed is read now
      if (retry > 0) void qc.invalidateQueries({ predicate: (q) => !FIXED.has(String(q.queryKey[0])) || q.state.status === "error" });
      retry = 0;
      useJobs.getState().setConnected(true);
      ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), 20000);
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data as string) as { type: string; job?: Job; jobs?: Job[] };
      if (msg.type === "hello" && msg.jobs) {
        greeting = true;
        useJobs.getState().replaceAll(msg.jobs.map(localise));
        greeting = false;
      }
      if (msg.type === "job" && msg.job) {
        useJobs.getState().upsert(localise(msg.job));
      }
      if (msg.type === "case" || msg.type === "hello") void caseMayHaveChanged(qc);
      if (msg.type === "browser") {
        void qc.invalidateQueries({ queryKey: ["browser"] });
        void qc.invalidateQueries({ queryKey: ["browser-highlights"] });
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
    unwatch();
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
          const job = localise((await res.json()) as Job);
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
