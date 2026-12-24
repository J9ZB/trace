import { describe, expect, it } from "vitest";
import world from "world-atlas/countries-50m.json";
import { fits, mainsOf, mainsText } from "./mains";

const ids = new Map(world.objects.countries.geometries.map((g) => [g.properties.name, g.id as string | undefined]));

describe("mains frequency by country", () => {
  it.each([["Saudi Arabia", 60], ["Bahrain", 50], ["United Arab Emirates", 50], ["United States of America", 60], ["Brazil", 60], ["South Korea", 60], ["China", 50], ["Argentina", 50], ["Japan", "both"], ["Philippines", 60], ["Kosovo", 50], ["Antarctica", null]])("%s", (name, hz) => {
    expect(ids.has(name as string)).toBe(true);
    expect(mainsOf(ids.get(name as string))).toBe(hz);
  });
  it("finds every listed country on the map", () => {
    const sixty = [...ids.values()].filter((i) => mainsOf(i) === 60);
    expect(sixty.length).toBe(45);
    expect([...ids.values()].filter((i) => mainsOf(i) === "both").length).toBe(4);
  });
  it("keeps a country with both for either hum", () => {
    expect(fits("392", 50) && fits("392", 60)).toBe(true);
    expect(fits("682", 50)).toBe(false);
    expect(mainsText("392")).toContain("Osaka");
  });
});
