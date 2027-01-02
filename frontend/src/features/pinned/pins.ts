import { useQuery, type QueryClient } from "@tanstack/react-query";
import { get, post } from "@/lib/api";
import { useCurrentCase } from "@/lib/queries";
import { useUi } from "@/lib/stores";
import { tr } from "@/lib/i18n";
import { serverText } from "@/lib/serverText";

export type PinKind = "evidence" | "post" | "place" | "audio" | "horizon" | "sun" | "lookup";

export interface PinnedItem {
  id: number;
  kind: PinKind;
  ref_id: number;
  /** frame of a video, counted from 0 */
  frame: number | null;
  note: string;
  section_id: number | null;
  title: string;
  /** what a filter matches: image, video, post, place… */
  type: string;
  detail: string;
  thumb: string | null;
  time_utc: string | null;
  lat: number | null;
  lon: number | null;
  /** the item was deleted; only its old name is left */
  gone: boolean;
  evidence_id?: number;
  map_id?: number;
}

export interface PinSection {
  id: number;
  name: string;
  text: string;
}

export interface Pinned {
  sections: PinSection[];
  pins: PinnedItem[];
}

export const TYPE_NAME: Record<string, string> = {
  image: tr("Pictures"),
  video: tr("Videos"),
  audio: tr("Sound results"),
  sound: tr("Sound files"),
  document: tr("Documents"),
  webcapture: tr("Web pages"),
  model3d: tr("3D models"),
  other: tr("Other files"),
  post: tr("Posts"),
  place: tr("Places"),
  horizon: tr("Horizons"),
  sun: tr("Sun checks"),
  lookup: tr("Look-ups"),
};

/** A sound file and a result measured on it are both "audio" to the server. */
export const typeOf = (p: PinnedItem) => (p.kind === "evidence" && p.type === "audio" ? "sound" : p.type);

export function usePins() {
  const { data: current } = useCurrentCase();
  return useQuery({ queryKey: ["pins"], queryFn: () => get<Pinned>("/api/pins"), enabled: !!current });
}

export const refreshPins = (qc: QueryClient) => qc.invalidateQueries({ queryKey: ["pins"] });

export type Layout = { section_id: number | null; pins: number[] }[];

/** The list as it is on screen: pins without a section first, then the sections in their order. */
export function layoutOf(d: Pinned): Layout {
  return [null, ...d.sections.map((s) => s.id)].map((section_id) => ({ section_id, pins: d.pins.filter((p) => p.section_id === section_id).map((p) => p.id) }));
}

/** Takes a pin out of its place and puts it before `before`, or at the end of the section. */
export function movePin(layout: Layout, pin: number, section: number | null, before: number | null): Layout {
  if (before === pin) return layout;
  return layout.map((part) => {
    const pins = part.pins.filter((p) => p !== pin);
    if (part.section_id === section) {
      const at = before === null ? -1 : pins.indexOf(before);
      pins.splice(at < 0 ? pins.length : at, 0, pin);
    }
    return { ...part, pins };
  });
}

/** One place up or down. At the edge of a section the pin goes on into the next one. */
export function stepPin(layout: Layout, pin: number, by: -1 | 1): Layout {
  const s = layout.findIndex((part) => part.pins.includes(pin));
  if (s < 0) return layout;
  const { pins, section_id } = layout[s];
  const i = pins.indexOf(pin);
  if (by === -1) {
    if (i > 0) return movePin(layout, pin, section_id, pins[i - 1]);
    return s > 0 ? movePin(layout, pin, layout[s - 1].section_id, null) : layout;
  }
  if (i < pins.length - 1) return movePin(layout, pin, section_id, pins[i + 2] ?? null);
  return s < layout.length - 1 ? movePin(layout, pin, layout[s + 1].section_id, layout[s + 1].pins[0] ?? null) : layout;
}

