/** Draws the map with its pins, photos and numbers into one picture: for the PNG export and the board cards. */
import type { Map as MlMap } from "maplibre-gl";
import { ESRI_CREDIT, TERRAIN_CREDIT, type Base } from "@/components/baseMap";
import { caseUrl } from "@/lib/caseSwitch";
import { formatDecimal, unitMetres, type LonLat } from "@/lib/geo";
import { centroid, lengthLabels } from "./LandmarkMap";
import { ICONS, photoUrl, pinTitle, type Layers, type Pin, type Project } from "./types";
import { tr } from "@/lib/i18n";

const SANS = "'IBM Plex Sans Variable', 'IBM Plex Sans', 'Segoe UI', sans-serif";
const DISPLAY = "'Big Shoulders Variable', 'Bahnschrift Condensed', 'Arial Narrow', sans-serif";
export const TEARDROP = "M17 42.5C15 35 3 29 3 17a14 14 0 0 1 28 0c0 12-12 18-14 25.5Z";

export function creditOf(base: Base, layers: Pick<Layers, "places" | "roads">): string {
  const parts = [{ streets: tr("© OpenStreetMap contributors"), relief: TERRAIN_CREDIT, satellite: ESRI_CREDIT }[base]];
  if (layers.places) parts.push(tr("Place names: Esri and contributors"));
  if (layers.roads) parts.push(tr("Roads: OpenFreeMap © OpenMapTiles, data from OpenStreetMap"));
  return parts.join(" | ");
}

/** Waits until every map picture is drawn, at most `ms`. False when time ran out. */
export function settled(m: MlMap, ms = 8000): Promise<boolean> {
  return new Promise((done) => {
    const t = setTimeout(() => done(false), ms);
    m.once("idle", () => {
      clearTimeout(t);
      done(true);
    });
    m.triggerRepaint();
  });
}

const load = (src: string) =>
  new Promise<HTMLImageElement>((ok, no) => {
    const im = new Image();
    im.onload = () => ok(im);
    im.onerror = () => no(new Error(tr("The photo of a pin could not be loaded")));
    im.src = src;
  });

