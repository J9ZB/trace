import { describe, expect, it } from "vitest";
import { build, EMPTY } from "./query";
import { asNote } from "./Result";
import { fillIn, GROUPS, sitesFor } from "./sites";
import { KIND_HINT, KIND_NAME } from "./types";

describe("search builder", () => {
  it("puts every answer into one search", () => {
    expect(build({ ...EMPTY, words: "harbour", exact: 'blue "crane"', any: 'dock "dry dock"', not: "-ship toy", site: "https://example.com/ -shop.example.com", type: "xls,xlsx", title: "price list", after: "2024-01-01" }))
      .toBe('harbour "blue crane" (dock OR "dry dock") -ship -toy site:example.com -site:shop.example.com (filetype:xls OR filetype:xlsx) intitle:"price list" after:2024-01-01');
  });
  it("leaves out what was not asked, and dates where they do nothing", () => {
    expect(build(EMPTY)).toBe("");
    expect(build({ ...EMPTY, exact: "a b", before: "2020-01-01" }, false)).toBe('"a b"');
  });
});

describe("list of websites", () => {
  const sites = GROUPS.flatMap((g) => g.sites);
  it("has no double and only safe addresses", () => {
    expect(new Set(sites.map((x) => x.name)).size).toBe(sites.length);
    for (const x of sites) for (const u of [x.url, ...Object.values(x.for ?? {})]) expect(u).toMatch(/^https:\/\//);
  });
  it("fills in only known kinds, and leaves no hole", () => {
    for (const x of sites) for (const [kind, url] of Object.entries(x.for ?? {})) {
      expect(KIND_NAME[kind], `${x.name} ${kind}`).toBeTruthy();
      expect(fillIn(url, kind === "place" ? "48.5,2.25" : url.includes("{raw}") ? "https://a.test/b" : "a b&c")).not.toMatch(/\{|\s|b&c/);
    }
  });
  it("keeps latitude and longitude apart", () => {
    expect(fillIn("https://x.test/{lat}/{lon}", "-33.5, 151.25")).toBe("https://x.test/-33.5/151.25");
    expect(sitesFor("place").length).toBeGreaterThan(8);
  });
});

it("every kind has a hint on the start screen", () => {
  expect(KIND_HINT.map((k) => k[0]).sort()).toEqual(Object.keys(KIND_NAME).sort());
});

it("the note for the board has only what was found", () => {
  const source = (id: string, status: "found" | "nothing") => ({ id, service: id, host: "", status, url: "", facts: status === "found" ? [{ label: "Name", text: "Dana" }] : [] });
  const note = asNote({ id: 1, kind: "email", target: "a@b.test", status: "done", created_at: "", job: null, problem: "", local: [], sources: [source("One", "found"), source("Two", "nothing")] });
  expect(note).toContain("Dana");
  expect(note).not.toContain("Two");
});
