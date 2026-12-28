import { ask } from "@/lib/api";
import { tr } from "@/lib/i18n";

export interface SkyPicture {
  url: string;
  corners: [[number, number], [number, number], [number, number], [number, number]];
  box: [number, number, number, number];
}

const RAD = Math.PI / 180;
export const mercator = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
export const unmercator = (y: number) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / RAD;

/** For every row of a web map between two latitudes: the row of the satellite picture that belongs there. */
export function rows(south: number, north: number, from: number, to: number): number[] {
  const [top, bottom] = [mercator(north), mercator(south)];
  return Array.from({ length: to }, (_, y) => {
    const lat = unmercator(top + ((bottom - top) * (y + 0.5)) / to);
    return Math.min(from - 1, Math.max(0, Math.floor(((north - lat) / (north - south)) * from)));
  });
}

/** The picture comes with equal steps of latitude; a web map stretches them towards the poles. */
export async function skyPicture(lat: number, lon: number, on: string, name: string, wide: number, signal: AbortSignal): Promise<SkyPicture> {
  const q = new URLSearchParams({ lat: String(lat), lon: String(lon), on, name, wide: String(wide) });
  const res = await ask(`/api/where/satellite?${q}`, { signal });
  if (!res.ok) {
    const answer = (await res.json().catch(() => null)) as { detail?: unknown } | null;
    throw new Error(typeof answer?.detail === "string" ? answer.detail : tr("The satellite picture could not be loaded"));
  }
  const box = JSON.parse(res.headers.get("X-Box") ?? "") as [number, number, number, number];
  const [s, w, n, e] = box;
  const picture = await createImageBitmap(await res.blob());
  const canvas = document.createElement("canvas");
  canvas.width = picture.width;
  canvas.height = picture.height;
  const g = canvas.getContext("2d")!;
  rows(s, n, picture.height, canvas.height).forEach((from, y) => g.drawImage(picture, 0, from, picture.width, 1, 0, y, picture.width, 1));
  picture.close();
  return { url: canvas.toDataURL("image/jpeg", 0.92), corners: [[w, n], [e, n], [e, s], [w, s]], box };
}
