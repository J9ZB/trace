import { isolate, rtl } from "@/lib/i18n";
import { WAYS } from "@/lib/server.ar";
import { serverText, thingName } from "@/lib/serverText";

const TAILS = Object.keys(WAYS).filter((k) => k.startsWith("{0}")).map((k) => k.slice(3));
const TOGETHER = "Found by what stands together: ";
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * How a place was found, such as "marked place in the address (!3d !4d)", in the language of the screen. It is always
 * stored in English, so a pin reads right after the language changes; arabic.py does the same for reports.
 */
export function howText(how: string): string {
  return upper(rtl ? way(how) : how.replace(/\((?=plus code |decimal coordinates|coordinates in )(.)/, (_, c: string) => `(${c.toUpperCase()}`));
}

function way(how: string): string {
  const said = (key: string, arg: string) => WAYS[key].replace("{0}", () => isolate(arg));
  const tail = TAILS.find((t) => how.endsWith(t));
  if (tail) return said(`{0}${tail}`, way(how.slice(0, -tail.length)));
  if (WAYS[how]) return WAYS[how];
  const code = /^plus code ([^\s(]+)$/.exec(how);
  if (code) return said("plus code {0}", code[1]);
  const stop = /^stop (\d+) of the route$/.exec(how);
  if (stop) return said("stop {0} of the route", stop[1]);
  const extra = /^([^(]+) \((.+)\)$/.exec(how);
  if (extra && WAYS[extra[1]]) return `${WAYS[extra[1]]} (${isolate(way(extra[2]))})`;
  if (how.startsWith(TOGETHER)) return said(`${TOGETHER}[]`, how.slice(TOGETHER.length).replace(/ \(OpenStreetMap\)$/, "").split(", ").map(thingName).join("، "));
  return serverText(how);
}
