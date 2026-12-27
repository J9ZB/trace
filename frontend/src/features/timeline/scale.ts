import { tr } from "@/lib/i18n";

/** Pure timeline maths: timezone-aware axis ticks, span labels and lane stacking. No DOM. */

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

// ---------------------------------------------------------------- timezone offsets

const offsetCache = new Map<string, number>();
const fmtCache = new Map<string, Intl.DateTimeFormat>();

function fmt(zone: string): Intl.DateTimeFormat {
  let f = fmtCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" });
    fmtCache.set(zone, f);
  }
  return f;
}

/** Offset of ``zone`` from UTC at instant ``t`` in milliseconds (e.g. +3 h for Asia/Qatar). */
export function zoneOffsetMs(t: number, zone: string): number {
  if (zone === "UTC") return 0;
  // offsets only change on whole quarter hours: cache per 15-minute bucket
  const key = `${zone}|${Math.floor(t / (15 * MIN))}`;
  const hit = offsetCache.get(key);
  if (hit !== undefined) return hit;
  const name = fmt(zone).formatToParts(new Date(t)).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = name.match(/GMT([+-])(\d{2}):(\d{2})/);
  const v = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * HOUR + Number(m[3]) * MIN) : 0;
  if (offsetCache.size > 50_000) offsetCache.clear();
  offsetCache.set(key, v);
  return v;
}

/** Wall-clock fields of instant ``t`` in ``zone`` (computed from the offset, so it is fast). */
export function wall(t: number, zone: string) {
  const d = new Date(t + zoneOffsetMs(t, zone));
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), dow: d.getUTCDay() };
}

/** Instant of a wall-clock time in ``zone`` (handles DST by re-checking the offset once). */
export function fromWall(y: number, mo: number, d: number, h: number, mi: number, zone: string): number {
  const guess = Date.UTC(y, mo, d, h, mi);
  const first = guess - zoneOffsetMs(guess, zone);
  return guess - zoneOffsetMs(first, zone);
}

// ---------------------------------------------------------------- ticks

const MONTHS = [tr("Jan"), tr("Feb"), tr("Mar"), tr("Apr"), tr("May"), tr("Jun"), tr("Jul"), tr("Aug"), tr("Sep"), tr("Oct"), tr("Nov"), tr("Dec")];
const pad = (n: number) => String(n).padStart(2, "0");

const STEPS = [MIN, 5 * MIN, 15 * MIN, 30 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 30 * DAY, 91 * DAY, 365 * DAY];

export interface Tick {
  t: number;
  label: string;
  /** a day (or month / year) boundary: drawn stronger, with the date */
  major: boolean;
}

/** Pick the smallest step whose ticks are at least ``minPx`` apart. */
export function tickStep(msPerPx: number, minPx = 90): number {
  return STEPS.find((s) => s / msPerPx >= minPx) ?? STEPS[STEPS.length - 1];
}

/**
 * Axis ticks between ``start`` and ``end`` aligned to wall-clock boundaries *in the display zone*:
 * with Asia/Qatar a 6-hour step gives 00:00, 06:00, 12:00 … Qatar time, which are 21:00, 03:00 … UTC.
 */
export function ticks(start: number, end: number, msPerPx: number, zone: string, minPx = 90): Tick[] {
  const step = tickStep(msPerPx, minPx);
  const out: Tick[] = [];
  const w0 = wall(start, zone);
  if (step >= 30 * DAY) {
    const months = step >= 365 * DAY ? 12 : step >= 91 * DAY ? 3 : 1;
    let y = w0.y;
    let mo = Math.floor(w0.mo / months) * months;
    for (let i = 0; i < 500; i++) {
      const t = fromWall(y, mo, 1, 0, 0, zone);
      if (t > end) break;
      if (t >= start) out.push({ t, label: months === 12 ? String(y) : mo === 0 ? `${MONTHS[mo]} ${y}` : MONTHS[mo], major: mo === 0 });
      mo += months;
      if (mo >= 12) {
        mo -= 12;
        y += 1;
      }
    }
    return out;
  }
  if (step >= DAY) {
    const days = Math.round(step / DAY);
    let t = fromWall(w0.y, w0.mo, w0.d, 0, 0, zone);
    for (let i = 0; i < 2000 && t <= end; i++) {
      const w = wall(t, zone);
      const keep = days === 7 ? w.dow === 1 : days === 2 ? w.d % 2 === 1 : true;
      if (t >= start && keep) out.push({ t, label: `${MONTHS[w.mo]} ${w.d}`, major: w.d === 1 });
      t = fromWall(w.y, w.mo, w.d + 1, 0, 0, zone);
    }
    return out;
  }
  // sub-day: align on the wall clock (so a +5:30 zone still gets :00 / :30 labels)
  const startWall = start + zoneOffsetMs(start, zone);
  let tw = Math.floor(startWall / step) * step;
  for (let i = 0; i < 5000; i++) {
    const t = tw - zoneOffsetMs(tw - zoneOffsetMs(tw, zone), zone);
    if (t > end) break;
    if (t >= start) {
      const w = wall(t, zone);
      const midnight = w.h === 0 && w.mi === 0;
      out.push({ t, label: midnight ? `${MONTHS[w.mo]} ${w.d}` : `${pad(w.h)}:${pad(w.mi)}`, major: midnight });
    }
    tw += step;
  }
  return out;
}

