/** How likely each country is, given the clues (SPEC §23). An estimate: the numbers below are assumptions, tested in odds.study.test.ts. */
import { COUNTRIES, WORDS, verdict, type Clue, type Country, type Halves, type Kind, type ListKind } from "./clues";

export type Start = "people" | "same";

/** A sure clue of these kinds removes the countries that do not have it. All others only make a country less likely. */
export const HARD: ReadonlySet<Kind> = new Set<Kind>(["side", "half", "hz", "plug", "money", "phone", "web", "speed"]);

/** How often a clue of this kind points at the wrong country although it was seen correctly. */
const WRONG: Partial<Record<Kind, number>> = { side: 0.005, half: 0.01, hz: 0.01, plug: 0.05, speed: 0.01, money: 0.04, phone: 0.05, web: 0.05, speech: 0.08, script: 0.05, comma: 0.12, bar: 0.4, car: 0.35, plane: 0.5, ship: 0.6, help: 0.08, warn: 0.06, stop: 0.04, line: 0.12, plate: 0.12, strip: 0.06 };
/** A clue the user is not sure of. */
const UNSURE = 0.3;
/** English and Latin letters are on signs, shops and products everywhere. */
const AROUND = 6;

export const wrong = (c: Clue) => Math.max(WRONG[c.kind] ?? 0.05, c.sure ? 0 : UNSURE);

/** What is written in a country: each language or alphabet with its part of 1. */
const written = new Map<string, { speech: Map<string, number>; script: Map<string, number> }>();
function writing(c: Country) {
  let w = written.get(c.code);
  if (w) return w;
  const speech = new Map(Object.entries(c.share ?? {}));
  if ((speech.get("en") ?? 0) < AROUND) speech.set("en", AROUND);
  const all = [...speech.values()].reduce((a, b) => a + b, 0);
  const script = new Map<string, number>();
  for (const [k, v] of speech) {
    speech.set(k, v / all);
    const letters = WORDS.letters[k];
    if (letters) script.set(letters, (script.get(letters) ?? 0) + v / all);
  }
  w = { speech, script };
  written.set(c.code, w);
  return w;
}

const LISTS: Partial<Record<Kind, ListKind>> = { hz: "hz", plug: "plugs", money: "money", comma: "comma", car: "car", help: "help", warn: "warn", stop: "stop", line: "line", plate: "plate", strip: "strip", speed: "speed" };

/** The chance to see exactly this in a country, when nothing is misread: a country with six socket types shows each less often. */
function seen(c: Country, clue: Clue, halves: Halves): number | null {
  const wanted = clue.fits ?? [clue.value];
  if (clue.kind === "speech" || clue.kind === "script") {
    const w = writing(c)[clue.kind];
    return Math.min(1, wanted.reduce((sum, k) => sum + (w.get(k) ?? 0), 0));
  }
  const fits = verdict(c, clue, halves);
  if (fits === null) return null;
  if (!fits) return 0;
  const list = LISTS[clue.kind] && c[LISTS[clue.kind]!];
  if (!list?.length) return 1;
  const part = Math.min(1, list.filter((v) => wanted.includes(String(v))).length / list.length);
  // the lists of sockets name old and rare types next to the usual one, so a long list says less than its length
  return clue.kind === "plug" ? Math.sqrt(part) : part;
}

export interface Odds {
  country: Country;
  /** part of 1; all countries together make 1, or 0 when nothing is left */
  p: number;
  /** out: a sure hard clue speaks against it, so 0 %; weak: another one does */
  state: "fits" | "weak" | "out";
  against: Clue[];
  unknown: Clue[];
  /** how much each clue raised (above 1) or lowered (below 1) this country, compared with all countries */
  pull: { clue: Clue; by: number }[];
}

export function start(c: Country, how: Start): number {
  return how === "same" ? 1 : Math.sqrt(Math.max(c.people, 50) / 1e6);
}

