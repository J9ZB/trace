import { describe, expect, it } from "vitest";
import { signed, clampRange, fmtTime, freqTicks, freqToUnit, fromScale, toScale, unitToFreq, zoomFreq, zoomRange, type FreqScale } from "./scale";
import { hitAnnotation, paint, pickLevel } from "./render";
import type { Annotation, Matrix } from "./types";

const SCALES: FreqScale[] = ["linear", "log", "mel", "bark"];
const view = { t0: 0, t1: 10, f0: 0, f1: 20000 };

describe("frequency scales", () => {
  it("round-trip on every scale", () => {
    for (const s of SCALES)
      for (const f of [25, 440, 5000, 19000]) {
        expect(fromScale(toScale(f, s), s)).toBeCloseTo(f, 6);
        expect(unitToFreq(freqToUnit(f, view, s), view, s)).toBeCloseTo(f, 6);
      }
  });
  it("matches the usual reference values", () => {
    expect(toScale(1000, "mel")).toBeCloseTo(1000, 0);
    expect(toScale(1000, "bark")).toBeCloseTo(8.53, 2);
  });
  it("ticks stay in view and keep their distance", () => {
    for (const s of SCALES) {
      const t = freqTicks(view, s, 8);
      expect(t.length).toBeGreaterThan(3);
      expect(t.every((f) => f >= 0 && f <= 20000)).toBe(true);
    }
  });
});

describe("zoom", () => {
  it("keeps the point under the cursor in place", () => {
    const [a, b] = zoomRange(0, 100, 30, 0.5, 0, 100, 0.01);
    expect([a, b]).toEqual([15, 65]);
    expect((30 - a) / (b - a)).toBeCloseTo(0.3);
  });
  it("never leaves the limits", () => {
    expect(clampRange(-5, 5, 0, 100, 1)).toEqual([0, 10]);
    expect(clampRange(95, 105, 0, 100, 1)).toEqual([90, 100]);
    expect(zoomRange(0, 100, 50, 9, 0, 100, 1)).toEqual([0, 100]);
    expect(zoomFreq(view, 500, 5, 22050, "log")).toEqual([0, 22050]);
  });
});

it("formats times", () => {
  expect(fmtTime(61.5, 0.1)).toBe("1:01.5");
  expect(fmtTime(59.99, 1)).toBe("1:00");
  expect(fmtTime(3725, 1)).toBe("1:02:05");
});

describe("picture", () => {
  const m: Matrix = { data: new Float32Array([-100, -60, 0, NaN]), rows: 2, cols: 2, view: { t0: 0, t1: 2, f0: 0, f1: 100 }, scale: "linear" };
  const ramp = Array.from({ length: 256 }, (_, i) => [i, i, i]);
  it("puts low frequencies at the bottom and marks missing sound", () => {
    const px = paint(m, ramp, -100, 0);
    expect([px[8], px[12]]).toEqual([0, 102]); // bottom row
    expect(px[0]).toBe(255); // top left
    expect(px[7]).toBe(0); // transparent where there is no sound
  });
  it("reads the level under the cursor", () => {
    expect(pickLevel(m, 1.5, 20)).toBe(-60);
    expect(pickLevel(m, 1.5, 80)).toBeNull();
    expect(pickLevel(m, 5, 20)).toBeNull();
  });
  it("finds the drawing under the eraser", () => {
    const a = (id: number, shape: Annotation["shape"], points: [number, number][]) => ({ id, shape, points }) as Annotation;
    const list = [a(1, "rect", [[1, 10], [2, 50]]), a(2, "line", [[3, 0], [5, 100]]), a(3, "note", [[8, 50]])];
    const xy = (t: number, f: number): [number, number] => [t * 100, f * 4];
    expect(hitAnnotation(list, xy, 100, 100)?.id).toBe(1);
    expect(hitAnnotation(list, xy, 400, 203)?.id).toBe(2);
    expect(hitAnnotation(list, xy, 804, 204)?.id).toBe(3);
    expect(hitAnnotation(list, xy, 650, 30)).toBeNull();
  });
});

it("never shows minus zero", () => {
  expect([signed(-0.001), signed(0.001), signed(0.126), signed(-1.5)]).toEqual(["0.00", "0.00", "+0.13", "-1.50"]);
});
