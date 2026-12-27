import raw from "./countries.json";
import { isolate, rtl, tr } from "@/lib/i18n";

export interface Country {
  code: string;
  id: string;
  name: string;
  side: "L" | "R" | null;
  hz: number[] | null;
  plugs: string[] | null;
  dial: string | null;
  web: string | null;
  money: string[] | null;
  speech: string[] | null;
  script: string[] | null;
  people: number;
  /** languages with how much of the writing there is in them, roughly */
  share: Record<string, number> | null;
  /** decimal mark */
  comma: string[] | null;
  /** ranges of the first three digits of a barcode, like "400-440" */
  bar: string[] | null;
  car: string[] | null;
  plane: string[] | null;
  /** first three digits of a ship's radio number */
  ship: string[] | null;
  /** emergency numbers */
  help: string[] | null;
  warn: string[] | null;
  stop: string[] | null;
  line: string[] | null;
  plate: string[] | null;
  strip: string[] | null;
  speed: string[] | null;
}
export type ListKind = "hz" | "plugs" | "money" | "speech" | "script" | "comma" | "bar" | "car" | "plane" | "ship" | "help" | "warn" | "stop" | "line" | "plate" | "strip" | "speed";
const data = raw as unknown as { words: Record<"speech" | "script" | "money" | "letters", Record<string, string>>; countries: Country[] };
if (rtl) inArabic();
export const COUNTRIES = data.countries;
export const WORDS = data.words;

/** The file has English names; the browser knows nearly all of them in Arabic, and the rest stay English. */
function inArabic() {
  const names = (type: "region" | "language" | "script" | "currency") => {
    const list = new Intl.DisplayNames("ar", { type, fallback: "none" });
    return (code: string, english: string) => {
      try {
        return list.of(code) ?? tr(english);
      } catch {
        return tr(english);
      }
    };
  };
  const region = names("region");
  for (const c of data.countries) c.name = region(c.code, c.name);
  for (const [kind, type] of [["speech", "language"], ["script", "script"], ["money", "currency"]] as const) {
    const name = names(type);
    for (const [code, english] of Object.entries(data.words[kind])) data.words[kind][code] = name(code, english);
  }
}

export type Kind = "side" | "half" | "hz" | "plug" | "script" | "speech" | "money" | "phone" | "web" | "comma" | "bar" | "car" | "plane" | "ship" | "help" | "warn" | "stop" | "line" | "plate" | "strip" | "speed";
export interface Clue {
  id: string;
  kind: Kind;
  value: string;
  label: string;
  sure: boolean;
  /** any of these is enough: countries for a phone number or a web ending, otherwise values such as "50" or "Arab" */
  fits?: string[];
  /** where it was read, for a clue found in the project */
  from?: string;
}

export const KIND: Record<Kind, string> = {
  side: tr("Side of the road"),
  half: tr("Half of the world"),
  hz: tr("Mains hum"),
  plug: tr("Socket"),
  script: tr("Letters"),
  speech: tr("Language"),
  money: tr("Money"),
  phone: tr("Phone code"),
  web: tr("Web ending"),
  comma: tr("Decimal mark"),
  bar: tr("Barcode"),
  car: tr("Car country code"),
  plane: tr("Aircraft registration"),
  ship: tr("Ship number"),
  help: tr("Emergency number"),
  warn: tr("Warning signs"),
  stop: tr("Stop sign says"),
  line: tr("Line between directions"),
  plate: tr("Number plates"),
  strip: tr("Blue strip on the plate"),
  speed: tr("Speed signs in"),
};

/** The words for values that the table keeps short. */
const VALUE: Partial<Record<Kind, Record<string, string>>> = {
  side: { L: tr("Left"), R: tr("Right") },
  comma: { ",": tr("Comma, 1,50"), ".": tr("Point, 1.50") },
  warn: { diamond: tr("Yellow diamond"), triangle: tr("Triangle") },
  stop: { "no word": tr("No word, a hand") },
  line: { yellow: tr("Yellow"), white: tr("White") },
  plate: { white: tr("White"), yellow: tr("Yellow"), "white and yellow": tr("White in front, yellow behind"), black: tr("Black"), blue: tr("Blue"), orange: tr("Orange") },
  strip: { yes: tr("Yes"), no: tr("No") },
  speed: { "km/h": tr("km/h"), mph: tr("mph") },
};
export function valueName(kind: Kind, value: string): string {
  if (kind === "speech" || kind === "script" || kind === "money") return WORDS[kind][value] ?? value;
  if (kind === "plug") return tr("Type {0}", value);
  if (kind === "hz") return tr("{0} Hz", value);
  return VALUE[kind]?.[value] ?? value;
}
/** Every value the table has for a kind, the common ones first. */
export function values(kind: "warn" | "stop" | "line" | "plate" | "strip" | "speed" | "comma"): string[] {
  const count = new Map<string, number>();
  for (const c of COUNTRIES) for (const v of c[kind] ?? []) count.set(v, (count.get(v) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]).map(([v]) => v);
}

