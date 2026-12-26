import { describe, expect, it } from "vitest";
import { draftOf, doubtful, howFar, median, missText, newExercise, numberOf, parsePlace, skills, spentText, valueOf } from "./model";
import type { Checked } from "./types";

describe("newExercise", () => {
  it("turns a number into the page of that exercise", () => {
    expect(newExercise(" 7 ")).toEqual({ title: "", url: "https://gralhix.com/list-of-osint-exercises/osint-exercise-007/" });
    expect(newExercise("#123")?.url).toMatch(/exercise-123\/$/);
    expect(newExercise("0")).toEqual({ title: "0", url: "" });
  });
  it("tells links and titles apart", () => {
    expect(newExercise("gralhix.com/a-page")).toEqual({ title: "", url: "gralhix.com/a-page" });
    expect(newExercise("https://example.org")).toEqual({ title: "", url: "https://example.org" });
    expect(newExercise("The old harbour")).toEqual({ title: "The old harbour", url: "" });
    expect(newExercise("and/or")).toEqual({ title: "and/or", url: "" });
    expect(newExercise("  ")).toBeNull();
  });
});

describe("answers", () => {
  it("reads coordinates with dots and with commas", () => {
    expect(parsePlace("48.85837, 2.294481")).toEqual({ lat: 48.85837, lon: 2.294481 });
    expect(parsePlace("48.85837,2.294481")).toEqual({ lat: 48.85837, lon: 2.294481 });
    expect(parsePlace("48,85837; -2,294481")).toEqual({ lat: 48.85837, lon: -2.294481 });
    expect(parsePlace("-33.8568 151.2153")).toEqual({ lat: -33.8568, lon: 151.2153 });
    expect(parsePlace("95, 10")).toBeNull();
    expect(parsePlace("Paris")).toBeNull();
    expect(parsePlace("48.85837")).toBeNull();
  });
  it("comes back out of the boxes as it went in", () => {
    const cases = [["coordinates", { text: "", lat: 1.5, lon: -2.25 }, { lat: 1.5, lon: -2.25 }], ["datetime", { text: "", date: null, time: "08:30" }, { time: "08:30" }], ["speed", { text: "", value: 41.5, unit: "mph" }, { value: 41.5, unit: "mph" }], ["name", { text: "Fort" }, { text: "Fort" }]] as const;
    for (const [kind, stored, sent] of cases) expect(valueOf(kind, draftOf(kind, stored))).toEqual(sent);
  });
  it("is nothing while it is not complete", () => {
    for (const kind of ["coordinates", "datetime", "height", "name"] as const) expect(valueOf(kind, draftOf(kind, null))).toBeNull();
    expect(valueOf("distance", { ...draftOf("distance", null), value: "12x" })).toBeNull();
    expect(valueOf("distance", { ...draftOf("distance", null), value: "12,5" })).toEqual({ value: 12.5, unit: "m" });
  });
});

describe("typed numbers", () => {
  it("does not guess what 1,234 means", () => {
    expect(["1,234", " 12,345 "].map(doubtful)).toEqual([true, true]);
    expect(["0,125", "12,5", "1,234.5", "1,234,567", "1234"].map(doubtful)).not.toContain(true);
    expect(["1,234", "0,125", "12,5", "1,234.5", "1,234,567", "1234", "-3.5", "", "1,2,3", "12x"].map(numberOf)).toEqual([null, 0.125, 12.5, 1234.5, 1234567, 1234, -3.5, null, null, null]);
  });
});

describe("progress", () => {
  const c = (kind: Checked["kind"], unit: Checked["unit"], error: number): Checked => ({ kind, unit, error, text: `${error}`, task: 1, exercise: 1, title: "", question: "", sure: "", at: "", hints: 0, spent_s: null });
  it("uses the middle miss, so one bad guess does not decide", () => {
    expect(median([5, 1, 9000])).toBe(5);
    expect(median([1, 3])).toBe(2);
    const [place, name] = skills([c("coordinates", "m", 40), c("name", "verdict", 0), c("coordinates", "m", 2_000_000), c("coordinates", "m", 60), c("name", "verdict", 100)]);
    expect(place).toMatchObject({ kind: "coordinates", typical: "60 m", last: "60" });
    expect(name).toMatchObject({ typical: "1 of 2 right", last: "Wrong" });
  });
  it("keeps the dots between exact and far off", () => {
    expect(howFar({ unit: "m", error: 0 })).toBe(0);
    expect(howFar({ unit: "m", error: 2e7 })).toBe(1);
    expect(howFar({ unit: "m", error: 1000 })).toBeLessThan(howFar({ unit: "m", error: 50_000 }));
    expect(howFar({ unit: "verdict", error: 0 })).toBe(0);
  });
  it("writes times in words", () => {
    expect(missText("min", 0)).toBe("Exact");
    expect(missText("min", 26)).toBe("26 min");
    expect(missText("min", 180)).toBe("3.0 h");
    expect(missText("min", 1440 * 12)).toBe("12 days");
    expect(spentText(59)).toBe("59 s");
    expect(spentText(3720)).toBe("1 h 2 min");
  });
});
