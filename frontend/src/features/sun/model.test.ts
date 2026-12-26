import { describe, expect, it } from "vitest";
import { about, checkBody, clock, dayLine, fresh, minuteText, num, photoBody, reopen, shadowBody, stretches } from "./model";
import type { Inputs, PhotoMarks } from "./types";

const at = (v: Partial<Inputs>): Inputs => ({ ...fresh(new Date(2025, 2, 20, 8, 5)), lat: 30.0444, lon: 31.2357, tz: "Africa/Cairo", ...v });
const marks: PhotoMarks = { evidence_id: 4, frame: null, name: "a.jpg", base: [0.5, 0.6], top: [0.5, 0.2], tip: [0.7, 0.6], horizon: null, fov: "65", fovError: "20", heading: "", headingError: "15" };

describe("the question", () => {
  it("starts with now", () => expect(fresh(new Date(2025, 2, 20, 8, 5))).toMatchObject({ date: "2025-03-20", time: "08:05", range: false }));
  it("says what is missing", () => {
    expect(checkBody(at({ lat: null }), null)).toMatch(/place/);
    expect(checkBody(at({ date: "" }), null)).toMatch(/date/);
    expect(checkBody(at({ question: "times" }), null)).toMatch(/length/);
    expect(checkBody(at({ question: "times", object: "2" }), null)).toMatch(/both/);
    expect(checkBody(at({ question: "times", how: "photo" }), null)).toMatch(/photo/);
  });
  it("sends no shadow when only the sun is asked", () => expect(checkBody(at({ object: "2", shadow: "3" }), null)).toMatchObject({ shadow: null, time: "08:05", date_to: null }));
  it("needs no place for the band", () => expect(checkBody(at({ question: "places", lat: null, lon: null, object: "2", shadow: "3" }), null)).toMatchObject({ lat: null, shadow: { object: 2, shadow: 3, error_pct: 3 } }));
  it("turns any direction into 0 to 360", () => expect(shadowBody(at({ direction: "-90" }), null)).toEqual({ shadow_direction: 270, direction_error: 5 }));
  it("a saved question comes back the same", () => {
    for (const v of [at({ question: "times", range: true, dateTo: "2025-04-20", object: "2", shadow: "3,5" }), at({ question: "places", how: "height", height: "31", direction: "12" })]) {
      const inputs = checkBody(v, null);
      if (typeof inputs === "string") throw new Error(inputs);
      const again = reopen({ id: 1, name: "", kind: v.question, created_at: "", inputs, result: {} });
      expect(checkBody(again, null)).toEqual(inputs);
    }
  });
});

describe("photo marks", () => {
  it("needs the foot, the end of the shadow and a view angle", () => {
    expect(photoBody(marks)).toMatchObject({ fov: 65, heading: null });
    expect(photoBody({ ...marks, tip: null })).toBeNull();
    expect(photoBody({ ...marks, fov: "" })).toBeNull();
    expect(photoBody({ ...marks, heading: "370" })?.heading).toBe(10);
  });
});

describe("words", () => {
  it("reads numbers", () => expect([num("1,5"), num(" 2 "), num(""), num("a")]).toEqual([1.5, 2, null, null]));
  it("writes clock times", () => {
    expect(clock("2025-03-20T08:30:31+02:00")).toBe("08:31");
    expect(clock("2025-03-20T23:59:45+02:00")).toBe("23:59");
    expect(minuteText(1440)).toBe("24:00");
    expect([about(1), about(26.4), about(125)]).toEqual(["about a minute", "about 26 minutes", "about 2 hours"]);
  });
  it("joins days in a row and starts anew after a gap or another number of times", () => {
    const day = (date: string, n: number) => ({ date, spans: Array.from({ length: n }, (): [number, number] => [1, 2]) });
    expect(stretches([day("a", 0), day("b", 1), day("c", 1), day("d", 2), day("e", 0), day("f", 2)]).map((s) => [s.from, s.to])).toEqual([["b", "c"], ["d", "d"], ["f", "f"]]);
  });
});

describe("the line over the day", () => {
  const at = (local: string, elevation: number) => ({ local: `2025-10-26T${local}:00`, elevation });
  it("ends at midnight and gives the hour that comes twice one height", () => {
    expect(dayLine([at("00:00", 1), at("02:00", 2), at("02:30", 3), at("02:00", 4), at("02:30", 5), at("03:00", 6), at("00:00", 7)])).toEqual([[0, 1], [120, 2], [150, 3], [180, 6], [1440, 7]]);
    expect(dayLine([])).toEqual([]);
  });
});
