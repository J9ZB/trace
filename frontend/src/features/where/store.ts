import { create } from "zustand";
import { project } from "@/lib/api";
import type { Clue } from "./clues";

export type Question = "country" | "near" | "sky";
export interface Thing { key: string; name: string; within: string }
export interface DayWish { first: string; last: string; from: number; to: number; sky: "" | "clear" | "cloudy"; rain: "" | "rain" | "dry"; wind: string; min: string; max: string }

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

export interface WhereState {
  question: Question;
  clues: Clue[];
  things: Thing[];
  lat: number | null;
  lon: number | null;
  date: string;
  satellite: string;
  wide: number;
  wish: DayWish;
}
const fresh = (): WhereState => ({
  question: "country",
  clues: [],
  things: [{ key: "mosque", name: "", within: "200" }, { key: "football", name: "", within: "200" }],
  lat: null,
  lon: null,
  date: daysAgo(7),
  satellite: "terra",
  wide: 3,
  wish: { first: daysAgo(97), last: daysAgo(7), from: 9, to: 17, sky: "", rain: "", wind: "", min: "", max: "" },
});

/** What was entered stays while Trace is open, separately from other projects. */
export const useWhere = create<{ tag: string; v: WhereState; set: (v: Partial<WhereState>) => void }>((set) => ({
  tag: "",
  v: fresh(),
  set: (v) => set((s) => ({ tag: project.tag, v: { ...(s.tag === project.tag ? s.v : fresh()), ...v } })),
}));

const blank = fresh();
/** What is entered right now, for code that runs after a wait. */
export function whereNow(): WhereState {
  const { tag, v } = useWhere.getState();
  return tag === project.tag ? v : blank;
}

export function useWhereState(): WhereState {
  const { tag, v } = useWhere();
  return tag === project.tag ? v : blank;
}
