/** The board as plain data, and pure functions on it. No React and no network here, so all of it is unit-tested. */

export type CardType = "media" | "person" | "post" | "link" | "note" | "text" | "map" | "model";
import { plural } from "@/lib/format";
import { tr } from "@/lib/i18n";

export interface Card {
  id: string;
  type: CardType;
  ref_id: number | null;
  x: number;
  y: number;
  w: number;
  h: number;
  data: Record<string, unknown>;
}

export interface Group {
  id: string;
  name: string;
  color: string;
  card_ids: string[];
}

export interface Thread {
  id: string;
  source_card: string;
  target_card: string;
  label: string;
  relation: string;
  color: string;
  style: "solid" | "dashed";
}

/** Live facts about the item a card points at; sent by the server, never saved on the board. */
export interface CardInfo {
  name?: string;
  kind?: string;
  source?: string;
  sha256?: string;
  size?: number;
  image?: string | null;
  capture_time_utc?: string | null;
  platform?: string;
  author?: string;
  handle?: string;
  posted_at_utc?: string | null;
  text?: string;
  url?: string;
  title?: string;
  captured_at?: string;
  screenshot_id?: number;
  favicon?: string | null;
}

export interface Snap {
  cards: Record<string, Card>;
  groups: Record<string, Group>;
  edges: Record<string, Thread>;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Relation {
  id: string;
  label: string;
  /** the name a thread got while Trace was in English */
  english: string;
  color: string;
  style: "solid" | "dashed";
}

export const RELATIONS: Relation[] = [
  { id: "related", label: tr("Related"), english: "Related", color: "#94a3b8", style: "solid" },
  { id: "place", label: tr("Same place"), english: "Same place", color: "#f59e0b", style: "solid" },
  { id: "time", label: tr("Same time"), english: "Same time", color: "#3b82f6", style: "solid" },
  { id: "person", label: tr("Same person"), english: "Same person", color: "#a855f7", style: "solid" },
  { id: "source", label: tr("Same source"), english: "Same source", color: "#2dd4bf", style: "solid" },
  { id: "supports", label: tr("Supports"), english: "Supports", color: "#22c55e", style: "solid" },
  { id: "contradicts", label: tr("Contradicts"), english: "Contradicts", color: "#f43f5e", style: "dashed" },
];

export const COLORS = ["#2dd4bf", "#3b82f6", "#a855f7", "#f43f5e", "#f59e0b", "#22c55e", "#94a3b8"];

export const DEFAULT_SIZE: Record<CardType, { w: number; h: number }> = {
  media: { w: 240, h: 210 },
  person: { w: 220, h: 96 },
  post: { w: 260, h: 230 },
  link: { w: 260, h: 200 },
  note: { w: 220, h: 180 },
  text: { w: 260, h: 48 },
  map: { w: 260, h: 220 },
  model: { w: 300, h: 280 },
};

export const GRID = 20;
export const GROUP_PAD = 20;
export const GROUP_HEAD = 40;

export const emptySnap = (): Snap => ({ cards: {}, groups: {}, edges: {} });
export const newId = () => crypto.randomUUID().replace(/-/g, "");
export const str = (v: unknown): string => (typeof v === "string" ? v : "");
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

// ---------------------------------------------------------------- saving: what changed between two states

export interface Changes {
  upsert: { cards: Card[]; groups: Group[]; edges: Thread[] };
  remove: { cards: string[]; groups: string[]; edges: string[] };
}

function diffKind<T>(from: Record<string, T>, to: Record<string, T>): { up: T[]; gone: string[] } {
  // objects are never mutated, so an identical reference means "unchanged"
  const up = Object.keys(to).filter((k) => from[k] !== to[k] && JSON.stringify(from[k]) !== JSON.stringify(to[k]));
  return { up: up.map((k) => to[k]), gone: Object.keys(from).filter((k) => !(k in to)) };
}

export function diff(from: Snap, to: Snap): Changes | null {
  const c = diffKind(from.cards, to.cards);
  const g = diffKind(from.groups, to.groups);
  const e = diffKind(from.edges, to.edges);
  if (![c, g, e].some((d) => d.up.length || d.gone.length)) return null;
  return { upsert: { cards: c.up, groups: g.up, edges: e.up }, remove: { cards: c.gone, groups: g.gone, edges: e.gone } };
}

// ---------------------------------------------------------------- edits

export function removeItems(s: Snap, ids: { cards?: string[]; groups?: string[]; edges?: string[] }): Snap {
  const cards = { ...s.cards };
  const groups = { ...s.groups };
  const edges = { ...s.edges };
  const gone = new Set(ids.cards ?? []);
  gone.forEach((id) => delete cards[id]);
  (ids.groups ?? []).forEach((id) => delete groups[id]);
  (ids.edges ?? []).forEach((id) => delete edges[id]);
  if (gone.size) {
    for (const e of Object.values(edges)) if (gone.has(e.source_card) || gone.has(e.target_card)) delete edges[e.id];
    for (const g of Object.values(groups)) {
      const left = g.card_ids.filter((c) => !gone.has(c));
      if (!left.length) delete groups[g.id];
      else if (left.length !== g.card_ids.length) groups[g.id] = { ...g, card_ids: left };
    }
  }
  return { cards, groups, edges };
}

/** Take cards out of whatever group they are in (groups left empty disappear). */
export function ungroupCards(s: Snap, ids: string[], keep?: string): Snap {
  const set = new Set(ids);
  const groups: Record<string, Group> = {};
  for (const g of Object.values(s.groups)) {
    const left = g.id === keep ? g.card_ids : g.card_ids.filter((c) => !set.has(c));
    if (left.length) groups[g.id] = left.length === g.card_ids.length ? g : { ...g, card_ids: left };
  }
  return { ...s, groups };
}

export function groupCards(s: Snap, ids: string[], name: string, color: string): { snap: Snap; id: string } {
  const id = newId();
  const base = ungroupCards(s, ids);
  return { snap: { ...base, groups: { ...base.groups, [id]: { id, name, color, card_ids: ids } } }, id };
}

export function addToGroup(s: Snap, ids: string[], groupId: string): Snap {
  const base = ungroupCards(s, ids, groupId);
  const g = base.groups[groupId];
  if (!g) return s;
  return { ...base, groups: { ...base.groups, [groupId]: { ...g, card_ids: [...new Set([...g.card_ids, ...ids])] } } };
}

export function moveCards(s: Snap, pos: Record<string, { x: number; y: number }>): Snap {
  let cards = s.cards;
  for (const [id, p] of Object.entries(pos)) {
    const c = s.cards[id];
    if (!c || (c.x === p.x && c.y === p.y)) continue;
    if (cards === s.cards) cards = { ...s.cards };
    cards[id] = { ...c, x: p.x, y: p.y };
  }
  return cards === s.cards ? s : { ...s, cards };
}

export type Align = "left" | "centre" | "right" | "top" | "middle" | "bottom";

export function align(s: Snap, ids: string[], how: Align): Snap {
  const cs = ids.map((i) => s.cards[i]).filter(Boolean);
  if (cs.length < 2) return s;
  const b = bounds(cs)!;
  const at = (c: Card) => {
    switch (how) {
      case "left": return { x: b.x, y: c.y };
      case "right": return { x: b.x + b.w - c.w, y: c.y };
      case "centre": return { x: b.x + (b.w - c.w) / 2, y: c.y };
      case "top": return { x: c.x, y: b.y };
      case "bottom": return { x: c.x, y: b.y + b.h - c.h };
      case "middle": return { x: c.x, y: b.y + (b.h - c.h) / 2 };
    }
  };
  return moveCards(s, Object.fromEntries(cs.map((c) => [c.id, at(c)])));
}

/** Equal gaps between neighbours; the outer two cards stay where they are. */
export function distribute(s: Snap, ids: string[], axis: "x" | "y"): Snap {
  const size = axis === "x" ? "w" : "h";
  const cs = ids.map((i) => s.cards[i]).filter(Boolean).sort((a, b) => a[axis] - b[axis]);
  if (cs.length < 3) return s;
  const last = cs[cs.length - 1];
  const free = last[axis] - (cs[0][axis] + cs[0][size]) - cs.slice(1, -1).reduce((a, c) => a + c[size], 0);
  const gap = free / (cs.length - 1);
  let at = cs[0][axis] + cs[0][size] + gap;
  const pos: Record<string, { x: number; y: number }> = {};
  for (const c of cs.slice(1, -1)) {
    pos[c.id] = { x: c.x, y: c.y, [axis]: Math.round(at * 100) / 100 };
    at += c[size] + gap;
  }
  return moveCards(s, pos);
}

/** The picked cards with the threads between them, ready to paste (also used by Duplicate). */
export function copyPart(s: Snap, ids: string[]): Snap {
  const set = new Set(ids);
  const pick = <T,>(r: Record<string, T>, ok: (v: T) => boolean) => Object.fromEntries(Object.entries(r).filter(([, v]) => ok(v)));
  return {
    cards: pick(s.cards, (c) => set.has(c.id)),
    groups: pick(s.groups, (g) => g.card_ids.every((c) => set.has(c))),
    edges: pick(s.edges, (e) => set.has(e.source_card) && set.has(e.target_card)),
  };
}

export function pastePart(s: Snap, part: Snap, dx: number, dy: number): { snap: Snap; ids: string[] } {
  const ids = Object.fromEntries(Object.keys(part.cards).map((k) => [k, newId()]));
  const out: Snap = { cards: { ...s.cards }, groups: { ...s.groups }, edges: { ...s.edges } };
  for (const c of Object.values(part.cards)) out.cards[ids[c.id]] = { ...c, id: ids[c.id], x: c.x + dx, y: c.y + dy };
  for (const g of Object.values(part.groups)) {
    const id = newId();
    out.groups[id] = { ...g, id, card_ids: g.card_ids.map((c) => ids[c]) };
  }
  for (const e of Object.values(part.edges)) {
    const id = newId();
    out.edges[id] = { ...e, id, source_card: ids[e.source_card], target_card: ids[e.target_card] };
  }
  return { snap: out, ids: Object.values(ids) };
}

// ---------------------------------------------------------------- geometry (shared by the screen and the export)

export function bounds(rs: Rect[]): Rect | null {
  if (!rs.length) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rs) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function groupRect(g: Group, rectOf: (id: string) => Rect | undefined): Rect | null {
  const b = bounds(g.card_ids.map(rectOf).filter((r): r is Rect => !!r));
  return b && { x: b.x - GROUP_PAD, y: b.y - GROUP_HEAD, w: b.w + 2 * GROUP_PAD, h: b.h + GROUP_HEAD + GROUP_PAD };
}

/** What a 3D file may load: only data inside the file itself. Outside addresses would tell others it was opened. */
export const insideFile = (url: string) => (/^(blob|data):/i.test(url) ? url : "data:,");

/** Places for many new cards: one tidy block, itself put on free ground (cells as large as the largest card). */
export function placeBlock(s: Snap, x: number, y: number, sizes: { w: number; h: number }[]): { x: number; y: number }[] {
  const w = Math.max(...sizes.map((z) => z.w)) + 2 * GRID;
  const h = Math.max(...sizes.map((z) => z.h)) + 2 * GRID;
  const cols = Math.ceil(Math.sqrt(sizes.length));
  const [bw, bh] = [cols * w - 2 * GRID, Math.ceil(sizes.length / cols) * h - 2 * GRID];
  const at = freeNear(s, x - bw / 2, y - bh / 2, bw, bh);
  return sizes.map((_, i) => ({ x: at.x + (i % cols) * w, y: at.y + Math.floor(i / cols) * h }));
}

/** First free place at or near (x, y), so new cards do not land on top of others. */
export function freeNear(s: Snap, x: number, y: number, w: number, h: number): { x: number; y: number } {
  const cs = Object.values(s.cards);
  const hit = (px: number, py: number) => cs.some((c) => px < c.x + c.w + GRID && c.x < px + w + GRID && py < c.y + c.h + GRID && c.y < py + h + GRID);
  for (let ring = 0; ring < 40; ring++) {
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const px = Math.round((x + i * (w + 2 * GRID)) / GRID) * GRID;
        const py = Math.round((y + j * (h + 2 * GRID)) / GRID) * GRID;
        if (!hit(px, py)) return { x: px, y: py };
      }
    }
  }
  return { x, y };
}

