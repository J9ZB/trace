import { describe, expect, it, vi } from "vitest";
import { AR, AR_PLURALS } from "./ar";
import { count, countNoun, fill, lookup } from "./i18n";
import { SERVER } from "./server.ar";

const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.ts", "!./ar.ts", "!./server.ar.ts", "!./i18n.ts"], { query: "?raw", import: "default", eager: true });
const holes = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort().join();
const ARABIC = /[\u0600-\u06ff]/;

describe("Arabic", () => {
  it("has a translation for every text in the source", () => {
    const missing: string[] = [];
    let seen = 0;
    for (const [file, code] of Object.entries(sources))
      for (const m of code.matchAll(/\bt[rx]\(\s*("(?:[^"\\]|\\.)*")/g)) {
        seen++;
        const key = (JSON.parse(m[1]) as string).trim();
        if (AR[key] === undefined) missing.push(`${file}: ${key}`);
      }
    expect(seen).toBeGreaterThan(3000);
    expect(missing).toEqual([]);
  });

  it("keeps every blank that is filled in later", () => {
    const wrong = [...Object.entries(AR), ...Object.entries(SERVER)].filter(([k, v]) => holes(k) !== holes(v)).map(([k]) => k);
    expect(wrong).toEqual([]);
  });

  it("knows the Arabic forms of every counted word", () => {
    const missing = new Set<string>();
    for (const code of Object.values(sources))
      for (const m of code.matchAll(/\b(?:plural|noun)\([^"()]*(?:\([^()]*\))?[^"()]*, "([^"]+)"/g)) if (!AR_PLURALS[m[1]]) missing.add(m[1]);
    expect([...missing]).toEqual([]);
  });

  it("counts the way Arabic does", () => {
    const say = (n: number) => count(n, "file", "files", "ar");
    expect([0, 1, 2, 3, 11, 100, 1200].map(say)).toEqual(["0 ملف", "ملف واحد", "ملفان", "3 ملفات", "11 ملفاً", "100 ملف", "1,200 ملف"]);
    expect(countNoun(5, "file", "files", "ar")).toBe("ملفات");
    expect(count(1, "file", "files", "en")).toBe("1 file");
    expect(count(2, "file", "files", "en")).toBe("2 files");
  });

  it("leaves English as it is, spaces of the layout included", () => {
    expect(lookup(" Undo", "en")).toBe(" Undo");
    expect(lookup(" Undo", "ar")).toMatch(/^ [^ ]/);
    expect(fill("{0} of {1}", [1, 3])).toBe("1 of 3");
  });
});

describe("messages from the server", () => {
  it("are translated with what they hold, and nothing of the user's is", async () => {
    vi.resetModules();
    vi.stubGlobal("localStorage", { getItem: () => "ar", setItem: () => undefined });
    const { localise, serverText } = await import("./serverText");
    expect(serverText("Saved page not found")).toMatch(ARABIC);
    const filled = serverText("Could not save the page: timeout 5");
    expect(filled).toMatch(ARABIC);
    expect(filled).toContain("timeout 5");
    expect(serverText("my holiday photo.jpg")).toBe("my holiday photo.jpg");
    const row = { notes: "Saved page not found", name: "Saved page not found", path: "C:/x", problem: "Saved page not found", list: ["3 files"] };
    const out = localise(row);
    expect([out.notes, out.name]).toEqual([row.notes, row.name]);
    expect(out.problem).toMatch(ARABIC);
    expect(out.list[0]).toBe("3 ملفات");
    // what somebody typed may read like a sentence of the server
    const typed = { label: "Police station", saw: "Water tower", means: "Railway line", checked: "3 files", source: "Saved page not found", question: "Water tower", lesson: "3 files", reason: "3 files", name: "Police station", how: "Placed by hand on the map" };
    expect(localise(typed)).toEqual(typed);
    expect(localise({ key: "police", name: "Police station" }).name).toMatch(ARABIC);
    expect(serverText(", files")).toBe(", files");
    const { howText } = await import("@/features/landmark/how");
    for (const how of ["Placed by hand on the map", "searched for (decimal coordinates)", "decimal coordinates, from a short link opened at Google", "stop 2 of the route", "Paris, France. Found by name at OpenStreetMap", "Found by what stands together: School, Police station (OpenStreetMap)", "Location stored in a.jpg (EXIF)"])
      expect(howText(how).replace(/\u2066[^\u2069]*\u2069|OpenStreetMap|Google/g, "")).not.toMatch(/[A-Za-z]/);
    expect(howText("Found by what stands together: School (OpenStreetMap)")).toContain("مدرسة");
    vi.unstubAllGlobals();
  });
});