/** The picture inside a pin, taken from the pin on the screen (or drawn as a dot when it is not there). */
async function iconImage(name: string): Promise<HTMLImageElement | null> {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const svg = renderToStaticMarkup(createElement((ICONS[name] ?? ICONS.pin).icon, { color: "#141414", strokeWidth: 2.3, size: 48 }));
  return load(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`).catch(() => null);
}

export function drawPin(g: CanvasRenderingContext2D, x: number, y: number, colour: string, icon: HTMLImageElement | null, k = 1) {
  g.save();
  g.translate(x - 17 * k, y - 44 * k);
  g.scale(k, k);
  const p = new Path2D(TEARDROP);
  g.fillStyle = colour;
  g.fill(p);
  g.lineWidth = 2;
  g.strokeStyle = "#141414";
  g.stroke(p);
  if (icon) g.drawImage(icon, 9, 9, 16, 16);
  g.restore();
}

function chip(g: CanvasRenderingContext2D, text: string, x: number, y: number, colour: string, align: "center" | "left" = "center") {
  g.font = `600 12px ${SANS}`;
  const w = g.measureText(text).width + 12;
  const left = align === "center" ? x - w / 2 : x;
  g.fillStyle = "rgba(20,20,20,.88)";
  g.beginPath();
  g.roundRect(left, y - 10, w, 20, 4);
  g.fill();
  g.fillStyle = colour;
  g.textBaseline = "middle";
  g.textAlign = "left";
  g.fillText(text, left + 6, y + 0.5);
}

function fit(g: CanvasRenderingContext2D, text: string, width: number): string {
  if (g.measureText(text).width <= width) return text;
  let t = text;
  while (t && g.measureText(`${t}…`).width > width) t = t.slice(0, -1);
  return `${t}…`;
}

/** A round length for the scale bar: 1, 2 or 5 with zeros, at most `max` pixels long. */
export function scaleStep(metresPerPixel: number, max: number): number {
  const most = metresPerPixel * max;
  const p = 10 ** Math.floor(Math.log10(most));
  return ([5, 2, 1].find((s) => s * p <= most) ?? 1) * p;
}

/** The dark line under the picture: who made the map, how large, which way is north. */
export function footer(g: CanvasRenderingContext2D, w: number, h: number, credit: string, metresPerPixel: number, bearing: number, left: string) {
  const top = h - 30;
  g.fillStyle = "#141414";
  g.fillRect(0, top, w, 30);
  const step = scaleStep(metresPerPixel, 120);
  const len = step / metresPerPixel;
  g.strokeStyle = "#f4f4f4";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(12, top + 9);
  g.lineTo(12, top + 19);
  g.lineTo(12 + len, top + 19);
  g.lineTo(12 + len, top + 9);
  g.stroke();
  g.fillStyle = "#f4f4f4";
  g.font = `600 12px ${SANS}`;
  g.textAlign = "left";
  g.textBaseline = "middle";
  const scale = step >= 1000 ? tr("{0} km", step / 1000) : tr("{0} m", step);
  g.fillText(scale, 20 + len, top + 15);
  const a = 34 + len + g.measureText(scale).width;
  g.save();
  g.translate(a + 8, top + 15);
  g.rotate((-bearing * Math.PI) / 180);
  g.beginPath();
  g.moveTo(0, -10);
  g.lineTo(5.5, 8);
  g.lineTo(0, 4.5);
  g.lineTo(-5.5, 8);
  g.closePath();
  g.fillStyle = "#ff4d4d";
  g.fill();
  g.restore();
  g.fillStyle = "#f4f4f4";
  g.fillText("N", a + 20, top + 15);
  g.font = `11px ${SANS}`;
  g.fillStyle = "#c2c2c2";
  const x = a + 44;
  const leftText = left && fit(g, left, (w - x) * 0.4);
  if (leftText) g.fillText(leftText, x, top + 15);
  const rest = w - x - g.measureText(leftText).width - 28;
  g.textAlign = "right";
  g.fillText(fit(g, credit, rest), w - 12, top + 15);
  g.textAlign = "left";
}

/** What is on the screen, in the resolution of the screen, with title, scale, north and credit. */
export async function paintMap(m: MlMap, project: Project, base: Base, layers: Layers, photos: Set<number>): Promise<{ png: string; view: Record<string, unknown>; complete: boolean }> {
  await document.fonts.ready;
  const complete = await settled(m);
  const src = m.getCanvas();
  const [w, h] = [src.clientWidth, src.clientHeight];
  const k = src.width / w;
  const head = 44;
  const c = document.createElement("canvas");
  c.width = Math.round(w * k);
  c.height = Math.round((h + head + 30) * k);
  const g = c.getContext("2d")!;
  g.scale(k, k);
  g.drawImage(src, 0, head, w, h);

  const spot = (p: LonLat) => {
    const { x, y } = m.project(p);
    return [x, y + head] as const;
  };
  g.save();
  g.beginPath();
  g.rect(0, head, w, h);
  g.clip();
  if (layers.lengths) for (const l of lengthLabels(project.shapes, m.getZoom())) chip(g, l.text, ...spot(l.at), l.total ? "#ff4d4d" : "#ffffff");
  for (const s of project.shapes) {
    if (!s.label) continue;
    const [x, y] = spot(s.kind === "area" ? centroid(s.points) : s.points[0]);
    chip(g, s.label, x, y + 22, "#ffffff");
  }
  const icons = new Map<string, HTMLImageElement | null>();
  for (const name of new Set(project.pins.map((x) => x.icon))) icons.set(name, await iconImage(name));
  const inView = (p: Pin) => {
    const [x, y] = spot([p.lon, p.lat]);
    return x > -40 && x < w + 40 && y > head - 10 && y < h + head + 60;
  };
  const shown = project.pins.filter(inView);
  for (const p of shown) {
    const [x, y] = spot([p.lon, p.lat]);
    drawPin(g, x, y, p.colour, icons.get(p.icon) ?? null);
    if (layers.names && p.label) {
      g.font = `600 12px ${SANS}`;
      chip(g, fit(g, p.label, 176), x + 20, y - 29, "#ffffff", "left");
    }
  }
  if (layers.photos)
    for (const p of project.pins) {
      if (p.evidence_id === null || !photos.has(p.id)) continue;
      const [x, y] = spot([p.lon, p.lat]);
      if (x < -120 || x > w + 120 || y < head - 10 || y > h + head + 240) continue;
      const im = await load(caseUrl(photoUrl(p, 480)));
      g.save();
      g.translate(x, y - 52 - 81);
      g.rotate((-1.6 * Math.PI) / 180);
      g.shadowColor = "rgba(0,0,0,.5)";
      g.shadowBlur = 18 * k;
      g.shadowOffsetY = 8 * k;
      g.fillStyle = "#f7f5ef";
      g.fillRect(-89, -81, 178, 162);
      g.shadowColor = "transparent";
      const r = Math.max(162 / im.width, 122 / im.height);
      const [sw, sh] = [162 / r, 122 / r];
      g.drawImage(im, (im.width - sw) / 2, (im.height - sh) / 2, sw, sh, -81, -73, 162, 122);
      g.fillStyle = "#141414";
      g.font = `700 18px ${DISPLAY}`;
      g.textBaseline = "middle";
      g.fillText(fit(g, pinTitle(p), 156), -79, 66);
      g.restore();
    }
  g.restore();

  g.fillStyle = "#141414";
  g.fillRect(0, 0, w, head);
  g.fillStyle = "#f4f4f4";
  g.font = `800 26px ${DISPLAY}`;
  g.textBaseline = "middle";
  const at = m.getCenter().wrap();
  const when = new Date().toISOString().slice(0, 16).replace("T", " ") + tr(" UTC");
  g.fillText(fit(g, project.name, w - 240), 12, head / 2 + 2);
  g.font = `12px ${SANS}`;
  g.fillStyle = "#c2c2c2";
  g.textAlign = "right";
  g.fillText(tr("Exported {0}", when), w - 12, head / 2 + 1);
  g.textAlign = "left";
  const mpp = unitMetres(at.lat) / (512 * 2 ** m.getZoom());
  const credit = creditOf(base, layers);
  footer(g, w, h + head + 30, credit, mpp, m.getBearing(), tr("Centre {0}", formatDecimal(at.lat, at.lng)));
  return {
    png: c.toDataURL("image/png"),
    view: { lat: +at.lat.toFixed(6), lon: +at.lng.toFixed(6), zoom: +m.getZoom().toFixed(2), bearing: +m.getBearing().toFixed(1), background: base, metres_per_pixel: +(mpp / k).toFixed(3), complete, credit },
    complete,
  };
}

export { iconImage };
