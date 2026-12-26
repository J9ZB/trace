import { describe, expect, it } from "vitest";
import { layoutOf, mapAddress, matching, movePin, moveSection, stepPin, type PinnedItem } from "./pins";

const pin = (id: number, over: Partial<PinnedItem> = {}): PinnedItem => ({ id, kind: "evidence", ref_id: id * 10, frame: null, note: "", section_id: null, title: `item ${id}`, type: "image", detail: "", thumb: null, time_utc: null, lat: null, lon: null, gone: false, ...over });
const data = { sections: [{ id: 7, name: "A", text: "" }, { id: 8, name: "B", text: "" }], pins: [pin(1), pin(2), pin(3, { section_id: 7 }), pin(4, { section_id: 8 })] };
const layout = layoutOf(data);
const order = (l: typeof layout) => l.map((p) => p.pins);

describe("order of the pinned list", () => {
  it("starts with the pins without a section", () => {
    expect(layout).toEqual([{ section_id: null, pins: [1, 2] }, { section_id: 7, pins: [3] }, { section_id: 8, pins: [4] }]);
  });
  it("moves a pin before another, to an end, and nowhere", () => {
    expect(order(movePin(layout, 2, null, 1))).toEqual([[2, 1], [3], [4]]);
    expect(order(movePin(layout, 1, 8, null))).toEqual([[2], [3], [4, 1]]);
    expect(movePin(layout, 1, null, 1)).toBe(layout);
  });
  it("steps across the edge of a section and stops at the ends", () => {
    expect(order(stepPin(layout, 1, 1))).toEqual([[2, 1], [3], [4]]);
    expect(order(stepPin(layout, 2, 1))).toEqual([[1], [2, 3], [4]]);
    expect(order(stepPin(layout, 3, -1))).toEqual([[1, 2, 3], [], [4]]);
    expect(stepPin(layout, 1, -1)).toBe(layout);
    expect(stepPin(layout, 4, 1)).toBe(layout);
  });
  it("moves a section, never before the pins without one", () => {
    expect(moveSection(layout, 8, -1).map((p) => p.section_id)).toEqual([null, 8, 7]);
    expect(moveSection(layout, 7, -1)).toBe(layout);
    expect(moveSection(layout, 8, 1)).toBe(layout);
  });
});

describe("what a pin leads to", () => {
  it("is found by title, detail or note, and by type", () => {
    const pins = [pin(1, { note: "red door" }), pin(2, { type: "audio" }), pin(3, { type: "audio", kind: "audio" })];
    expect(matching(pins, "door RED", "").map((p) => p.id)).toEqual([1]);
    expect(matching(pins, "", "sound").map((p) => p.id)).toEqual([2]);
    expect(matching(pins, "", "audio").map((p) => p.id)).toEqual([3]);
  });
  it("has a map address only when there is something to show", () => {
    expect(mapAddress(pin(1, { type: "document" }))).toBeNull();
    expect(mapAddress(pin(1, { gone: true, lat: 1, lon: 2 }))).toBeNull();
    expect(mapAddress(pin(1, { type: "video", frame: 5, lat: 0, lon: 0 }))).toContain("evidence=10&frame=5&lat=0&lon=0");
    expect(mapAddress(pin(1, { kind: "place", map_id: 3 }))).toBe("/landmark?map=3&pin=10");
  });
});
