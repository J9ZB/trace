/** The inputs of the Sun page and how they become a question for the backend. No drawing here. */
import { create } from "zustand";
import { project } from "@/lib/api";
import { localTimeZone } from "@/lib/time";
import type { CheckBody, Inputs, Measured, PhotoBody, PhotoMarks, SavedCheck, ShadowBody } from "./types";
import { plural } from "@/lib/format";
import { tr } from "@/lib/i18n";

const two = (n: number) => String(n).padStart(2, "0");

export function fresh(now = new Date()): Inputs {
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return {
    question: "day", lat: null, lon: null, date: day, range: false, dateTo: day, time: `${two(now.getHours())}:${two(now.getMinutes())}`,
    tz: localTimeZone(), tzFrom: tr("This PC's timezone"), how: "lengths", object: "", shadow: "", errorPct: "3", height: "", heightError: "2",
    direction: "", directionError: "5", photo: null,
  };
}

/**
 * The sun over the day as minutes and heights. The last point is midnight at the end of the day. When clocks go back,
 * one hour comes twice; the second one is left out, so that every minute has one height.
 */
export function dayLine(path: { local: string; elevation: number }[]): [number, number][] {
  const out: [number, number][] = [];
  path.forEach((p, i) => {
    const m = i && i === path.length - 1 && minutesOf(p.local) < 720 ? 1440 : minutesOf(p.local);
    if (!out.length || m > out[out.length - 1][0]) out.push([m, p.elevation]);
  });
  return out;
}

/** Stays while other screens are open. A new project starts empty: its photos have other numbers. */
export const useSun = create<{ tag: string; v: Inputs; set: (v: Partial<Inputs>) => void }>((set) => ({
  tag: "",
  v: fresh(),
  set: (v) => set((s) => ({ tag: project.tag, v: { ...(s.tag === project.tag ? s.v : fresh()), ...v } })),
}));

/** A number from a text box; a decimal comma is fine. Null when it is not a number. */
export function num(text: string): number | null {
  const t = text.trim().replace(",", ".");
  const n = t ? Number(t) : NaN;
  return Number.isFinite(n) ? n : null;
}

export function photoBody(p: PhotoMarks | null): PhotoBody | null {
  if (!p?.base || !p.tip) return null;
  const [fov, err, heading] = [num(p.fov), num(p.fovError), num(p.heading)];
  if (fov === null || fov < 3 || fov > 150 || err === null || err < 0 || err > 60) return null;
  return {
    evidence_id: p.evidence_id, frame: p.frame, fov, fov_error_pct: err, base: p.base, top: p.top, tip: p.tip, horizon: p.horizon,
    heading: heading === null ? null : ((heading % 360) + 360) % 360, heading_error: Math.min(90, Math.max(0, num(p.headingError) ?? 5)),
  };
}

/** The shadow as the backend wants it, or the reason why there is none yet. */
export function shadowBody(v: Inputs, measured: Measured | null): ShadowBody | string {
  if (v.how === "photo") {
    if (!v.photo) return tr("Choose the photo with the shadow.");
    if (!v.photo.base || !v.photo.tip) return tr("Mark the bottom of the object and the end of its shadow on the photo.");
    if (!photoBody(v.photo)) return tr("Enter the view angle of the camera, between 3° and 150°.");
    if (!measured) return tr("Reading the photo.");
    if (measured.sun_height === undefined && measured.shadow_direction === undefined) return tr("Mark the top of the object too, or enter the direction the camera looked.");
    return {
      ...(measured.sun_height !== undefined ? { sun_height: measured.sun_height, low: measured.low, high: measured.high } : {}),
      ...(measured.shadow_direction !== undefined ? { shadow_direction: measured.shadow_direction, direction_error: Math.min(90, Math.max(0.1, measured.direction_error)) } : {}),
    };
  }
  const out: ShadowBody = {};
  if (v.how === "lengths") {
    const [o, s] = [num(v.object), num(v.shadow)];
    if (o !== null && s !== null) Object.assign(out, { object: o, shadow: s, error_pct: num(v.errorPct) ?? 3 });
    else if ((o !== null) !== (s !== null) && !v.direction.trim()) return tr("Enter both lengths: the object and its shadow.");
  } else {
    const h = num(v.height);
    if (h !== null) Object.assign(out, { sun_height: h, height_error: num(v.heightError) ?? 2 });
  }
  const d = num(v.direction);
  if (d !== null) Object.assign(out, { shadow_direction: ((d % 360) + 360) % 360, direction_error: num(v.directionError) ?? 5 });
  if (!Object.keys(out).length) return v.how === "lengths" ? tr("Enter the length of an object and its shadow, or only the direction of the shadow.") : tr("Enter the height of the sun, or only the direction of the shadow.");
  return out;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}(:\d{2})?$/;

