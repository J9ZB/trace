import { describe, expect, it } from "vitest";
import { circle, compass, destination, toUnit, unitMetres } from "@/lib/geo";
import { contours, contourStep, drawInto, fovFromLens, tracePath } from "./model";

describe("contours", () => {
  it("draws a straight line on a slope, at the right place", () => {
    const n = 5;
    const h = Float32Array.from({ length: n * n }, (_, i) => (i % n) * 10); // 0, 10, 20, 30, 40 to the east
    const c = contours(h, n, 25);
    expect(c.length).toBe(4 * 5);
    for (let i = 0; i < c.length; i += 5) expect([c[i], c[i + 2], c[i + 4]]).toEqual([2.5, 2.5, 25]);
  });
  it("closes a ring around a hill and draws nothing on a plain", () => {
    const n = 21;
    const hill = Float32Array.from({ length: n * n }, (_, i) => 100 - 10 * Math.hypot((i % n) - 10, Math.floor(i / n) - 10));
    const c = contours(hill, n, 50);
    const ends = new Map<string, number>();
    for (let i = 0; i < c.length; i += 5) {
      for (const k of [i, i + 2]) {
        const key = `${c[k].toFixed(4)},${c[k + 1].toFixed(4)}`;
        ends.set(key, (ends.get(key) ?? 0) + 1);
      }
    }
    expect(ends.size).toBeGreaterThan(20);
    expect([...ends.values()].every((v) => v % 2 === 0)).toBe(true);
    expect(contours(new Float32Array(n * n).fill(7), n, 5)).toEqual([]);
  });
  it("chooses a round step", () => {
    expect(contourStep(1500)).toBe(100);
    expect(contourStep(9)).toBe(1);
  });
});

describe("skyline drawing", () => {
  const empty = Array(10).fill(null);
  it("fills every column between two points, in both directions", () => {
    expect(drawInto(empty, [0, 0], [0.99, 0.9], false).every((v) => v !== null)).toBe(true);
    const back = drawInto(empty, [0.55, 0.2], [0.35, 0.4], false);
    expect(back.map((v) => (v === null ? null : Number(v.toFixed(2))))).toEqual([null, null, null, 0.4, 0.3, 0.2, null, null, null, null]);
  });
  it("erases and keeps the line inside the picture", () => {
    const full = Array(10).fill(0.5);
    expect(drawInto(full, [0.2, 0], [0.4, 0], true).filter((v) => v === null).length).toBe(3);
    expect(drawInto(empty, [-1, -3], [2, 5], false)[0]).toBe(0);
  });
  it("starts a new line after a gap", () => {
    expect(tracePath([0.1, 0.1, null, 0.2, 0.2], 50, 10)).toBe("M5.0 1.0L15.0 1.0M35.0 2.0L45.0 2.0");
  });
  it("knows a full-frame 50 mm lens", () => expect(fovFromLens(50, 36)).toBeCloseTo(39.6, 1));
});

describe("geo", () => {
  it("moves the right way", () => {
    const [lon, lat] = destination([20, 20], 90, 10_000);
    expect(lat).toBeCloseTo(20, 2);
    expect(lon).toBeCloseTo(20.0957, 3);
    expect(circle([179.99, 0], 5000).some(([x]) => x > 180)).toBe(true);
  });
  it("names directions", () => expect([0, 44, 91, 350, -90].map(compass)).toEqual(["N", "NE", "E", "N", "W"]));
  it("converts to map units", () => {
    expect(toUnit([0, 0])).toEqual([0.5, 0.5]);
    expect(toUnit([180, 85.0511287798])[1]).toBeCloseTo(0, 6);
    expect(unitMetres(60)).toBeCloseTo(20_037_508, -2);
  });
});
