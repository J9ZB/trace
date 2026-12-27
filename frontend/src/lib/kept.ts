/** Page state that survives leaving the page and closing Trace, separately for every project. */
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { project } from "./api";

const PROJECTS = 25;

export interface Kept<T> { tag: string; v: T; set: (v: Partial<T>) => void }

const keyOf = (name: string, tag: string) => `trace.kept.${name}.${tag}`;

/** What was kept for a project, laid over a fresh state, so that a field added later is never missing. */
export function readKept<T extends object>(name: string, tag: string, fresh: () => T): T {
  if (!tag) return fresh();
  try {
    const v: unknown = JSON.parse(localStorage.getItem(keyOf(name, tag)) ?? "null");
    return v && typeof v === "object" && !Array.isArray(v) ? { ...fresh(), ...v } : fresh();
  } catch {
    return fresh();
  }
}

export function writeKept(name: string, tag: string, v: object): void {
  if (!tag) return;
  try {
    // the list of projects is in order of use; the ones not opened for long are dropped
    const list = `trace.kept.${name}`;
    const known: unknown = JSON.parse(localStorage.getItem(list) ?? "[]");
    const tags = [tag, ...(Array.isArray(known) ? known.filter((t) => t !== tag) : [])] as string[];
    for (const old of tags.slice(PROJECTS)) localStorage.removeItem(keyOf(name, old));
    localStorage.setItem(list, JSON.stringify(tags.slice(0, PROJECTS)));
    localStorage.setItem(keyOf(name, tag), JSON.stringify(v));
  } catch {
    /* storage is full or switched off: the state still stays while Trace is open */
  }
}

export function keptStore<T extends object>(name: string, fresh: () => T): UseBoundStore<StoreApi<Kept<T>>> {
  return create<Kept<T>>((set) => ({
    tag: "",
    v: fresh(),
    set: (v) => set((s) => {
      const next = { ...(s.tag === project.tag ? s.v : readKept(name, project.tag, fresh)), ...v };
      writeKept(name, project.tag, next);
      return { tag: project.tag, v: next };
    }),
  }));
}
