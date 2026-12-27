import { beforeEach, describe, expect, it, vi } from "vitest";
import { project } from "./api";
import { keptStore, readKept, writeKept } from "./kept";

const box = new Map<string, string>();
beforeEach(() => {
  box.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v), removeItem: (k: string) => void box.delete(k) });
});
const fresh = () => ({ a: 1, list: [] as number[] });

describe("state that is kept", () => {
  it("comes back after a restart, for its own project only", () => {
    project.tag = "one";
    keptStore("t", fresh).getState().set({ a: 5 });
    const again = keptStore("t", fresh);
    again.getState().set({});
    expect(again.getState().v).toEqual({ a: 5, list: [] });
    project.tag = "two";
    again.getState().set({});
    expect(again.getState().v.a).toBe(1);
  });
  it("starts fresh when the stored text is broken, and fills in new fields", () => {
    box.set("trace.kept.t.x", "{oops");
    expect(readKept("t", "x", fresh)).toEqual(fresh());
    box.set("trace.kept.t.x", '{"a":3}');
    expect(readKept("t", "x", fresh)).toEqual({ a: 3, list: [] });
  });
  it("forgets the projects that were not used for longest", () => {
    for (let i = 0; i < 40; i++) writeKept("t", `p${i}`, { a: i });
    expect(box.has("trace.kept.t.p0")).toBe(false);
    expect(box.has("trace.kept.t.p39")).toBe(true);
    expect([...box.keys()].length).toBe(26);
  });
});