/** Whether a country reaches into the north and the south, from its outline; unknown when the map has no outline of it. */
export type Halves = Record<string, { north: boolean; south: boolean }>;
export const halvesOf = (shapes: { id: string | undefined; bounds: [number, number, number, number] }[]): Halves =>
  Object.fromEntries(shapes.filter((s) => s.id).map((s) => [s.id!, { north: s.bounds[3] > 0, south: s.bounds[1] < 0 }]));

/** True or false when it is known, null when Trace has no data: that never rules a country out. */
/** Nobody lives here, so there is no traffic, no money of its own and no socket on a wall to be unknown. */
export const EMPTY: ReadonlySet<string> = new Set(["AQ", "BV", "GS", "HM", "TF", "UM"]);

export function verdict(c: Country, clue: Clue, halves: Halves): boolean | null {
  if (clue.fits && ["phone", "web", "bar", "car", "plane", "ship"].includes(clue.kind)) return clue.fits.includes(c.code);
  const wanted = clue.fits ?? [clue.value];
  const unknown = EMPTY.has(c.code) ? false : null;
  const has = (list: readonly (string | number)[] | null) => (list ? list.some((v) => wanted.includes(String(v))) : unknown);
  switch (clue.kind) {
    case "side": return c.side === null ? unknown : c.side === clue.value;
    case "half": return halves[c.id] ? halves[c.id][clue.value === "N" ? "north" : "south"] : null;
    case "hz": return has(c.hz);
    case "plug": return has(c.plugs);
    case "script": return has(c.script) || wanted.some((w) => Object.keys(c.share ?? {}).some((k) => WORDS.letters[k] === w)) || (wanted.includes("Latn") ? null : false);
    // English is on signs everywhere, so its absence from the table says nothing
    case "speech": return c.share && (wanted.some((w) => w in c.share!) || (wanted.includes("en") ? null : false));
    case "money": return has(c.money);
    case "web": return c.web === null ? null : c.web === clue.value;
    case "phone": return c.dial === null ? null : c.dial === clue.value;
    default: return has(c[clue.kind]);
  }
}

const inRange = (n: number) => (range: string) => {
  const [from, to] = range.split("-").map(Number);
  return n >= from && n <= to;
};
/** The countries a printed code belongs to; empty when none uses it. */
export function readCode(kind: "bar" | "car" | "plane" | "ship" | "help", text: string): { value: string; label: string; fits: string[] } | null {
  const t = text.trim().toUpperCase();
  const digits = t.replace(/[\s-]/g, "");
  const which = (test: (c: Country) => boolean | undefined) => COUNTRIES.filter(test).map((c) => c.code);
  let value = t;
  let fits: string[] = [];
  if (kind === "bar") {
    if (!/^\d{3}$|^\d{12,13}$/.test(digits)) return null;
    // twelve digits are the American form of a code that starts with 0
    value = (digits.length === 12 ? `0${digits}` : digits).slice(0, 3);
    fits = which((c) => c.bar?.some(inRange(Number(value))));
  } else if (kind === "ship") {
    if (!/^\d{3}$|^\d{9}$/.test(digits)) return null;
    value = digits.slice(0, 3);
    fits = which((c) => c.ship?.includes(value));
  } else if (kind === "car") {
    fits = which((c) => c.car?.includes(t));
  } else if (kind === "help") {
    value = digits;
    return which((c) => c.help?.includes(digits)).length ? { value, label: isolate(value), fits: [value] } : null;
  } else {
    // the longest prefix wins: B-H is Hong Kong, B alone China or Taiwan
    const known = [...new Set(COUNTRIES.flatMap((c) => c.plane ?? []))].filter((p) => t.startsWith(p) && (t.length === p.length || p.includes("-") || p === "N" || t[p.length] === "-"));
    value = known.sort((a, b) => b.length - a.length)[0] ?? "";
    fits = which((c) => !!value && c.plane?.includes(value));
  }
  return fits.length ? { value, label: isolate(value), fits } : null;
}

