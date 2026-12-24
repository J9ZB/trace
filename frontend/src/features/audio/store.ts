import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Step } from "./types";

/** Fast-changing values live outside the page, so playing does not redraw everything. */
interface Live {
  time: number;
  playing: boolean;
  cursor: { t: number; f: number; db: number | null } | null;
  set: (p: Partial<Omit<Live, "set">>) => void;
}

export const useLive = create<Live>((set) => ({ time: 0, playing: false, cursor: null, set: (p) => set(p) }));

export interface History {
  steps: Step[];
  past: Step[][];
  future: Step[][];
}
export const NO_HISTORY: History = { steps: [], past: [], future: [] };

/** Edits per file (by SHA-256), kept in this browser. The original is never changed. */
export const useEdits = create<{ files: Record<string, History>; put: (sha: string, h: History) => void }>()(
  persist(
    (set) => ({
      files: {},
      put: (sha, h) => set((s) => ({ files: { ...s.files, [sha]: { ...h, past: h.past.slice(-50) } } })),
    }),
    { name: "trace-audio-edits" },
  ),
);
