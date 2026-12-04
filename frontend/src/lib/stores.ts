import { create } from "zustand";
import type { Job } from "./api";
import type { TzMode } from "./time";

// ---- jobs (fed by the WebSocket) -----------------------------------------------------

interface JobsState {
  jobs: Record<string, Job>;
  connected: boolean;
  upsert: (job: Job) => void;
  replaceAll: (jobs: Job[]) => void;
  remove: (ids: string[]) => void;
  setConnected: (c: boolean) => void;
}

export const useJobs = create<JobsState>((set) => ({
  jobs: {},
  connected: false,
  upsert: (job) => set((s) => ({ jobs: { ...s.jobs, [job.id]: job } })),
  replaceAll: (jobs) => set({ jobs: Object.fromEntries(jobs.map((j) => [j.id, j])) }),
  remove: (ids) =>
    set((s) => {
      const next = { ...s.jobs };
      ids.forEach((id) => delete next[id]);
      return { jobs: next };
    }),
  setConnected: (connected) => set({ connected }),
}));

// ---- toasts --------------------------------------------------------------------------

export type ToastKind = "info" | "success" | "error";
export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  body?: string;
}

interface ToastState {
  toasts: Toast[];
  push: (t: Omit<Toast, "id">) => void;
  dismiss: (id: number) => void;
}

let toastSeq = 1;
export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (t) => {
    const id = toastSeq++;
    set((s) => ({ toasts: [...s.toasts, { ...t, id }].slice(-5) }));
    setTimeout(() => get().dismiss(id), t.kind === "error" ? 9000 : 4500);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  info: (title: string, body?: string) => useToasts.getState().push({ kind: "info", title, body }),
  success: (title: string, body?: string) => useToasts.getState().push({ kind: "success", title, body }),
  error: (title: string, body?: string) => useToasts.getState().push({ kind: "error", title, body }),
};

// ---- UI preferences ------------------------------------------------------------------

function loadTz(): TzMode {
  try {
    const v = localStorage.getItem("trace.tzMode");
    if (v === "utc" || v === "case" || v === "local") return v;
  } catch {
    /* storage unavailable */
  }
  return "case";
}

interface UiState {
  tzMode: TzMode;
  setTzMode: (m: TzMode) => void;
  paletteOpen: boolean;
  setPaletteOpen: (o: boolean) => void;
  /** evidence id shown in the detail drawer */
  openEvidence: number | null;
  setOpenEvidence: (id: number | null) => void;
  /** post id shown in the post drawer */
  openPost: number | null;
  setOpenPost: (id: number | null) => void;
}

export const useUi = create<UiState>((set) => ({
  tzMode: loadTz(),
  setTzMode: (tzMode) => {
    try {
      localStorage.setItem("trace.tzMode", tzMode);
    } catch {
      /* ignore */
    }
    set({ tzMode });
  },
  paletteOpen: false,
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  openEvidence: null,
  setOpenEvidence: (openEvidence) => set({ openEvidence }),
  openPost: null,
  setOpenPost: (openPost) => set({ openPost }),
}));