export function moveSection(layout: Layout, section: number, by: -1 | 1): Layout {
  const next = [...layout];
  const i = next.findIndex((p) => p.section_id === section);
  const j = i + by;
  if (i < 0 || j < 1 || j >= next.length) return layout; // the first part is the pins without a section
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** What a filter and a search leave. */
export function matching(pins: PinnedItem[], q: string, type: string): PinnedItem[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return pins.filter((p) => (!type || typeOf(p) === type) && words.every((w) => `${pinTitle(p)} ${p.detail} ${p.note}`.toLowerCase().includes(w)));
}

/** Opens the thing itself, on the screen where it lives. */
export function openPin(p: PinnedItem, navigate: (to: string) => void): void {
  const ui = useUi.getState();
  if (p.kind === "post") return ui.setOpenPost(p.ref_id);
  if (p.kind === "evidence") {
    if (p.type === "image" || p.type === "video") return ui.openViewer({ id: p.ref_id, frame: p.frame });
    if (p.type === "model3d") return ui.openModel(p.ref_id);
    if (p.type !== "audio") return ui.setOpenEvidence(p.ref_id);
  }
  navigate({
    evidence: `/audio?id=${p.ref_id}`,
    audio: `/audio?id=${p.evidence_id}`,
    place: `/landmark?map=${p.map_id}&pin=${p.ref_id}`,
    horizon: `/terrain?viewpoint=${p.ref_id}`,
    sun: `/sun?check=${p.ref_id}`,
    lookup: `/lookup?id=${p.ref_id}`,
  }[p.kind]);
}

/** Address of the item on the map, or null when there is nothing to show there. */
export function mapAddress(p: PinnedItem): string | null {
  if (p.gone) return null;
  if (p.kind === "place") return `/landmark?map=${p.map_id}&pin=${p.ref_id}`;
  const q = new URLSearchParams({ label: p.title });
  const visual = p.kind === "evidence" && (p.type === "image" || p.type === "video");
  if (visual) q.set("evidence", String(p.ref_id));
  if (visual && p.frame !== null) q.set("frame", String(p.frame));
  if (p.lat !== null && p.lon !== null) {
    q.set("lat", String(p.lat));
    q.set("lon", String(p.lon));
    q.set("how", { evidence: `Location stored in ${p.title}`, horizon: `${p.title} from Terrain`, sun: `Place of the sun check ${p.title}` }[p.kind as string] ?? "");
  } else if (!visual) return null;
  return `/landmark?${q}`;
}

/** Puts the item on the investigation board, as the card that fits it. */
export async function boardPin(p: PinnedItem, casePath: string): Promise<void> {
  const { useBoard } = await import("@/features/board/store");
  if (p.kind === "place") {
    const [{ sendPins }, map] = await Promise.all([import("@/features/landmark/board"), get<{ pins: import("@/features/landmark/types").Pin[] }>(`/api/landmark/maps/${p.map_id}`)]);
    const pin = map.pins.find((x) => x.id === p.ref_id);
    if (!pin) throw new Error(tr("This place was deleted"));
    await sendPins({ pins: [pin], mapId: p.map_id!, base: "satellite", places: true, zoom: 16, casePath });
    return;
  }
  const send = useBoard.getState().send;
  if (p.kind === "evidence") await send(casePath, p.type === "model3d" ? "model" : "media", p.ref_id, p.frame === null ? {} : { frame: p.frame });
  else if (p.kind === "post") await send(casePath, "post", p.ref_id, {});
  else await send(casePath, "note", null, { text: [`**${pinTitle(p)}**`, p.detail, p.note].filter(Boolean).join("\n\n") });
}

export const addPin = (kind: PinKind, ref_id: number, frame: number | null = null) => post<PinnedItem>("/api/pins", { kind, ref_id, frame });

/** Names made by Trace ("Horizon A", "photo.jpg, frame 3") are in the interface language; the user's own stay as they are. */
export const pinTitle = (p: PinnedItem) => (p.kind === "audio" || p.kind === "horizon" || p.frame != null ? serverText(p.title) : p.title);
