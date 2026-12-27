import { formatDistance } from "@/lib/geo";
import { UNITS, type Checked, type Kind, type Value } from "./types";
import { plural } from "@/lib/format";
import { isolate, tr } from "@/lib/i18n";

/** What is typed into the answer boxes. */
export interface Draft {
  place: string;
  date: string;
  time: string;
  value: string;
  unit: string;
  text: string;
}

export const draftOf = (kind: Kind, v: Value | null): Draft => ({
  place: v?.lat !== undefined && v.lon !== undefined ? `${v.lat.toFixed(6)}, ${v.lon.toFixed(6)}` : "",
  date: v?.date ?? "",
  time: (v?.time ?? "").slice(0, 5),
  value: v?.value === undefined ? "" : String(v.value),
  unit: v?.unit ?? UNITS[kind]?.[0] ?? "",
  text: kind === "name" ? v?.text ?? "" : "",
});

/** "48.858370, 2.294481", also with a decimal comma when a space or semicolon parts the two numbers. */
export function parsePlace(text: string): { lat: number; lon: number } | null {
  const m = /^\s*([+-]?\d{1,2}(?:[.,]\d+)?)°?\s*(?:[;\s]|,(?=\s*[+-]?\d))\s*([+-]?\d{1,3}(?:[.,]\d+)?)°?\s*$/.exec(text);
  if (!m) return null;
  const [lat, lon] = [m[1], m[2]].map((t) => Number(t.replace(",", ".")));
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/** "1,234" is one thousand and more for some people and one and a bit for others. */
export const doubtful = (text: string) => /^\s*[+-]?[1-9]\d{0,2},\d{3}\s*$/.test(text);

/** A typed number: "12.5", "12,5", "1,234.5" and "1,234,567". Null when it is none or could mean two things. */
export function numberOf(text: string): number | null {
  const t = text.trim();
  if (!t || doubtful(t)) return null;
  const grouped = /^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(t);
  const n = Number(grouped ? t.replaceAll(",", "") : t.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/** The answer to send, or null while it is not complete. */
export function valueOf(kind: Kind, d: Draft): Record<string, unknown> | null {
  if (kind === "coordinates") return parsePlace(d.place);
  if (kind === "datetime") return d.date || d.time ? { ...(d.date ? { date: d.date } : {}), ...(d.time ? { time: d.time } : {}) } : null;
  if (kind === "name") return d.text.trim() ? { text: d.text.trim() } : null;
  const n = numberOf(d.value);
  return n === null ? null : { value: n, unit: d.unit };
}

/** A number means one of Sofia Santos's exercises, an address is a page, anything else is a title. */
export function newExercise(text: string): { title: string; url: string } | null {
  const t = text.trim();
  if (!t) return null;
  if (/^#?\d{1,3}$/.test(t) && Number(t.replace("#", "")) > 0) return { title: "", url: `https://gralhix.com/list-of-osint-exercises/osint-exercise-${t.replace("#", "").padStart(3, "0")}/` };
  if (/^https?:\/\/\S+$/i.test(t) || /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\/\S*$/i.test(t)) return { title: "", url: t };
  return { title: t, url: "" };
}

export function median(list: number[]): number {
  const s = [...list].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function missText(unit: Checked["unit"], error: number): string {
  if (unit === "m") return formatDistance(error);
  if (unit === "%") return isolate(`${error.toFixed(1)} %`);
  if (unit === "verdict") return error === 0 ? tr("Right") : error === 100 ? tr("Wrong") : tr("Partly right");
  if (error < 1) return tr("Exact");
  if (error < 90) return tr("{0} min", Math.round(error));
  if (error < 2 * 1440) return tr("{0} h", (error / 60).toFixed(1));
  return plural(Math.round(error / 1440), "day");
}

export interface Skill {
  kind: Kind;
  all: Checked[];
  typical: string;
  last: string;
}

/** One line per kind of question, only from what was really checked. */
export function skills(checked: Checked[]): Skill[] {
  const by = new Map<Kind, Checked[]>();
  for (const c of checked) by.set(c.kind, [...(by.get(c.kind) ?? []), c]);
  return [...by].map(([kind, all]) => ({
    kind,
    all,
    typical: kind === "name" ? tr("{0} of {1} right", all.filter((c) => c.error === 0).length, all.length) : missText(all[0].unit, median(all.map((c) => c.error))),
    last: all[all.length - 1].unit === "verdict" ? missText("verdict", all[all.length - 1].error) : all[all.length - 1].text,
  }));
}

/** 0 = exact, 1 = far off. Misses reach from metres to continents, so the steps are factors of ten. */
export function howFar(c: Pick<Checked, "unit" | "error">): number {
  const [from, to] = { m: [10, 1e7], min: [1, 525_600], "%": [0.5, 100], verdict: [1, 100] }[c.unit];
  return c.error <= from ? 0 : Math.min(1, Math.log(c.error / from) / Math.log(to / from));
}

export function spentText(s: number): string {
  if (s < 60) return tr("{0} s", Math.floor(s));
  const m = Math.floor(s / 60);
  return m < 60 ? tr("{0} min", m) : tr("{0} h {1} min", Math.floor(m / 60), m % 60);
}
