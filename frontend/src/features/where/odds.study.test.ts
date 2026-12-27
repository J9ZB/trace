import { describe, expect, it } from "vitest";
import { COUNTRIES, WORDS, type Clue, type Country, type Kind } from "./clues";
import { odds, start } from "./odds";

/**
 * The study of SPEC §23: countries and clues are drawn at random, with more mistakes than the finder assumes
 * (FAULTS times as many), and the finder has to name the country. TRACE_STUDY=1 prints the table for Help.
 */
const FAULTS = 1.5;
const MISREAD: Partial<Record<Kind, number>> = { side: 0.01, plug: 0.06, speech: 0.1, script: 0.05, money: 0.05, warn: 0.08, stop: 0.05, line: 0.15, plate: 0.15, strip: 0.08, comma: 0.15, speed: 0.01, web: 0.06 };
const KINDS = Object.keys(MISREAD) as Kind[];

let seed = 7;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const pick = <T,>(l: [T, number][]): T => {
  let x = rnd() * l.reduce((a, [, w]) => a + w, 0);
  for (const [v, w] of l) if ((x -= w) <= 0) return v;
  return l[l.length - 1][0];
};
const every = (l: readonly (string | number)[] | null | undefined): [string, number][] => (l ?? []).map((v) => [String(v), 1]);
function shows(c: Country, kind: Kind): [string, number][] {
  if (kind === "side") return c.side ? [[c.side, 1]] : [];
  if (kind === "plug") return every(c.plugs);
  if (kind === "web") return every(c.web ? [c.web] : null);
  if (kind === "speech" || kind === "script") {
    const share: [string, number][] = [...Object.entries(c.share ?? {}), ["en", 6]];
    return kind === "speech" ? share : share.filter(([k]) => WORDS.letters[k]).map(([k, w]) => [WORDS.letters[k], w]);
  }
  return every(c[kind as "money"]);
}
const real = COUNTRIES.filter((c) => c.people > 100_000);

function round(count: number, n: number) {
  const said: { p: number; right: boolean }[] = [];
  let first = 0;
  let three = 0;
  let gone = 0;
  for (let i = 0; i < n; i++) {
    const truth = pick(real.map((c) => [c, start(c, "people")]));
    const kinds = KINDS.filter((k) => shows(truth, k).length).map((k) => [rnd(), k] as const).sort((a, b) => a[0] - b[0]).slice(0, count).map(([, k]) => k);
    const clues = kinds.map((kind): Clue => {
      const bad = rnd() < MISREAD[kind]! * FAULTS;
      const from = bad ? pick(real.filter((c) => shows(c, kind).length).map((c) => [c, start(c, "people")])) : truth;
      const value = pick(shows(from, kind));
      // nobody is sure of everything: half of the mistakes are marked as Maybe, and a tenth of what is right
      return { id: kind, kind, value, label: value, sure: rnd() > (bad ? 0.5 : 0.1) };
    });
    const rows = odds(clues, {}, "people");
    const at = rows.findIndex((r) => r.country === truth);
    if (rows[at].p === 0) gone++;
    else if (at === 0) first++;
    if (at < 3 && rows[at].p > 0) three++;
    said.push({ p: rows[0].p, right: at === 0 });
  }
  return { first: first / n, three: three / n, gone: gone / n, said };
}

describe("two languages at once", () => {
  const said = (...l: string[]) => odds(l.map((value): Clue => ({ id: value, kind: "speech", value, label: value, sure: true })), {}, "people").map((r) => r.country.code);
  it("means a country where both are written, not one where people learn them at school", () => {
    expect(new Set(said("fr", "de").slice(0, 2))).toEqual(new Set(["CH", "BE"]));
    expect(said("fr", "de").indexOf("LU")).toBeLessThan(4);
    expect(said("de", "it")[0]).toBe("CH");
    expect(said("de", "nl")[0]).toBe("BE");
    expect(said("fr", "nl")[0]).toBe("BE");
    expect(said("sv", "fi")[0]).toBe("FI");
    expect(said("ru", "uk")[0]).toBe("UA");
    expect(said("de")[0]).toBe("DE");
  });
});

describe("study: does the country finder name the right country?", () => {
  it("gets better with every clue and its percentages can be believed", () => {
    const n = process.env.TRACE_STUDY ? 4000 : 400;
    const table = [1, 2, 3, 4, 5, 6, 8].map((k) => ({ clues: k, ...round(k, n) }));
    const all = table.flatMap((t) => t.said);
    const steps = [[0, 0.2], [0.2, 0.4], [0.4, 0.6], [0.6, 0.8], [0.8, 0.95], [0.95, 1.01]].map(([a, b]) => {
      const l = all.filter((s) => s.p >= a && s.p < b);
      return { from: a, n: l.length, said: l.reduce((x, s) => x + s.p, 0) / l.length, right: l.filter((s) => s.right).length / l.length };
    });
    if (process.env.TRACE_STUDY) {
      console.table(table.map((t) => ({ clues: t.clues, first: t.first, three: t.three, ruledOutByMistake: t.gone })));
      console.table(steps);
    }
    expect(table[3].three).toBeGreaterThan(table[0].three + 0.2);
    expect(table[4].first).toBeGreaterThan(0.5);
    expect(table[4].three).toBeGreaterThan(0.7);
    for (const s of steps) if (s.n > 60) expect(Math.abs(s.said - s.right)).toBeLessThan(0.15);
  }, 120_000);
});
