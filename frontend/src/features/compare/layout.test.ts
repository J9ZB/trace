import { describe, expect, it } from "vitest";
import { centred, css, place, toPixels } from "./layout";

const a = { w: 1200, h: 800 };
const b = { w: 600, h: 600 };

describe("laying one picture over another", () => {
  it("fits B in the middle of A", () => {
    const m = centred(a, b);
    expect(place(m, 0, 0)).toEqual([200, 0]);
    expect(place(m, 600, 600)).toEqual([1000, 800]);
  });
  it("turns shares of the picture into pixels", () => {
    const m = toPixels([[0.5, 0, 0.25], [0, 0.5, 0.25], [0.2, 0, 1]], a, b);
    const [x, y] = place(m, 600, 300); // the right edge of B, half way down
    expect(x).toBeCloseTo((0.75 / 1.2) * 1200);
    expect(y).toBeCloseTo((0.5 / 1.2) * 800);
  });
  it("writes the matrix column by column", () => {
    expect(css([[1, 2, 3], [4, 5, 6], [7, 8, 9]])).toBe("matrix3d(1,4,0,7,2,5,0,8,0,0,1,0,3,6,0,9)");
  });
});
