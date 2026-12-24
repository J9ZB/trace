import { describe, expect, it } from "vitest";
import { formatArea, formatDms, formatLength, measureLine, shortestWay, type LonLat } from "./geo";

// distance and bearing from pyproj.Geod(ellps="WGS84")
const KNOWN: [LonLat, LonLat, number, number][] = [
  [[51.531, 25.2854], [51.5312, 25.2855], 22.9883, 61.1914],
  [[55.274376, 25.197197], [46.6753, 24.7136], 869892.0108, 268.2935],
  [[-179.5, 10], [179.5, -10], 2214481.0721, 182.896],
  [[0, 0], [10, 0], 1113194.9079, 90],
  [[10, 80], [-170, 80], 2233651.7148, 0],
  [[2.2945, 48.8584], [-74.0445, 40.6892], 5853103.6773, 291.7901],
  [[151.2, -33.8], [151.2, -33.9], 11091.968, 180],
];

describe("measureLine", () => {
  it("matches pyproj to a millimetre", () => {
    for (const [a, b, m, bearing] of KNOWN) {
      const r = measureLine(a, b);
      expect(Math.abs(r.m - m)).toBeLessThan(0.001);
      expect(Math.abs(((r.bearing - bearing + 540) % 360) - 180)).toBeLessThan(0.001);
    }
  });
  it("gives zero for one place and still answers for opposite points", () => {
    expect(measureLine([5, 5], [5, 5]).m).toBe(0);
    expect(measureLine([0, 0.1], [179.9, 0]).m / 20_000_000).toBeCloseTo(1, 1);
  });
});

describe("shortestWay", () => {
  it("starts and ends exactly, also over the date line", () => {
    for (const [a, b] of KNOWN) {
      const w = shortestWay(a, b);
      expect(w[0]).toEqual(a);
      const end = w[w.length - 1];
      expect(end[1]).toBe(b[1]);
      expect((((end[0] - b[0]) % 360) + 360) % 360).toBeCloseTo(0, 9);
    }
  });
  it("bends towards the pole on a long line", () => {
    const w = shortestWay([2.2945, 48.8584], [-74.0445, 40.6892]);
    expect(Math.max(...w.map((p) => p[1]))).toBeGreaterThan(51);
  });
});

describe("texts", () => {
  it("writes lengths and areas", () => {
    expect(formatLength(12.2)).toBe("12.2 m");
    expect(formatLength(19290.99)).toBe("19,290.99 m");
    expect(formatLength(5_853_103)).toBe("5,853.1 km");
    expect(formatArea(950.04)).toBe("950.0 m²");
    expect(formatArea(2_500_000)).toBe("2.500 km²");
  });
  it("writes degrees, minutes and seconds without 60 seconds", () => {
    expect(formatDms(25.285389, 51.531)).toBe(`25°17'07.4"N 51°31'51.6"E`);
    expect(formatDms(-10.99999999, -0.5)).toBe(`11°00'00.0"S 0°30'00.0"W`);
  });
});
