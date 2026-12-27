import { describe, expect, it } from "vitest";
import { NAV } from "@/app/nav";
import { ALL_PAGES, FILES, pageFor, pageText, searchHelp } from "./pages";

describe("help pages", () => {
  it("has a text for every entry and an entry for every text", () => {
    expect(ALL_PAGES.flatMap((p) => [p.id, `${p.id}.ar`]).sort()).toEqual([...FILES].sort());
    for (const p of ALL_PAGES) expect(p.text.length, p.id).toBeGreaterThan(200);
  });
  it("has a page of its own for every screen", () => {
    for (const n of NAV.filter((x) => x.path !== "/help")) expect(pageFor(n.path), n.path).not.toBe("start");
  });
  it("only links to pages that exist", () => {
    for (const p of ALL_PAGES) for (const m of (p.text + pageText(p.id, "ar")).matchAll(/\]\(#([a-z]+)\)/g)) expect(ALL_PAGES.map((x) => x.id), `${p.id} links to ${m[1]}`).toContain(m[1]);
  });
  it("says the same in Arabic: as many points and the same links", () => {
    const shape = (t: string) => [(t.match(/^- /gm) ?? []).length, (t.match(/\]\(#[a-z]+\)/g) ?? []).sort().join()];
    for (const p of ALL_PAGES) expect(shape(pageText(p.id, "ar")), p.id).toEqual(shape(pageText(p.id, "en")));
  });
  it("finds pages by word, the title first", () => {
    expect(searchHelp("terrain")[0].id).toBe("terrain");
    expect(searchHelp("hum 50")[0].id).toBe("audio");
    expect(searchHelp("zzz")).toEqual([]);
  });
});
