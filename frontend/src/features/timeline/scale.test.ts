import { describe, expect, it } from "vitest";
import { DAY, HOUR, MIN, fromWall, spanLabel, stack, tickStep, ticks, wall, zoneOffsetMs } from "./scale";

const T = (iso: string) => Date.parse(iso);

describe("timezone offsets", () => {
  it("knows fixed and DST zones", () => {
    expect(zoneOffsetMs(T("2024-05-01T00:00:00Z"), "UTC")).toBe(0);
    expect(zoneOffsetMs(T("2024-05-01T00:00:00Z"), "Asia/Qatar")).toBe(3 * HOUR);
    expect(zoneOffsetMs(T("2024-05-01T00:00:00Z"), "Asia/Kolkata")).toBe(5.5 * HOUR);
    expect(zoneOffsetMs(T("2024-01-15T12:00:00Z"), "Europe/London")).toBe(0);
    expect(zoneOffsetMs(T("2024-07-15T12:00:00Z"), "Europe/London")).toBe(HOUR);
    expect(zoneOffsetMs(T("2024-07-15T12:00:00Z"), "America/New_York")).toBe(-4 * HOUR);
  });

  it("round-trips wall clock times, including across a DST change", () => {
    const t = fromWall(2024, 2, 31, 3, 30, "Europe/London"); // 31 Mar 2024, after the 01:00 UTC switch
    expect(new Date(t).toISOString()).toBe("2024-03-31T02:30:00.000Z");
    expect(wall(t, "Europe/London")).toMatchObject({ y: 2024, mo: 2, d: 31, h: 3, mi: 30 });
  });
});

describe("axis ticks shift with the display timezone", () => {
  const start = T("2024-05-01T00:00:00Z");
  const end = T("2024-05-02T00:00:00Z");
  const msPerPx = (6 * HOUR) / 120; // 6-hour ticks

  it("labels are wall-clock times in the chosen zone", () => {
    const utc = ticks(start, end, msPerPx, "UTC");
    expect(utc.map((t) => t.label)).toEqual(["May 1", "06:00", "12:00", "18:00", "May 2"]);
    expect(utc[1].t).toBe(T("2024-05-01T06:00:00Z"));

    const qa = ticks(start, end, msPerPx, "Asia/Qatar");
    // Qatar midnight is 21:00 UTC the day before, so the same window starts at 03:00 Qatar time
    expect(qa.map((t) => t.label)).toEqual(["06:00", "12:00", "18:00", "May 2"]);
    expect(qa[0].t).toBe(T("2024-05-01T03:00:00Z"));
    expect(qa.find((t) => t.major)!.t).toBe(T("2024-05-01T21:00:00Z"));
  });

  it("the same instant gets a label shifted by exactly the offset", () => {
    const hourly = (60 * MIN) / 100;
    const utc = ticks(start, start + 6 * HOUR, hourly, "UTC");
    const qa = ticks(start, start + 6 * HOUR, hourly, "Asia/Qatar");
    const ny = ticks(start, start + 6 * HOUR, hourly, "America/New_York");
    const at = (list: typeof utc, t: number) => list.find((x) => x.t === t)?.label;
    const t2 = T("2024-05-01T02:00:00Z");
    expect(at(utc, t2)).toBe("02:00");
    expect(at(qa, t2)).toBe("05:00");
    expect(at(ny, t2)).toBe("22:00");
  });

  it("half-hour zones still tick on :00 and :30 of their own clock", () => {
    const list = ticks(start, start + 3 * HOUR, (30 * MIN) / 100, "Asia/Kolkata");
    expect(list.every((t) => /:(00|30)$/.test(t.label))).toBe(true);
    expect(list[0].t).toBe(T("2024-05-01T00:00:00Z")); // 05:30 IST
    expect(list[0].label).toBe("05:30");
  });

  it("day ticks fall on local midnight and step sizes grow with zoom", () => {
    const days = ticks(start, start + 5 * DAY, DAY / 120, "Asia/Qatar");
    expect(days.map((d) => d.label)).toEqual(["May 2", "May 3", "May 4", "May 5", "May 6"]); // May 6 00:00 Qatar = May 5 21:00Z
    expect(days[0].t).toBe(T("2024-05-01T21:00:00Z"));
    expect(tickStep(1000)).toBeLessThan(tickStep(1_000_000));
  });
});

describe("span labels", () => {
  it("formats like the header", () => {
    expect(spanLabel(16 * DAY + 22 * HOUR + 5 * MIN)).toBe("16 d 22 h");
    expect(spanLabel(3 * HOUR + 5 * MIN)).toBe("3 h 5 min");
    expect(spanLabel(45_000)).toBe("45 s");
  });
});

describe("stacking", () => {
  it("puts overlapping items on new rows and numbers the stack", () => {
    const { placements, folds } = stack([{ x: 0, w: 50 }, { x: 10, w: 50 }, { x: 20, w: 50 }, { x: 200, w: 50 }], 3);
    expect(placements.map((p) => p.row)).toEqual([0, 1, 2, 0]);
    expect(placements.map((p) => p.stack)).toEqual([1, 2, 3, 0]);
    expect(folds.size).toBe(0);
  });

  it("numbers never exceed the row count, even in a long chain of overlaps", () => {
    const boxes = Array.from({ length: 400 }, (_, i) => ({ x: i * 20, w: 60 }));
    const { placements } = stack(boxes, 4);
    expect(Math.max(...placements.map((p) => p.stack))).toBeLessThanOrEqual(4);
    expect(placements.filter((p) => !p.folded).every((p) => p.stack === p.row + 1)).toBe(true);
  });

  it("folds what does not fit into a +N badge", () => {
    const boxes = Array.from({ length: 6 }, (_, i) => ({ x: i, w: 40 }));
    const { placements, folds } = stack(boxes, 2);
    expect(placements.filter((p) => p.folded)).toHaveLength(4);
    expect([...folds.values()].reduce((a, b) => a + b, 0)).toBe(4);
  });
});
