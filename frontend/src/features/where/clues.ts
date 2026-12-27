import raw from "./countries.json";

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
export const COUNTRIES = data.countries;
export const WORDS = data.words;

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
  side: "Side of the road",
  half: "Half of the world",
  hz: "Mains hum",
  plug: "Socket",
  script: "Letters",
  speech: "Language",
  money: "Money",
  phone: "Phone code",
  web: "Web ending",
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
  f.kind === "money" || f.kind === "script" ? f.fits.map((c) => WORDS[f.kind as "money" | "script"][c] ?? c).join(" or ") : f.label;

export const named = (kind: "speech" | "script" | "money", codes: string[] | null) => (codes ? codes.map((c) => WORDS[kind][c] ?? c).join(", ") || "None listed" : "Not known");

export function facts(c: Country): { kind: Kind; text: string }[] {
  return [
    { kind: "side", text: c.side ? `Drives on the ${c.side === "L" ? "left" : "right"}` : "Not known" },
    { kind: "hz", text: c.hz ? c.hz.map((h) => `${h} Hz`).join(" and ") : "Not known" },
    { kind: "plug", text: c.plugs?.length ? c.plugs.join(", ") : "Not known" },
    { kind: "phone", text: c.dial ? `+${c.dial}` : "Not known" },
    { kind: "web", text: c.web ? `.${c.web}` : "Not known" },
    { kind: "money", text: named("money", c.money) },
    { kind: "speech", text: named("speech", c.speech) },
    { kind: "script", text: named("script", c.script) },
  ];
}
