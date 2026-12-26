import { describe, expect, it } from "vitest";
import { NAV } from "@/app/nav";
import { ALL_PAGES, FILES, pageFor, searchHelp } from "./pages";

describe("help pages", () => {
  it("has a text for every entry and an entry for every text", () => {
    expect(ALL_PAGES.map((p) => p.id).sort()).toEqual([...FILES].sort());
    for (const p of ALL_PAGES) expect(p.text.length, p.id).toBeGreaterThan(200);
  });
  it("has a page of its own for every screen", () => {
    for (const n of NAV.filter((x) => x.path !== "/help")) expect(pageFor(n.path), n.path).not.toBe("start");
  });
  it("only links to pages that exist", () => {
    for (const p of ALL_PAGES) for (const m of p.text.matchAll(/\]\(#([a-z]+)\)/g)) expect(ALL_PAGES.map((x) => x.id), `${p.id} links to ${m[1]}`).toContain(m[1]);
  });
  it("finds pages by word, the title first", () => {
    expect(searchHelp("terrain")[0].id).toBe("terrain");
    expect(searchHelp("hum 50")[0].id).toBe("audio");
    expect(searchHelp("zzz")).toEqual([]);
  });
});
