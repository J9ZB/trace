/** Puts pins on the investigation board, each with its own small map picture so the card works offline later. */
import { Map as MlMap } from "maplibre-gl";
import { MAP_WORDS, baseStyle, showBase, showPlaces, type Base } from "@/components/baseMap";
import { useBoard } from "@/features/board/store";
import { get, post } from "@/lib/api";
import { unitMetres } from "@/lib/geo";
import { creditOf, drawPin, footer, iconImage, settled } from "./paint";
import { pinTitle, type Pin } from "./types";
import { tr } from "@/lib/i18n";

const [W, H] = [720, 540];

export async function pinsOnBoard(): Promise<Set<number>> {
  const b = await get<{ cards: { type: string; data: { pin_id?: number } }[] }>("/api/board");
  return new Set(b.cards.filter((c) => c.type === "map" && c.data.pin_id).map((c) => c.data.pin_id!));
}

interface Job {
  pins: Pin[];
  mapId: number;
  base: Base;
  places: boolean;
  zoom: number;
  casePath: string;
  onStep?: (done: number) => void;
  signal?: AbortSignal;
}

/** Returns how many pins were added and how many got a card without a complete map picture. */
export async function sendPins({ pins, mapId, base, places, zoom, casePath, onStep, signal }: Job): Promise<{ added: number; poor: number }> {
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;left:-10000px;top:0;width:${W}px;height:${H}px`;
  document.body.append(box);
  const m = new MlMap({ locale: MAP_WORDS, container: box, style: baseStyle(), center: [pins[0].lon, pins[0].lat], zoom, pixelRatio: 1, interactive: false, attributionControl: false, canvasContextAttributes: { preserveDrawingBuffer: true }, fadeDuration: 0 });
  let bad = false;
  m.on("error", () => (bad = true));
  let [added, poor] = [0, 0];
  try {
    await new Promise<void>((ok, no) => {
      const t = setTimeout(() => no(new Error(tr("The map could not be started"))), 20_000);
      m.once("load", () => (clearTimeout(t), ok()));
    });
    showBase(m, base);
    showPlaces(m, places);
    for (const p of pins) {
      if (signal?.aborted) break;
      bad = false;
      m.jumpTo({ center: [p.lon, p.lat], zoom });
      const complete = (await settled(m)) && !bad;
      if (signal?.aborted) break;
      const c = document.createElement("canvas");
      [c.width, c.height] = [W, H];
      const g = c.getContext("2d")!;
      g.drawImage(m.getCanvas(), 0, 0, W, H);
      drawPin(g, W / 2, H / 2, p.colour, await iconImage(p.icon), 1.5);
      footer(g, W, H, creditOf(base, { places, roads: false }), unitMetres(p.lat) / (512 * 2 ** zoom), 0, "");
      const { name } = await post<{ name: string }>("/api/board/assets", { png_base64: c.toDataURL("image/png") });
      await useBoard.getState().send(casePath, "map", p.evidence_id, { lat: p.lat, lon: p.lon, zoom: Math.round(zoom * 100) / 100, label: pinTitle(p), snapshot: name, tiles: complete, pin_id: p.id, map_id: mapId });
      added++;
      if (!complete) poor++;
      onStep?.(added);
    }
  } finally {
    m.remove();
    box.remove();
  }
  return { added, poor };
}
