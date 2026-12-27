/** A satellite picture of the answered and the true place, for the write-up. */
import { LngLatBounds, Map as MlMap } from "maplibre-gl";
import { MAP_WORDS, baseStyle, showBase, showPlaces } from "@/components/baseMap";
import { creditOf, drawPin, footer, settled } from "@/features/landmark/paint";
import { unitMetres } from "@/lib/geo";
import type { Task } from "./types";
import { tr } from "@/lib/i18n";

const [W, H] = [960, 600];
export const MINE = "#f2d94e";
export const REAL = "#5fd68b";

/** task id → PNG, and how many came out without all map tiles */
export async function answerMaps(tasks: Task[]): Promise<{ maps: Record<number, string>; poor: number }> {
  const wanted = tasks.filter((t) => t.kind === "coordinates" && t.locked_at && t.answer);
  const maps: Record<number, string> = {};
  let poor = 0;
  if (!wanted.length) return { maps, poor };
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;left:-10000px;top:0;width:${W}px;height:${H}px`;
  document.body.append(box);
  const m = new MlMap({ locale: MAP_WORDS, container: box, style: baseStyle(), center: [0, 20], zoom: 2, maxZoom: 21, pixelRatio: 1, interactive: false, attributionControl: false, canvasContextAttributes: { preserveDrawingBuffer: true }, fadeDuration: 0 });
  let bad = false;
  m.on("error", () => (bad = true));
  try {
    await new Promise<void>((ok, no) => {
      const t = setTimeout(() => no(new Error(tr("The map could not be started"))), 20_000);
      m.once("load", () => (clearTimeout(t), ok()));
    });
    showBase(m, "satellite");
    showPlaces(m, true);
    for (const t of wanted) {
      const pts: [number, number, string][] = [[t.answer!.lon!, t.answer!.lat!, MINE]];
      if (t.solution?.lat !== undefined) {
        // the short way over the date line
        let lon = t.solution.lon!;
        if (lon - pts[0][0] > 180) lon -= 360;
        else if (lon - pts[0][0] < -180) lon += 360;
        pts.push([lon, t.solution.lat, REAL]);
      }
      bad = false;
      const b = new LngLatBounds();
      for (const [lon, lat] of pts) b.extend([lon, lat]);
      m.fitBounds(b, { padding: { top: 90, bottom: 70, left: 80, right: 80 }, maxZoom: 16, duration: 0 });
      if (!(await settled(m)) || bad) poor++;
      const c = document.createElement("canvas");
      [c.width, c.height] = [W, H];
      const g = c.getContext("2d")!;
      g.drawImage(m.getCanvas(), 0, 0, W, H);
      const at = pts.map(([lon, lat]) => m.project([lon, lat]));
      if (at.length > 1) {
        for (const [colour, width] of [["#0b0909", 6], ["#f3ece4", 2.5]] as const) {
          g.beginPath();
          g.moveTo(at[0].x, at[0].y);
          g.lineTo(at[1].x, at[1].y);
          g.strokeStyle = colour;
          g.lineWidth = width;
          g.stroke();
        }
      }
      pts.forEach(([, , colour], i) => drawPin(g, at[i].x, at[i].y, colour, null, 1.5));
      footer(g, W, H, creditOf("satellite", { places: true, roads: false }), unitMetres(m.getCenter().lat) / (512 * 2 ** m.getZoom()), 0, at.length > 1 ? tr("Yellow: my answer. Green: the solution.") : tr("Yellow: my answer."));
      maps[t.id] = c.toDataURL("image/png");
    }
  } finally {
    m.remove();
    box.remove();
  }
  return { maps, poor };
}
