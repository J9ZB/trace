import { tr } from "@/lib/i18n";

/**
 * Mains frequency by country, by the ISO number the map data uses. Everything that is not named here has 50 Hz.
 * Checked 2026-12-24 against Wikipedia "Mains electricity by country" and worldstandards.eu.
 */
export type Mains = 50 | 60 | "both" | null;

const SIXTY = new Set(
  ("016 660 028 533 044 084 060 076 092 124 136 170 188 192 214 218 222 316 320 332 340 584 484 583 500 558 585 591 " +
    "604 608 630 652 659 663 682 534 740 780 796 840 850 862 410 158 580").split(" "),
);
const BOTH: Record<string, string> = {
  "392": tr("50 Hz in the east (Tokyo, Sendai, Sapporo), 60 Hz in the west (Osaka, Nagoya, Fukuoka)"),
  "328": tr("The sources do not agree: 50 Hz, 60 Hz or both"),
  "258": tr("60 Hz, but one source also names 50 Hz"),
  "408": tr("The sources do not agree: 50 Hz or 60 Hz"),
};
/** No country-wide grid. */
const NONE = new Set(["010"]);

export function mainsOf(id: string | undefined): Mains {
  if (id && NONE.has(id)) return null;
  if (id && id in BOTH) return "both";
  return id && SIXTY.has(id) ? 60 : 50;
}

export function mainsText(id: string | undefined): string {
  const m = mainsOf(id);
  return m === null ? tr("No common power grid") : m === "both" ? BOTH[id!] : tr("{0} Hz", m);
}

/** Could a hum of this frequency come from here? */
export const fits = (id: string | undefined, hz: number | null) => hz === null || mainsOf(id) === hz || mainsOf(id) === "both";
