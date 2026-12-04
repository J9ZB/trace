import { describe, expect, it } from "vitest";
import { formatTime, offsetLabel } from "./time";
import { formatBytes, formatDuration, shortHash } from "./format";

describe("formatDuration", () => {
  it("formats hh:mm:ss and rounds without overflow", () => {
    expect(formatDuration(3725.4)).toBe("01:02:05");
    expect(formatDuration(14)).toBe("00:00:14");
    expect(formatDuration(59.9996, true)).toBe("00:01:00.000");
    expect(formatDuration(1.01, true)).toBe("00:00:01.010");
    expect(formatDuration(null)).toBe("—");
  });
});

describe("time formatting", () => {
  const iso = "2026-12-04T01:58:06.474007Z";

  it("formats UTC with explicit label", () => {
    expect(formatTime(iso, "UTC")).toBe("2026-12-04 01:58:06 UTC");
  });

  it("shifts into Riyadh (UTC+3)", () => {
    expect(formatTime(iso, "Asia/Riyadh")).toBe("2026-12-04 04:58:06 UTC+3");
  });

  it("handles half-hour offsets and date rollover", () => {
    expect(formatTime("2026-12-04T22:00:00Z", "Asia/Kolkata")).toBe("2026-12-05 03:30:00 UTC+5:30");
  });

  it("handles negative offsets with DST", () => {
    expect(offsetLabel(new Date("2026-07-01T12:00:00Z"), "America/New_York")).toBe("UTC-4");
    expect(offsetLabel(new Date("2026-01-01T12:00:00Z"), "America/New_York")).toBe("UTC-5");
    expect(offsetLabel(new Date("2026-01-01T12:00:00Z"), "UTC")).toBe("UTC");
    expect(offsetLabel(new Date("2026-01-01T12:00:00Z"), "Europe/London")).toBe("UTC");
  });

  it("treats naive timestamps as UTC and passes through junk", () => {
    expect(formatTime("2026-12-04T01:58:06", "UTC")).toBe("2026-12-04 01:58:06 UTC");
    expect(formatTime(null, "UTC")).toBe("—");
    expect(formatTime("not a date", "UTC")).toBe("not a date");
  });
});

describe("format helpers", () => {
  it("formats bytes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.50 KB");
    expect(formatBytes(5 * 1024 * 1024 * 1024)).toBe("5.00 GB");
  });
  it("shortens hashes", () => {
    expect(shortHash("abcdef0123456789", 6)).toBe("abcdef…");
  });
});