/** "16 d 22 h", "3 h 5 min", "45 s" */
export function spanLabel(ms: number): string {
  const a = Math.abs(ms);
  if (a < MIN) return tr("{0} s", Math.round(a / 1000));
  const d = Math.floor(a / DAY);
  const h = Math.floor((a % DAY) / HOUR);
  const m = Math.floor((a % HOUR) / MIN);
  if (d) return h ? tr("{0} d {1} h", d, h) : tr("{0} d", d);
  if (h) return m ? tr("{0} h {1} min", h, m) : tr("{0} h", h);
  return tr("{0} min", m);
}

// ---------------------------------------------------------------- stacking

export interface Box {
  /** left edge in px (scale applied, pan not applied) */
  x: number;
  w: number;
}

export interface Placement {
  row: number;
  /** 1-based row inside a stack of overlapping items; 0 when the item overlaps nothing */
  stack: number;
  /** true when the lane is full and the item is folded into a "+N" badge */
  folded: boolean;
}

/**
 * Greedy row assignment for boxes sorted by ``x``. Items that do not fit in ``maxRows`` rows are folded into
 * the badge of the row-0 item they overlap. Translation-invariant, so it only needs recomputing on zoom.
 */
export function stack(boxes: Box[], maxRows: number, gap = 4): { placements: Placement[]; folds: Map<number, number> } {
  const rowEnd: number[] = [];
  const rowLast: number[] = []; // index of the last item placed in each row
  const placements: Placement[] = new Array(boxes.length);
  const folds = new Map<number, number>(); // index of the item that carries the badge → folded count
  let groupStart = 0;
  let groupEnd = -Infinity;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.x > groupEnd + gap) {
      // close the previous overlap group: number its members only if it has more than one
      numberGroup(placements, groupStart, i);
      groupStart = i;
    }
    groupEnd = Math.max(groupEnd, b.x + b.w);
    let row = -1;
    for (let r = 0; r < maxRows; r++) {
      if (rowEnd[r] === undefined || rowEnd[r] + gap <= b.x) {
        row = r;
        break;
      }
    }
    if (row === -1) {
      const carrier = rowLast[maxRows - 1];
      folds.set(carrier, (folds.get(carrier) ?? 0) + 1);
      placements[i] = { row: maxRows - 1, stack: 0, folded: true };
      continue;
    }
    rowEnd[row] = b.x + b.w;
    rowLast[row] = i;
    placements[i] = { row, stack: 0, folded: false };
  }
  numberGroup(placements, groupStart, boxes.length);
  return { placements, folds };
}

/** Items in an overlap group are numbered by their row (1 = top), so a stack reads 1, 2, 3, 4. */
function numberGroup(p: Placement[], from: number, to: number) {
  let rows = 0;
  for (let i = from; i < to; i++) if (p[i] && !p[i].folded) rows = Math.max(rows, p[i].row + 1);
  if (rows < 2) return;
  for (let i = from; i < to; i++) if (p[i] && !p[i].folded) p[i].stack = p[i].row + 1;
}

/** Index of the first element with ``key(el) >= v`` in an array sorted by key. */
export function lowerBound<T>(arr: T[], v: number, key: (el: T) => number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(arr[mid]) < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
