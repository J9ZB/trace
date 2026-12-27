import { describe, expect, it } from "vitest";
import { search, type Option } from "@/components/MultiPick";
import type { Clue } from "./clues";
import { choose, chosenOf } from "./store";

const name = (v: string) => v.toUpperCase();
const side: Clue = { id: "side:R", kind: "side", value: "R", label: "Right", sure: true };

describe("several choices in one box", () => {
  it("makes one clue each, and one clue for one of these", () => {
    const all = choose([side], "speech", ["fr", "de"], false, name);
    expect(all.map((c) => c.id)).toEqual(["side:R", "speech:fr", "speech:de"]);
    const any = choose(all, "speech", ["fr", "de"], true, name);
    expect(any).toHaveLength(2);
    expect(any[1].fits).toEqual(["fr", "de"]);
    expect(chosenOf(any, "speech")).toEqual({ values: ["fr", "de"], any: true });
    expect(chosenOf(choose(any, "speech", ["fr", "de"], false, name), "speech")).toEqual({ values: ["fr", "de"], any: false });
  });
  it("keeps Maybe, other clues and clues found in files", () => {
    const found: Clue = { id: "found:speech:ar", kind: "speech", value: "ar", label: "Arabic", sure: false, from: "note" };
    const start = [...choose([], "speech", ["fr"], false, name).map((c) => ({ ...c, sure: false })), found, side];
    const now = choose(start, "speech", ["fr", "it"], false, name);
    expect(now.find((c) => c.value === "fr")!.sure).toBe(false);
    expect(now).toEqual(expect.arrayContaining([found, side]));
    expect(choose(now, "speech", [], false, name)).toEqual([found, side]);
  });
});

describe("searching the list", () => {
  const list: Option[] = [["swiss franc", "CHF"], ["CFA franc", "XOF"], ["Côte rupee", "R$ BRL"], ["sofra", "X"]].map(([label, also]) => ({ value: label, label, also }));
  it("finds codes, accents and word starts, best first", () => {
    expect(search(list, "chf")[0].label).toBe("swiss franc");
    expect(search(list, "cote")[0].label).toBe("Côte rupee");
    expect(search(list, "fra").map((o) => o.label)).toEqual(["swiss franc", "CFA franc", "sofra"]);
    expect(search(list, "zzz")).toEqual([]);
  });
});