/** ".qa", "www.shop.qa/en" or "someone@shop.qa": the last part of the address. Null when no country uses it. */
export function webEnding(text: string): string | null {
  const host = text.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#:]/)[0].split("@").pop()!;
  const end = host.replace(/\.+$/, "").split(".").pop() ?? "";
  return COUNTRIES.some((c) => c.web === end) ? end : null;
}

// Endings that are sold to everybody, and addresses that shorten links. The server has the same lists in services/clues.py.
const SOLD_TO_ALL = new Set("ai am as at bz cc cd cf co cx dj fm fo ga gg gl gq gs io is la li ly me ml ms mu nu pn pw sc sh sr st su tc tk to tv vc vg ws".split(" "));
const SHORT = new Set("amzn.eu bbc.in bloom.bg chng.it clck.ru cnn.it cutt.us flic.kr ift.tt lin.ee lnkd.in mas.to msft.it n.pr nyti.ms ouo.io pin.it po.st politi.co rb.gy redd.it reut.rs s.id spoti.fi swll.to telegra.ph theatln.tc tnw.to urlz.fr we.tl yhoo.it youtu.be zurl.co".split(" "));

/** Does the address say something about the country? bit.ly is not Libyan, but shop.com.co is from Colombia. */
export function endingCounts(text: string): boolean {
  const host = text.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#:]/)[0].split("@").pop()!.replace(/^www\.|\.+$/g, "");
  const parts = host.split(".");
  if (SHORT.has(host)) return false;
  return !SOLD_TO_ALL.has(parts[parts.length - 1]) || (parts.length > 2 && ["com", "co", "org", "net", "gov", "edu", "ac"].includes(parts[parts.length - 2]));
}

/** Choices for a list, by name; entries without a real name are left out. */
export function choices(kind: "speech" | "script" | "money"): [string, string][] {
  const used = new Set(COUNTRIES.flatMap((c) => (kind === "speech" ? Object.keys(c.share ?? {}) : c[kind]) ?? []));
  return Object.entries(WORDS[kind]).filter(([k, v]) => k !== v && used.has(k)).sort((a, b) => a[1].localeCompare(b[1]));
}

const speechLabel = (f: { label: string; fits: string[] }) =>
  f.label === "Language of the text" && WORDS.speech[f.fits[0]] ? `${tr(f.label)}: ${WORDS.speech[f.fits[0]]}` : tr(f.label);

/** a clue found in a file, in words: the server knows money and letters by their codes */
export const foundLabel = (f: { kind: Kind; label: string; fits: string[] }) =>
  f.kind === "money" || f.kind === "script" ? f.fits.map((c) => WORDS[f.kind as "money" | "script"][c] ?? c).join(tr(" or ")) : f.kind === "speech" ? speechLabel(f) : isolate(f.label);

export const named = (kind: "speech" | "script" | "money", codes: string[] | null) => (codes ? codes.map((c) => WORDS[kind][c] ?? c).join(", ") || tr("None listed") : tr("Not known"));

const listed = (kind: Kind, l: readonly (string | number)[] | null) => l && { kind, text: l.map((v) => isolate(valueName(kind, String(v)))).join(", ") };

/** What Trace knows about a country. The basic facts always stand there, the others only when they are known. */
export function facts(c: Country): { kind: Kind; text: string }[] {
  const more = [listed("warn", c.warn), listed("stop", c.stop), listed("line", c.line), listed("plate", c.plate), listed("strip", c.strip), listed("speed", c.speed), listed("comma", c.comma), listed("help", c.help), listed("bar", c.bar?.map((b) => (b.slice(0, 3) === b.slice(4) ? b.slice(0, 3) : b)) ?? null), listed("car", c.car), listed("plane", c.plane), listed("ship", c.ship)];
  return [
    { kind: "side", text: c.side ? tr("Drives on the {0}", c.side === "L" ? tr("left") : tr("right")) : tr("Not known") },
    { kind: "hz", text: c.hz ? c.hz.map((h) => tr("{0} Hz", h)).join(tr(" and ")) : tr("Not known") },
    { kind: "plug", text: c.plugs?.length ? c.plugs.join(", ") : tr("Not known") },
    { kind: "phone", text: c.dial ? isolate(`+${c.dial}`) : tr("Not known") },
    { kind: "web", text: c.web ? isolate(`.${c.web}`) : tr("Not known") },
    { kind: "money", text: named("money", c.money) },
    { kind: "speech", text: named("speech", c.speech) },
    { kind: "script", text: named("script", c.script) },
    ...more.filter((f) => f !== null),
  ];
}
