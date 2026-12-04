export type Lane = "capture" | "post" | "external";
export type Mode = "capture" | "post";

export interface TimelineItem {
  key: string;
  lane: Lane;
  kind: string;
  title: string;
  text: string;
  time_utc: string | null;
  time_end_utc: string | null;
  time_source: string;
  weak: boolean;
  hidden: boolean;
  // media
  evidence_id?: number | null;
  sha256?: string;
  post_time_utc?: string | null;
  post_key?: string | null;
  post_ids?: number[];
  gap_seconds?: number | null;
  flag?: string | null;
  flag_note?: string;
  has_thumb?: boolean;
  duration?: number | null;
  // posts
  post_id?: number | null;
  platform?: string;
  hashtags?: string[];
  has_text?: boolean;
  post_url?: string;
  account?: { id: number; handle: string; platform: string } | null;
  // events
  event_id?: number;
  color?: string;
  source?: string;
}

export interface TimelineData {
  items: TimelineItem[];
  range: { start: string; end: string } | null;
  counts: { capture: number; post: number; external: number; flagged: number; weak: number; no_time: number; hidden: number };
}

/** An item prepared for drawing: times in ms, where it is placed in the current mode. */
export interface Prepared {
  item: TimelineItem;
  t: number;
  tEnd: number | null;
  /** the item has no time for the current mode and fell back to the other one */
  fallback: boolean;
  capture: number | null;
  post: number | null;
}

export function prepare(items: TimelineItem[], mode: Mode): Prepared[] {
  const out: Prepared[] = [];
  for (const item of items) {
    const capture = item.time_utc && item.lane === "capture" ? Date.parse(item.time_utc) : null;
    const post = item.post_time_utc ? Date.parse(item.post_time_utc) : null;
    let t: number | null;
    let fallback = false;
    if (item.lane === "capture") {
      t = mode === "post" ? post ?? capture : capture ?? post;
      fallback = mode === "post" ? post === null : capture === null;
    } else t = item.time_utc ? Date.parse(item.time_utc) : null;
    if (t === null || Number.isNaN(t)) continue;
    out.push({ item, t, tEnd: item.time_end_utc ? Date.parse(item.time_end_utc) : null, fallback, capture, post });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}
