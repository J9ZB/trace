import { expect, test } from "vitest";
import { breaks, ridges } from "./ridges";

test("a case keeps its own pattern and other cases get another", () => {
  expect(ridges("C:/cases/a", 5, 10)).toEqual(ridges("C:/cases/a", 5, 10));
  expect(ridges("C:/cases/a", 5, 10)).not.toEqual(ridges("C:/cases/b", 5, 10));
  expect(breaks("a", 4, 10)).toHaveLength(4);
});

test("rings are closed, finite and do not cross their neighbours", () => {
  for (const key of ["a", "b", "case-01", "C:/x/y z", ""]) {
    const rings = ridges(key, 30, 10, 48);
    const radii = rings.map((d) => {
      expect(d).toMatch(/^M.*Z$/);
      expect(d).not.toContain("NaN");
      return [...d.matchAll(/ (-?[\d.]+) (-?[\d.]+)(?=Q|Z)/g)].map((m) => Math.hypot(Number(m[1]), Number(m[2])));
    });
    for (let k = 1; k < radii.length; k++) radii[k].forEach((v, i) => expect(v).toBeGreaterThan(radii[k - 1][i]));
  }
});