interface Side { x: number; y: number; nx: number; ny: number }

function side(from: Rect, to: Rect): Side {
  const cx = from.x + from.w / 2;
  const cy = from.y + from.h / 2;
  const dx = to.x + to.w / 2 - cx;
  const dy = to.y + to.h / 2 - cy;
  // leave through the side that faces the other card (scaled by the card's shape)
  if (Math.abs(dx) * from.h >= Math.abs(dy) * from.w) return dx >= 0 ? { x: from.x + from.w, y: cy, nx: 1, ny: 0 } : { x: from.x, y: cy, nx: -1, ny: 0 };
  return dy >= 0 ? { x: cx, y: from.y + from.h, nx: 0, ny: 1 } : { x: cx, y: from.y, nx: 0, ny: -1 };
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Curved thread between two cards; `mid` is where the label sits. */
export function threadPath(a: Rect, b: Rect): { d: string; mid: { x: number; y: number } } {
  const p = side(a, b);
  const q = side(b, a);
  const reach = Math.max(30, Math.hypot(q.x - p.x, q.y - p.y) * 0.4);
  const c1 = { x: p.x + p.nx * reach, y: p.y + p.ny * reach };
  const c2 = { x: q.x + q.nx * reach, y: q.y + q.ny * reach };
  return {
    d: `M${r1(p.x)},${r1(p.y)} C${r1(c1.x)},${r1(c1.y)} ${r1(c2.x)},${r1(c2.y)} ${r1(q.x)},${r1(q.y)}`,
    mid: { x: r1((p.x + 3 * c1.x + 3 * c2.x + q.x) / 8), y: r1((p.y + 3 * c1.y + 3 * c2.y + q.y) / 8) },
  };
}

// ---------------------------------------------------------------- text

/** 1.01 s → "0:01.010" (frame badge). */
export function frameTime(ms: number): string {
  const t = Math.round(ms);
  const m = Math.floor(t / 60000);
  return `${m}:${String(Math.floor(t / 1000) % 60).padStart(2, "0")}.${String(t % 1000).padStart(3, "0")}`;
}

export function sourceBadge(c: Card, info?: CardInfo): string {
  const frame = num(c.data.frame);
  if (frame !== null && info?.kind !== "image") {
    const ms = num(c.data.frame_ms);
    return tr("frame from video – {0}", ms === null ? `#${frame + 1}` : frameTime(ms));
  }
  if (c.data.derived_id) return tr("saved version");
  return ({ file: tr("from device"), fb_export: tr("Facebook export"), ig_export: tr("Instagram export"), tiktok_export: tr("TikTok export"), url_capture: tr("from web capture"), ytdlp: tr("downloaded media"), made_3d: tr("3D model from a picture") } as Record<string, string>)[info?.source ?? "file"] ?? (info?.source ?? "").replace(/_/g, " ");
}

export function cardTitle(c: Card, info?: CardInfo): string {
  switch (c.type) {
    case "person": return str(c.data.name) || info?.name || info?.handle || str(c.data.handle) || tr("Person");
    case "post": return info?.author || info?.platform || tr("Post");
    case "link": return str(c.data.title) || info?.title || str(c.data.url) || info?.url || tr("Link");
    case "note": case "text": return str(c.data.text) || (c.type === "note" ? tr("Empty note") : tr("Text"));
    case "map": return str(c.data.label) || tr("Map point");
    default: return str(c.data.title) || info?.name || tr("Item");
  }
}

export function matches(c: Card, info: CardInfo | undefined, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return false;
  const hay = [cardTitle(c, info), info?.name, info?.text, info?.url, info?.handle, info?.author, ...["role", "handle", "url", "text", "label", "notes"].map((k) => str(c.data[k]))];
  return hay.some((h) => h?.toLowerCase().includes(needle));
}

export const counts = (s: Snap): string => {
  return [plural(Object.keys(s.cards).length, "card"), plural(Object.keys(s.groups).length, "group"), plural(Object.keys(s.edges).length, "thread")].join(", ");
};

/** Only web addresses become links: never javascript: or file:. */
export function safeUrl(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}
