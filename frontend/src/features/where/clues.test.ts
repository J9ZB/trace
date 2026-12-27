import { describe, expect, it } from "vitest";
import { feature } from "topojson-client";
import world from "world-atlas/countries-50m.json";
import { geoBounds } from "d3-geo";
import { COUNTRIES, foundLabel, halvesOf, judge, webEnding, type Clue } from "./clues";
import { mercator, rows } from "./satellite";
import { wideProblem } from "./wide";

const clue = (kind: Clue["kind"], value: string, more: Partial<Clue> = {}): Clue => ({ id: `${kind}:${value}`, kind, value, label: value, sure: true, ...more });
const codes = (clues: Clue[], state = "fits", halves = {}) => judge(clues, halves).filter((r) => r.state === state).map((r) => r.country.code);
const known = (clues: Clue[]) => judge(clues, {}).filter((r) => r.state === "fits" && !r.unknown.length).map((r) => r.country.code).sort();

describe("countries from clues", () => {
  it("leaves exactly the countries that fit", () => {
    expect(known([clue("side", "L"), clue("plug", "G"), clue("script", "Arab"), clue("hz", "50")])).not.toContain("QA");
    const right = known([clue("side", "R"), clue("plug", "G"), clue("script", "Arab"), clue("money", "QAR")]);
    expect(right).toEqual(["QA"]);
    expect(known([clue("side", "L"), clue("hz", "60"), clue("script", "Jpan")])).toEqual(["JP"]);
  });
  it("keeps every country without clues and never rules one out for missing data", () => {
    expect(codes([]).length).toBe(COUNTRIES.length);
    const unknown = COUNTRIES.filter((c) => c.plugs === null);
    expect(unknown.length).toBeGreaterThan(0);
    const fit = new Set(codes([clue("plug", "G")]));
    for (const c of unknown) expect(fit.has(c.code)).toBe(true);
  });
  it("only weakens a country when the clue is a maybe", () => {
    const maybe = clue("money", "QAR", { sure: false });
    expect(codes([maybe])).toContain("QA");
    expect(codes([maybe])).not.toContain("FR");
    expect(codes([maybe], "weak")).toContain("FR");
    expect(codes([maybe], "out")).toEqual([]);
  });
  it("reads the codes of found clues as what they are", () => {
    const hum = codes([clue("hz", "60 Hz", { fits: ["60"] })]);
    expect(hum).toContain("US");
    expect(hum).not.toContain("FR");
    const yen = codes([clue("money", "JPY or CNY", { fits: ["JPY", "CNY"] })]);
    expect(yen).toEqual(expect.arrayContaining(["JP", "CN"]));
    expect(yen).not.toContain("FR");
    expect(codes([clue("phone", "+974", { fits: ["QA"] })])).toEqual(["QA"]);
  });
  it("names found money and letters in words", () => {
    expect(foundLabel({ kind: "money", label: "QAR", fits: ["QAR"] })).toMatch(/Qatar/);
    expect(foundLabel({ kind: "script", label: "Arab", fits: ["Arab"] })).toBe("Arabic");
    expect(foundLabel({ kind: "phone", label: "+974", fits: ["QA"] })).toBe("+974");
  });
  it("knows the halves of the world from the map", () => {
    const w = world as never as { objects: { countries: never } };
    const shapes = (feature(w as never, w.objects.countries) as unknown as { features: { id?: string; geometry: never }[] }).features.map((f) => {
      const [[a, s], [b, n]] = geoBounds(f as never);
      return { id: f.id, bounds: [a, s, b, n] as [number, number, number, number] };
    });
    const h = halvesOf(shapes);
    const south = codes([clue("half", "S")], "fits", h);
    expect(south).toEqual(expect.arrayContaining(["AU", "BR", "KE", "ID"]));
    expect(south).not.toContain("DE");
    expect(codes([clue("half", "N")], "fits", h)).not.toContain("AU");
  });
  it("finds the web ending in an address", () => {
    for (const t of [".qa", "qa", "https://www.shop.qa/en?a=b.fr", "someone@shop.qa", "shop.qa:8080"]) expect(webEnding(t)).toBe("qa");
    expect(webEnding("www.bbc.co.uk")).toBe("uk");
    expect(webEnding("example.com")).toBeNull();
    expect(webEnding("")).toBeNull();
  });
});

describe("satellite picture on a web map", () => {
  it("puts every latitude where the map draws it", () => {
    const got = rows(40, 60, 1000, 1000);
    expect(got[0]).toBe(0);
    expect(got[999]).toBe(999);
    const y = Math.round(((mercator(60) - mercator(50)) / (mercator(60) - mercator(40))) * 1000);
    expect(Math.abs(got[y] - 500)).toBeLessThanOrEqual(2);
    expect(Math.abs(y - 500)).toBeGreaterThan(20);
  });
});

it("says what a wide picture still needs", () => {
  expect(wideProblem(false, 1, "", "", null)).toMatch(/one more/);
  expect(wideProblem(false, 2, "", "", null)).toBe("");
  expect(wideProblem(true, 1, "0", "", 4)).toBe("");
  expect(wideProblem(true, 1, "3", "2", 4)).toMatch(/after the start/);
  expect(wideProblem(true, 1, "5", "", 4)).toMatch(/behind the end/);
  expect(wideProblem(true, 1, "x", "", 4)).toMatch(/numbers/);
});
