import { isolate } from "./i18n";

export type TzMode = "utc" | "case" | "local";

export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function resolveZone(mode: TzMode, caseTz: string | undefined): string {
  if (mode === "utc") return "UTC";
  if (mode === "case") return caseTz || "UTC";
  return localTimeZone();
}

/** Offset label for an instant in a zone, e.g. "UTC+3", "UTC+5:30", "UTC". */
export function offsetLabel(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(date);
  const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = name.match(/GMT([+-])(\d{2}):(\d{2})/);
  if (!m || (m[2] === "00" && m[3] === "00")) return "UTC"; // some engines report UTC as "GMT+00:00"
  const h = String(Number(m[2]));
  return m[3] === "00" ? `UTC${m[1]}${h}` : `UTC${m[1]}${h}:${m[3]}`;
}

export function parseIso(iso: string): Date {
  // Backend stores UTC with a trailing Z; accept naive strings as UTC too.
  return new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
}

/** "2026-12-04", the day of an instant in a zone, for a date field. */
export function dayOf(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(parseIso(iso));
}

/** "2026-12-04 07:58:06 UTC+3" */
export function formatTime(iso: string | null | undefined, timeZone: string, opts: { seconds?: boolean; offset?: boolean } = {}): string {
  if (!iso) return "—";
  const d = parseIso(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: opts.seconds === false ? undefined : "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const time = opts.seconds === false ? `${get("hour")}:${get("minute")}` : `${get("hour")}:${get("minute")}:${get("second")}`;
  return isolate(`${get("year")}-${get("month")}-${get("day")} ${time}${opts.offset === false ? "" : ` ${offsetLabel(d, timeZone)}`}`);
}
