import { describe, expect, it } from "vitest";
import { STEPS } from "./steps";
import { placeCard, visibleBox, type Box } from "./place";
import { NAV } from "@/app/nav";

const screen = { width: 1440, height: 900 };
const card = { width: 380, height: 200 };
const covers = (p: { left: number; top: number }, b: Box) => p.left < b.left + b.width && p.left + card.width > b.left && p.top < b.top + b.height && p.top + card.height > b.top;

describe("tour", () => {
  it("only visits screens that exist", () => {
    for (const s of STEPS) expect(NAV.map((n) => n.path)).toContain(s.path);
  });

  it("puts the card next to what is lit, and never off the screen", () => {
    const small: Box[] = [
      { left: 200, top: 20, width: 400, height: 60 }, // room below
      { left: 200, top: 800, width: 400, height: 60 }, // only above
      { left: 0, top: 0, width: 300, height: 900 }, // only beside
      { left: 1140, top: 0, width: 300, height: 900 },
    ];
    for (const rtl of [false, true])
      for (const b of [...small, { left: 0, top: 0, width: 1440, height: 900 }]) {
        const p = placeCard(b, card, screen, rtl);
        expect(p.left).toBeGreaterThanOrEqual(0);
        expect(p.top).toBeGreaterThanOrEqual(0);
        expect(p.left + card.width).toBeLessThanOrEqual(screen.width);
        expect(p.top + card.height).toBeLessThanOrEqual(screen.height);
        if (small.includes(b)) expect(covers(p, b)).toBe(false);
      }
  });

  it("cuts what is lit to the screen", () => {
    expect(visibleBox({ left: 100, top: 700, width: 500, height: 900 }, screen)).toEqual({ left: 94, top: 694, width: 512, height: 202 });
    expect(visibleBox({ left: 100, top: 1200, width: 500, height: 100 }, screen)).toBeNull();
  });
});
