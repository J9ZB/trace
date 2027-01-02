import { create } from "zustand";
import type { Job } from "./api";
import { currentClock, setClock, type Clock, type TzMode } from "./time";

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
  action?: { label: string; run: () => void };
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
    set((s) => ({ toasts: [...s.toasts, { ...t, id }].slice(-3) }));
    setTimeout(() => get().dismiss(id), t.action ? 20_000 : t.kind === "error" ? 9000 : 3500);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  info: (title: string, body?: string) => useToasts.getState().push({ kind: "info", title, body }),
  success: (title: string, body?: string, action?: Toast["action"]) => useToasts.getState().push({ kind: "success", title, body, action }),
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
  /** 24-hour or 12-hour times */
  clock: Clock;
  setClock: (c: Clock) => void;
  paletteOpen: boolean;
  setPaletteOpen: (o: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (o: boolean) => void;
  /** evidence id shown in the detail drawer */
  openEvidence: number | null;
  setOpenEvidence: (id: number | null) => void;
  /** post id shown in the post drawer */
  openPost: number | null;
  setOpenPost: (id: number | null) => void;
  /** item open in the floating viewer window (Phase 4) */
  viewer: ViewerTarget | null;
  openViewer: (t: ViewerTarget) => void;
  closeViewer: () => void;
  /** picture (or video frame) in the reverse image search dialog (Phase 9) */
  reverse: ReverseTarget | null;
  setReverse: (t: ReverseTarget | null) => void;
  /** 3D model in its own window (SPEC §20) */
  model: number | null;
  openModel: (id: number | null) => void;
  /** two pictures (or video frames) next to each other; b is still to be chosen when null */
  compare: { a: Shot; b: Shot | null } | null;
  setCompare: (pair: { a: Shot; b: Shot | null } | null) => void;
  /** picture (or video frame) in the 3D maker */
  maker: { id: number; frame: number | null } | null;
  setMaker: (t: { id: number; frame: number | null } | null) => void;
  /** first picture, or the video, of a wide picture */
  wide: number | null;
  setWide: (id: number | null) => void;
  /** the pinned list next to the menu */
  pinned: boolean;
  setPinned: (o: boolean) => void;
  report: boolean;
  setReport: (o: boolean) => void;
  /** the form for a new timeline event, filled in from another screen */
  event: EventStart | null;
  setEvent: (e: EventStart | null) => void;
  /** name of the help page that is open next to the screen */
  help: string | null;
  setHelp: (page: string | null) => void;
  /** the walk through the screens is on */
  tour: boolean;
  setTour: (o: boolean) => void;
  setup: boolean;
  setSetup: (o: boolean) => void;
}

export interface ReverseTarget {
  id: number;
  frame: number | null;
  /** the part to start with: left, top, width, height as shares of the picture */
  crop?: [number, number, number, number];
}

export interface EventStart {
  title: string;
  description?: string;
  time_utc?: string | null;
  evidence_id?: number | null;
  post_id?: number | null;
}

export interface ViewerTarget {
  id: number;
  /** video frame (0-based) to open at */
  frame?: number | null;
  /** boxes to show on open: object detections or OCR words (Phase 5) */
  overlay?: "objects" | "ocr";
  /** recipe to load (e.g. from a saved version) */
  recipe?: ({ op: string } & Record<string, unknown>)[];
  /** changes on every open so re-opening the same item resets the window */
  nonce?: number;
}

let viewerNonce = 1;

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
  clock: currentClock(),
  setClock: (clock) => {
    setClock(clock);
    set({ clock });
  },
  paletteOpen: false,
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  openEvidence: null,
  setOpenEvidence: (openEvidence) => set({ openEvidence }),
  openPost: null,
  setOpenPost: (openPost) => set({ openPost }),
  viewer: null,
  // the evidence / post drawers are modal, so they close when the viewer opens
  openViewer: (t) => set({ viewer: { ...t, nonce: viewerNonce++ }, model: null, compare: null, openEvidence: null, openPost: null }),
  closeViewer: () => set({ viewer: null }),
  reverse: null,
  setReverse: (reverse) => set(reverse ? { reverse, openEvidence: null, openPost: null } : { reverse }),
  model: null,
  openModel: (model) => set(model === null ? { model } : { model, viewer: null, compare: null, maker: null, openEvidence: null, openPost: null }),
  compare: null,
  setCompare: (compare) => set(compare ? { compare, viewer: null, model: null, maker: null, reverse: null, openEvidence: null, openPost: null } : { compare }),
  maker: null,
  setMaker: (maker) => set(maker ? { maker, openEvidence: null, openPost: null } : { maker }),
  wide: null,
  setWide: (wide) => set(wide !== null ? { wide, openEvidence: null, openPost: null } : { wide }),
  pinned: false,
  setPinned: (pinned) => set({ pinned }),
  report: false,
  setReport: (report) => set({ report }),
  event: null,
  setEvent: (event) => set({ event }),
  help: null,
  setHelp: (help) => set({ help }),
  tour: false,
  setTour: (tour) => set({ tour }),
  setup: false,
  setSetup: (setup) => set({ setup }),
}));

/** A picture, or one frame of a video. */
export interface Shot {
  id: number;
  frame: number | null;
}
