import { project } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { keptStore, readKept } from "@/lib/kept";
import { useMemo } from "react";
import type { Clue, Kind } from "./clues";
import type { Start } from "./odds";
import type { FoundDays, NearResult } from "./types";

export type Question = "country" | "near" | "sky";
export interface Thing { key: string; name: string; within: string }
export interface DayWish { first: string; last: string; from: number; to: number; sky: "" | "clear" | "cloudy"; rain: "" | "rain" | "dry"; wind: string; min: string; max: string }

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

export interface WhereState {
  question: Question;
  clues: Clue[];
  /** what a country weighs before the first clue */
  start: Start;
  things: Thing[];
  lat: number | null;
  lon: number | null;
  date: string;
  satellite: string;
  wide: number;
  wish: DayWish;
  near: NearResult | null;
  nearChosen: number | null;
  days: { key: string; r: FoundDays } | null;
}
const fresh = (): WhereState => ({
  question: "country",
  clues: [],
  start: "people",
  things: [{ key: "mosque", name: "", within: "200" }, { key: "football", name: "", within: "200" }],
  lat: null,
  lon: null,
  date: daysAgo(7),
  satellite: "terra",
  wide: 3,
  wish: { first: daysAgo(97), last: daysAgo(7), from: 9, to: 17, sky: "", rain: "", wind: "", min: "", max: "" },
  near: null,
  nearChosen: null,
  days: null,
});

export const useWhere = keptStore<WhereState>("where", fresh);

/** What is entered right now, for code that runs after a wait. */
export function whereNow(): WhereState {
  const { tag, v } = useWhere.getState();
  return tag === project.tag ? v : readKept("where", project.tag, fresh);
}

/** Only one answer can be true for these, so a new one takes the place of the old one. */
const SINGLE: Kind[] = ["side", "half", "hz", "comma", "warn", "line", "plate", "strip", "speed"];

export type NewClue = Omit<Clue, "id" | "sure"> & { id?: string; sure?: boolean };
/** Adds a clue to a country, from any page. */
export function addClue(c: NewClue): void {
  const id = c.id ?? `${c.kind}:${c.value}`;
  const now = whereNow().clues; // a phone code is looked up first, and another clue can come in meanwhile
  if (!now.some((o) => o.id === id)) useWhere.getState().set({ clues: [...now.filter((o) => !(SINGLE.includes(c.kind) && o.kind === c.kind)), { ...c, id, sure: c.sure ?? !c.from }] });
}

export function useWhereState(): WhereState {
  const { tag, v } = useWhere();
  const now = project.tag;
  return useMemo(() => (tag === now ? v : readKept("where", now, fresh)), [tag, now, v]);
}

/** Kinds of which several can be chosen in one box. */
export type ManyKind = "speech" | "script" | "money" | "stop";
const anyId = (kind: ManyKind) => `${kind}:any`;
const isPart = (kind: ManyKind) => (c: Clue) => c.kind === kind && !c.id.startsWith("found:");

/** What is chosen in a box: `any` means one of them is right, otherwise all of them were seen. */
export function chosenOf(clues: Clue[], kind: ManyKind): { values: string[]; any: boolean } {
  const any = clues.find((c) => c.id === anyId(kind));
  return any ? { values: any.fits ?? [], any: true } : { values: clues.filter(isPart(kind)).map((c) => c.value), any: false };
}

/** The clues with another choice in one box. Everything else keeps its place, and "Maybe" stays. */
export function choose(clues: Clue[], kind: ManyKind, values: string[], any: boolean, name: (v: string) => string): Clue[] {
  const mine = isPart(kind);
  const old = clues.filter(mine);
  const sureOf = (v: string) => (old.find((c) => c.value === v) ?? old.find((c) => c.id === anyId(kind)))?.sure ?? true;
  const label = values.map(name).join(tr(" or "));
  const fresh: Clue[] = any && values.length > 1 ? [{ id: anyId(kind), kind, value: values.join(" "), label, fits: values, sure: old.length ? old.every((c) => c.sure) : true }] : values.map((v) => ({ id: `${kind}:${v}`, kind, value: v, label: name(v), sure: sureOf(v) }));
  const at = clues.findIndex(mine);
  const rest = clues.filter((c) => !mine(c));
  return at < 0 ? [...rest, ...fresh] : [...rest.slice(0, at), ...fresh, ...rest.slice(at)];
}
