/** The board as one picture. Used by the export menu and by the report. */
import { caseUrl } from "@/lib/caseSwitch";
import { tr } from "@/lib/i18n";
import { formatTime } from "@/lib/time";
import { buildSvg, canvasMeasure, loadImages, rasterise } from "./exportSvg";
import { counts, str, type CardInfo, type Snap } from "./model";

export async function drawBoard(part: Snap, info: Record<string, CardInfo>, name: string, zone: string) {
  const urls: Record<string, string> = {};
  for (const c of Object.values(part.cards)) {
    const u = str(c.data.snapshot) ? `/api/board/assets/${str(c.data.snapshot)}` : info[c.id]?.image;
    if (u) urls[c.id] = caseUrl(u);
  }
  const { images, failed } = await loadImages(urls);
  const title = tr("{0} – {1} – exported {2}", name, counts(part), formatTime(new Date().toISOString(), zone));
  const drawn = buildSvg(part, info, { images, measure: canvasMeasure(), formatDate: (d) => formatTime(d, zone), title });
  return { drawn, failed, png: () => rasterise(drawn.svg, drawn.width, drawn.height) };
}