/** The whole question, or what is still missing. */
export function checkBody(v: Inputs, measured: Measured | null): CheckBody | string {
  if (v.question !== "places" && (v.lat === null || v.lon === null)) return tr("Choose the place: search for it, or click the map.");
  if (!DATE.test(v.date)) return tr("Choose a date.");
  const many = v.question === "times" && v.range;
  if (many && !DATE.test(v.dateTo)) return tr("Choose the last day.");
  if (v.question !== "times" && !TIME.test(v.time)) return tr("Choose a time.");
  if (!v.tz.trim()) return tr("Choose a timezone.");
  const shadow = v.question === "day" ? null : shadowBody(v, measured);
  if (typeof shadow === "string") return shadow;
  return {
    lat: v.lat, lon: v.lon, date: v.date, date_to: many ? v.dateTo : null, time: TIME.test(v.time) ? v.time : "12:00", tz: v.tz.trim(), shadow,
    photo: v.question !== "day" && v.how === "photo" ? photoBody(v.photo) : null,
  };
}

const text = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

/** Puts a saved check back into the boxes. */
export function reopen(c: SavedCheck): Inputs {
  const { inputs: b, kind } = c;
  const s = b.shadow;
  return {
    ...fresh(), question: kind, lat: b.lat, lon: b.lon, date: b.date, range: !!b.date_to && b.date_to !== b.date, dateTo: b.date_to ?? b.date,
    time: b.time.slice(0, 5), tz: b.tz, tzFrom: "", how: b.photo ? "photo" : s?.sun_height != null ? "height" : "lengths",
    object: text(s?.object), shadow: text(s?.shadow), errorPct: text(s?.error_pct) || "3",
    height: b.photo ? "" : text(s?.sun_height), heightError: text(s?.height_error) || "2",
    direction: b.photo ? "" : text(s?.shadow_direction), directionError: b.photo ? "5" : text(s?.direction_error) || "5",
    photo: b.photo ? {
      evidence_id: b.photo.evidence_id, frame: b.photo.frame, name: b.photo.name ?? "", base: b.photo.base, top: b.photo.top, tip: b.photo.tip, horizon: b.photo.horizon,
      fov: text(b.photo.fov), fovError: text(b.photo.fov_error_pct), heading: text(b.photo.heading), headingError: text(b.photo.heading_error),
    } : null,
  };
}

/** Clock part of a local time with offset: "2025-03-20T08:30:03+02:00" gives "08:30". Rounded to the minute. */
export function clock(iso: string): string {
  const [h, m, s] = iso.slice(11, 19).split(":").map(Number);
  const t = h * 60 + m + (s >= 30 ? 1 : 0);
  return minuteText(Math.min(t, 1439));
}

/** Minutes since midnight as a clock time. The end of the day is 24:00. */
export function minuteText(m: number): string {
  const t = Math.min(1440, Math.max(0, Math.round(m)));
  return `${two(Math.floor(t / 60))}:${two(t % 60)}`;
}

export const minutesOf = (iso: string) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)) + Number(iso.slice(17, 19) || 0) / 60;

/** "about 26 minutes", "about 2 hours" */
export function about(minutes: number): string {
  if (minutes < 1.5) return tr("about a minute");
  if (minutes < 90) return tr("about {0}", plural(Math.round(minutes), "minute"));
  const h = Math.round((minutes / 60) * 2) / 2;
  return Number.isInteger(h) ? tr("about {0}", plural(h, "hour")) : tr("about {0} hours", h);
}

/** Days next to each other with possible times, as one stretch each. For the list below the calendar. */
export function stretches(days: { date: string; spans: [number, number][] }[]): { from: string; to: string; first: [number, number][]; last: [number, number][] }[] {
  const out: ReturnType<typeof stretches> = [];
  let open = false;
  for (const d of days) {
    if (!d.spans.length) {
      open = false;
      continue;
    }
    const at = out[out.length - 1];
    if (open && at.last.length === d.spans.length) Object.assign(at, { to: d.date, last: d.spans });
    else out.push({ from: d.date, to: d.date, first: d.spans, last: d.spans });
    open = true;
  }
  return out;
}
