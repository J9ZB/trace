import { isolate, rtl, tr } from "./i18n";

export type TzMode = "utc" | "case" | "local";
export type Clock = "24" | "12";

function keptClock(): Clock {
  try {
    return localStorage.getItem("trace.clock") === "12" ? "12" : "24";
  } catch {
    return "24";
  }
}

let clock = keptClock();
export const currentClock = (): Clock => clock;
export function setClock(c: Clock) {
  clock = c;
  try {
    localStorage.setItem("trace.clock", c);
  } catch {
    /* only the memory of it is lost */
  }
}

const two = (n: number) => String(n).padStart(2, "0");

/** "19:58:06", or "07:58:06 PM" on a 12-hour clock. Leave out the seconds to show none. */
export function clockText(hour: number, minute: number, second?: number): string {
  const rest = `${two(minute)}${second === undefined ? "" : `:${two(second)}`}`;
  return clock === "24" ? `${two(hour)}:${rest}` : `${two(hour % 12 || 12)}:${rest} ${hour < 12 ? tr("AM") : tr("PM")}`;
}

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

/** "19:58", the time of an instant in a zone, for a time field. Those always want 24 hours and plain digits. */
export function hourOf(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(parseIso(iso));
}

/** "2026-12-04 19:58:06 UTC+3", or with "07:58:06 PM" on a 12-hour clock */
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
  const time = clockText(Number(get("hour")), Number(get("minute")), opts.seconds === false ? undefined : Number(get("second")));
  const text = `${get("year")}-${get("month")}-${get("day")} ${time}${opts.offset === false ? "" : ` ${offsetLabel(d, timeZone)}`}`;
  return rtl && clock === "12" ? `\u2066${text}\u2069` : isolate(text);
}
