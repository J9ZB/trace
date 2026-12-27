import { describe, expect, it } from "vitest";
import { feature } from "topojson-client";
import world from "world-atlas/countries-50m.json";
import { geoBounds } from "d3-geo";
import { COUNTRIES, EMPTY, endingCounts, foundLabel, halvesOf, readCode, webEnding, type Clue } from "./clues";
import { next, odds, percent } from "./odds";
import { mercator, rows } from "./satellite";
import { wideProblem } from "./wide";

const clue = (kind: Clue["kind"], value: string, more: Partial<Clue> = {}): Clue => ({ id: `${kind}:${value}`, kind, value, label: value, sure: true, ...more });
const codes = (clues: Clue[], state = "fits", halves = {}) => odds(clues, halves, "same").filter((r) => r.state === state).map((r) => r.country.code);
const known = (clues: Clue[]) => odds(clues, {}, "same").filter((r) => r.state === "fits" && !r.unknown.length).map((r) => r.country.code).sort();

describe("countries from clues", () => {
  it("leaves exactly the countries that fit", () => {
    expect(known([clue("side", "L"), clue("plug", "G"), clue("script", "Arab"), clue("hz", "50")])).not.toContain("QA");
    const right = known([clue("side", "R"), clue("plug", "G"), clue("script", "Arab"), clue("money", "QAR")]);
    expect(right).toEqual(["QA"]);
    expect(known([clue("side", "L"), clue("hz", "60"), clue("script", "Jpan")])).toEqual(["JP"]);
  });
  it("keeps every country without clues and never rules one out for missing data", () => {
    expect(codes([]).length).toBe(COUNTRIES.length);
    const unknown = COUNTRIES.filter((c) => c.plugs === null && !EMPTY.has(c.code));
    expect(unknown.length).toBeGreaterThan(0);
    const fit = new Set(codes([clue("plug", "G")]));
    for (const c of unknown) expect(fit.has(c.code)).toBe(true);
  });
  it("does not end at a place without people when the clues contradict each other", () => {
    expect(codes([clue("money", "CHF"), clue("side", "L")])).toEqual([]);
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
    expect(foundLabel({ kind: "speech", label: "Language of the text", fits: ["fr"] })).toBe("Language of the text: French");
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
    for (const t of ["https://t.me/channel", "https://youtu.be/x", "bit.ly/a", "www.name.io", "x.co"]) expect(endingCounts(t), t).toBe(false);
    for (const t of ["shop.qa", "https://www.shop.com.co/a", "example.be", "bbc.co.uk"]) expect(endingCounts(t), t).toBe(true);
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

describe("how likely each country is", () => {
  it("counts the letters on a car, also when they are not the usual code of the country", () => {
    const found = readCode("car", "D")!;
    expect(codes([clue("car", found.value, { fits: found.fits })])).toEqual(["DE"]);
  });
  const run = (clues: Clue[], how: "people" | "same" = "people") => odds(clues, {}, how);
  const p = (clues: Clue[], code: string) => run(clues).find((r) => r.country.code === code)!.p;
  it("shares 100 % between the countries", () => {
    for (const clues of [[], [clue("speech", "ar"), clue("speech", "en")], [clue("side", "L"), clue("money", "JPY")]]) expect(run(clues).reduce((a, r) => a + r.p, 0)).toBeCloseTo(1, 6);
  });
  it("gives 0 to a hard contradiction and only lowers for signs and languages", () => {
    expect(p([clue("side", "L")], "FR")).toBe(0);
    expect(p([clue("side", "L", { sure: false })], "FR")).toBeGreaterThan(0);
    expect(p([clue("speech", "ar")], "JP")).toBeGreaterThan(0);
    expect(p([clue("speech", "ar")], "JP")).toBeLessThan(p([], "JP") / 5);
    expect(p([clue("bar", "630", { fits: ["QA"] })], "FR")).toBeGreaterThan(0);
  });
  it("finds Qatar from the road, the letters and the socket", () => {
    const seen = [clue("side", "R"), clue("script", "Arab"), clue("plug", "G")];
    // a small country: with "same" it stands near the top, with "people" bigger neighbours come first
    expect(run(seen, "same").slice(0, 10).map((r) => r.country.code)).toContain("QA");
    expect(run(seen).slice(0, 15).map((r) => r.country.code)).toContain("QA");
    expect(p([...seen, clue("web", "qa")], "QA")).toBeGreaterThan(0.95);
  });
  it("reads several languages as all of them, or as one of them", () => {
    const both = run([clue("speech", "nl"), clue("speech", "fr")]);
    expect(both[0].country.code).toBe("BE");
    const either = run([clue("speech", "nl or fr", { fits: ["nl", "fr"] })]).slice(0, 8).map((r) => r.country.code);
    expect(either).toEqual(expect.arrayContaining(["NL", "FR"]));
  });
  it("never writes 0% or 100% while something else is possible", () => {
    expect([percent(0), percent(0.004), percent(0.996), percent(1, true), percent(0.342)]).toEqual(["0%", "<1%", ">99%", "100%", "34%"]);
  });
  it("says what to look for next", () => {
    const seen = [clue("script", "Cyrl")];
    const ask = next(run(seen), new Set(["script"] as const));
    expect(ask.length).toBeGreaterThan(0);
    expect(ask.map((a) => a.kind)).not.toContain("script");
    expect(ask[0].gain).toBeGreaterThanOrEqual(ask[ask.length - 1].gain);
    expect(next(run([clue("web", "qa"), clue("money", "QAR")]), new Set())).toEqual([]);
  });
  it("reads printed codes", () => {
    expect(readCode("bar", "4 006381 333931")?.fits).toEqual(["DE"]);
    expect(readCode("bar", "036000291452")?.fits).toEqual(["US"]);
    expect(readCode("ship", "466123000")?.fits).toEqual(["QA"]);
    expect(readCode("plane", "a7-bcd")?.fits).toEqual(["QA"]);
    expect(readCode("plane", "N123AB")?.fits).toEqual(["US"]);
    expect(readCode("plane", "B-HXY")?.fits).toEqual(["HK"]);
    expect(readCode("car", "d")?.fits).toEqual(["DE"]);
    expect(readCode("help", "911")?.value).toBe("911");
    for (const [k, t] of [["bar", "12"], ["ship", "1"], ["plane", "??"], ["car", "QQQ"], ["help", "5"]] as const) expect(readCode(k, t)).toBeNull();
  });
});
