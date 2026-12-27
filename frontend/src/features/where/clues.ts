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
}
const data = raw as unknown as { words: Record<"speech" | "script" | "money", Record<string, string>>; countries: Country[] };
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

export type Kind = "side" | "half" | "hz" | "plug" | "script" | "speech" | "money" | "phone" | "web";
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
};

/** Whether a country reaches into the north and the south, from its outline; unknown when the map has no outline of it. */
export type Halves = Record<string, { north: boolean; south: boolean }>;
export const halvesOf = (shapes: { id: string | undefined; bounds: [number, number, number, number] }[]): Halves =>
  Object.fromEntries(shapes.filter((s) => s.id).map((s) => [s.id!, { north: s.bounds[3] > 0, south: s.bounds[1] < 0 }]));

/** True or false when it is known, null when Trace has no data: that never rules a country out. */
export function verdict(c: Country, clue: Clue, halves: Halves): boolean | null {
  if (clue.fits && (clue.kind === "phone" || clue.kind === "web")) return clue.fits.includes(c.code);
  const wanted = clue.fits ?? [clue.value];
  const has = (list: readonly (string | number)[] | null) => (list ? list.some((v) => wanted.includes(String(v))) : null);
  switch (clue.kind) {
    case "side": return c.side === null ? null : c.side === clue.value;
    case "half": return halves[c.id] ? halves[c.id][clue.value === "N" ? "north" : "south"] : null;
    case "hz": return has(c.hz);
    case "plug": return has(c.plugs);
    case "script": return has(c.script);
    case "speech": return has(c.speech);
    case "money": return has(c.money);
    case "web": return c.web === null ? null : c.web === clue.value;
    case "phone": return c.dial === null ? null : c.dial === clue.value;
  }
}

export interface Row {
  country: Country;
  /** out: a sure clue speaks against it; weak: only an unsure one does */
  state: "fits" | "weak" | "out";
  against: Clue[];
  unknown: Clue[];
}

export function judge(clues: Clue[], halves: Halves): Row[] {
  const order = { fits: 0, weak: 1, out: 2 };
  return COUNTRIES.map((country): Row => {
    const said = clues.map((c) => [c, verdict(country, c, halves)] as const);
    const against = said.filter(([, v]) => v === false).map(([c]) => c);
    const state = against.some((c) => c.sure) ? "out" : against.length ? "weak" : "fits";
    return { country, state, against, unknown: said.filter(([, v]) => v === null).map(([c]) => c) };
  }).sort((a, b) => order[a.state] - order[b.state] || a.against.length - b.against.length || a.unknown.length - b.unknown.length || a.country.name.localeCompare(b.country.name));
}

/** ".qa", "www.shop.qa/en" or "someone@shop.qa": the last part of the address. Null when no country uses it. */
export function webEnding(text: string): string | null {
  const host = text.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#:]/)[0].split("@").pop()!;
  const end = host.replace(/\.+$/, "").split(".").pop() ?? "";
  return COUNTRIES.some((c) => c.web === end) ? end : null;
}

/** Choices for a list, by name; entries without a real name are left out. */
export function choices(kind: "speech" | "script" | "money"): [string, string][] {
  const used = new Set(COUNTRIES.flatMap((c) => c[kind] ?? []));
  return Object.entries(WORDS[kind]).filter(([k, v]) => k !== v && used.has(k)).sort((a, b) => a[1].localeCompare(b[1]));
}

/** a clue found in a file, in words: the server knows money and letters by their codes */
export const foundLabel = (f: { kind: Kind; label: string; fits: string[] }) =>
  f.kind === "money" || f.kind === "script" ? f.fits.map((c) => WORDS[f.kind as "money" | "script"][c] ?? c).join(tr(" or ")) : f.kind === "speech" ? tr(f.label) : isolate(f.label);

export const named = (kind: "speech" | "script" | "money", codes: string[] | null) => (codes ? codes.map((c) => WORDS[kind][c] ?? c).join(", ") || tr("None listed") : tr("Not known"));

export function facts(c: Country): { kind: Kind; text: string }[] {
  return [
    { kind: "side", text: c.side ? tr("Drives on the {0}", c.side === "L" ? tr("left") : tr("right")) : tr("Not known") },
    { kind: "hz", text: c.hz ? c.hz.map((h) => tr("{0} Hz", h)).join(tr(" and ")) : tr("Not known") },
    { kind: "plug", text: c.plugs?.length ? c.plugs.join(", ") : tr("Not known") },
    { kind: "phone", text: c.dial ? isolate(`+${c.dial}`) : tr("Not known") },
    { kind: "web", text: c.web ? isolate(`.${c.web}`) : tr("Not known") },
    { kind: "money", text: named("money", c.money) },
    { kind: "speech", text: named("speech", c.speech) },
    { kind: "script", text: named("script", c.script) },
  ];
}
