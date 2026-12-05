import { describe, expect, it } from "vitest";
import { constrain, fit, frameAt, frameTimeLabel, seekTime, stripFrames, toImage, toScreen, zoomAt } from "./viewport";

describe("viewer viewport", () => {
  it("fits the whole image centred in the box", () => {
    const v = fit(400, 200, 1000, 600, 0);
    expect(v.scale).toBe(2.5);
    const [sx, sy] = toScreen(v, 200, 100);
    expect(sx).toBeCloseTo(500);
    expect(sy).toBeCloseTo(300);
  });

  it("zooming keeps the point under the cursor fixed", () => {
    const v = fit(400, 200, 1000, 600);
    const before = toImage(v, 123, 456);
    const z = zoomAt(v, 3, 123, 456);
    expect(z.scale).toBeCloseTo(v.scale * 3);
    const after = toImage(z, 123, 456);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
  });

  it("screen and image coordinates round-trip", () => {
    const v = { scale: 4, x0: 10.25, y0: -3 };
    const [ix, iy] = toImage(v, ...toScreen(v, 77.5, 12));
    expect(ix).toBeCloseTo(77.5);
    expect(iy).toBeCloseTo(12);
  });

  it("cannot pan the image fully out of view", () => {
    const c = constrain({ scale: 1, x0: 5000, y0: -5000 }, 400, 200, 800, 600);
    expect(toScreen(c, 0, 0)[0]).toBeLessThanOrEqual(800 - 40 + 1e-9);
    expect(toScreen(c, 400, 200)[1]).toBeGreaterThanOrEqual(40 - 1e-9);
  });
});

describe("frame numbers", () => {
  it("maps media time to frames for constant and variable rate video", () => {
    expect(frameAt(0, 90, 30)).toBe(0);
    expect(frameAt(37 / 30, 90, 30)).toBe(37);
    expect(frameAt(seekTime(37, 90, 30), 90, 30)).toBe(37);
    expect(frameAt(99, 90, 30)).toBe(89);
    const times = [0, 0.04, 0.1, 0.2];
    expect(frameAt(0.05, 4, 25, times)).toBe(1);
    expect(frameAt(seekTime(2, 4, 25, times), 4, 25, times)).toBe(2);
  });

  it("labels and strips", () => {
    expect(frameTimeLabel(61.2345)).toBe("01:01.234");
    expect(stripFrames(90, 10)).toEqual([0, 10, 20, 30, 40, 49, 59, 69, 79, 89]);
    expect(stripFrames(3, 10)).toEqual([0, 1, 2]);
  });
});