/** For each country the chance to meet the clue there, mistakes included. Unknown counts like the average of the known ones. */
export function chances(clue: Clue, halves: Halves): number[] {
  const raw = COUNTRIES.map((c) => seen(c, clue, halves));
  const known = raw.filter((v): v is number => v !== null);
  const mean = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  const e = wrong(clue);
  return raw.map((v) => (1 - e) * (v ?? mean) + e * Math.max(mean, 0.001));
}

export function odds(clues: Clue[], halves: Halves, how: Start): Odds[] {
  const began = COUNTRIES.map((c) => start(c, how));
  const each = clues.map((c) => chances(c, halves));
  const rows = COUNTRIES.map((country, i): Odds => {
    const said = clues.map((c) => [c, verdict(country, c, halves)] as const);
    const against = said.filter(([, v]) => v === false).map(([c]) => c);
    const out = against.some((c) => c.sure && HARD.has(c.kind));
    const state = out ? "out" : against.length ? "weak" : "fits";
    return { country, p: out ? 0 : each.reduce((p, l) => p * l[i], began[i]), state, against, unknown: said.filter(([, v]) => v === null).map(([c]) => c), pull: [] };
  });
  const all = rows.reduce((a, r) => a + r.p, 0);
  const weight = began.reduce((a, b) => a + b, 0);
  const usual = each.map((l) => l.reduce((a, v, i) => a + v * began[i], 0) / weight);
  rows.forEach((r, i) => {
    r.p = all ? r.p / all : 0;
    r.pull = clues.map((clue, k) => ({ clue, by: each[k][i] / usual[k] }));
  });
  return rows.sort((a, b) => b.p - a.p || a.against.length - b.against.length || a.country.name.localeCompare(b.country.name));
}

/** "34%", "<1%": never "0%" for a country that is still possible, never "100%" while another one is. */
export function percent(p: number, only = false): string {
  if (p === 0) return "0%";
  if (p < 0.01) return "<1%";
  if (p > 0.99 && !only) return ">99%";
  return `${Math.round(p * 100)}%`;
}

export interface Ask {
  kind: Kind;
  /** how much the answer would narrow it down, in bits */
  gain: number;
  answers: { value: string; share: number }[];
}
/** Things a person can look for in a picture; which one would tell the most about the countries that are left? */
const ASKABLE: [Kind, ListKind | "side"][] = [["side", "side"], ["plug", "plugs"], ["money", "money"], ["warn", "warn"], ["stop", "stop"], ["line", "line"], ["plate", "plate"], ["strip", "strip"], ["speed", "speed"], ["comma", "comma"], ["script", "script"], ["speech", "speech"]];

export function next(rows: Odds[], used: ReadonlySet<Kind>): Ask[] {
  const live = rows.filter((r) => r.p > 0.002);
  if (live.length < 2 || live[0].p > 0.97) return [];
  const bits = (l: number[]) => l.reduce((s, v) => (v > 0 ? s - v * Math.log2(v) : s), 0);
  const now = bits(live.map((r) => r.p));
  const out: Ask[] = [];
  for (const [kind, field] of ASKABLE) {
    if (used.has(kind)) continue;
    const by = new Map<string, number[]>();
    let blind = 0;
    for (const r of live) {
      const c = r.country;
      const parts: [string, number][] = kind === "speech" || kind === "script" ? [...writing(c)[kind]] : field === "side" ? (c.side ? [[c.side, 1]] : []) : (c[field as ListKind] ?? []).map((v, _, l) => [String(v), 1 / l.length]);
      if (!parts.length) blind += r.p;
      for (const [v, part] of parts) by.set(v, [...(by.get(v) ?? []), r.p * part]);
    }
    if (by.size < 2 || blind > 0.6) continue;
    let after = blind * now;
    const answers = [...by].map(([value, l]) => {
      const share = l.reduce((a, b) => a + b, 0);
      after += share * bits(l.map((v) => v / share));
      return { value, share };
    }).sort((a, b) => b.share - a.share);
    // what is easy to misread helps less than the numbers say
    const gain = (now - after) * (1 - 2 * Math.min(0.4, WRONG[kind] ?? 0.05));
    if (gain > 0.15) out.push({ kind, gain, answers: answers.slice(0, 4) });
  }
  return out.sort((a, b) => b.gain - a.gain);
}
