/**
 * Messages from the server in the interface language. The server writes English; what it says is matched here against
 * the known sentences ("Could not open {0}"), so files, notes and names from the user are never changed.
 */
import { countWords, degrees, isolate, rtl } from "./i18n";
import { OWN, SERVER } from "./server.ar";

interface Pattern {
  re: RegExp;
  text: string;
  /** letters that are fixed: the pattern that says most is tried first */
  weight: number;
}

const ESCAPE = /[.*+?^${}()|[\]\\]/g;
let byWord: Map<string, Pattern[]> | null = null;
let general: Pattern[] = [];
const cache = new Map<string, string>();

function build() {
  byWord = new Map();
  for (const [key, text] of Object.entries(SERVER)) {
    if (!/\{\d+\}/.test(key)) continue;
    const weight = key.replace(/\{\d+\}/g, "").replace(/[^A-Za-z]/g, "").length;
    if (weight < 4) continue;
    const order: number[] = [];
    const source = key.split(/(\{\d+\})/).map((p) => {
      const hole = /^\{(\d+)\}$/.exec(p);
      if (!hole) return p.replace(ESCAPE, "\\$&");
      order.push(Number(hole[1]));
      return "([\\s\\S]*?)";
    });
    const out = text.replace(/\{(\d+)\}/g, (_, i: string) => `{${order.indexOf(Number(i))}}`);
    const pattern = { re: new RegExp(`^${source.join("")}$`), text: out, weight };
    const word = /^[A-Za-z][A-Za-z'’-]*(?=[ :,.])/.exec(key)?.[0];
    if (word) byWord.set(word, [...(byWord.get(word) ?? []), pattern]);
    else general.push(pattern);
  }
  const heavy = (a: Pattern, b: Pattern) => b.weight - a.weight;
  byWord.forEach((list) => list.sort(heavy));
  general = general.sort(heavy);
}

function translate(s: string, depth: number): string {
  const exact = SERVER[s];
  if (exact !== undefined) return degrees(exact);
  const counted = /^(\d[\d,]*) ([A-Za-z0-9][A-Za-z ]*)$/.exec(s);
  const said = counted && countWords(Number(counted[1].replace(/,/g, "")), counted[2]);
  if (said) return said;
  if (!byWord) build();
  const word = /^[A-Za-z][A-Za-z'’-]*(?=[ :,.])/.exec(s)?.[0];
  for (const list of [word ? byWord!.get(word) ?? [] : [], general])
    for (const p of list) {
      const m = p.re.exec(s);
      // what fills a hole can be a message itself, such as the reason after "Could not open the file: "
      if (m) return degrees(p.text).replace(/\{(\d+)\}/g, (_, i: string) => isolate(depth < 2 ? translate(m[Number(i) + 1], depth + 1) : m[Number(i) + 1]));
    }
  // a result can be several sentences
  return (depth === 0 && sentences(s)) || s;
}

/** Several messages in a row: each time as many sentences together as make a known message. */
function sentences(s: string): string | null {
  const parts = s.split(/(?<=[.!?]) /);
  const said: string[] = [];
  for (let i = 0, end = 0; i < parts.length; i = end) {
    for (end = parts.length; end > i; end--) {
      const part = parts.slice(i, end).join(" ");
      const out = [part, `${part} `].map((x) => [x, translate(x, 1)]).find(([x, y]) => x !== y);
      if (out) {
        said.push(out[1].trim());
        break;
      }
    }
    if (end === i) return null;
  }
  return said.join(" ");
}

/** One message. Anything that is not a known message comes back as it is. */
export function serverText(s: string): string {
  if (!rtl || !s) return s;
  let out = cache.get(s);
  if (out === undefined) {
    out = translate(s, 0);
    if (cache.size > 20_000) cache.clear();
    cache.set(s, out);
  }
  return out;
}

/** Fields that hold the user's own words, raw file data or fixed codes. */
const KEEP = new Set([
  "note", "notes", "text", "title", "description", "caption", "handle", "display_name", "filename", "original_filename", "original_name", "stored_name", "path", "url",
  "final_url", "exif", "exiftool", "ffprobe", "raw", "metadata", "tags", "sha256", "md5", "examiner_name", "slug", "answer", "guess",
  "query", "q", "snippet", "content", "author", "comments", "hashtags", "location_name", "place", "address", "doc", "nodes", "edges",
  "label", "saw", "means", "checked", "source", "question", "lesson", "reason", "examiner", "how", "asked", "thing",
  "make", "model", "software", "encoder", "codec", "audio_codec", "container", "camera",
]);
/** single words of the server that are shown as they are */
const WORDS = new Set(["URLs", "Emails", "@handles", "#hashtags"]);
const SENTENCE = /[A-Za-z]/;

/** The same for a whole answer of the server: only sentences it is known to write are changed. */
export function localise<T>(value: T): T {
  return rtl ? (walk(value) as T) : value;
}

function walk(v: unknown): unknown {
  if (typeof v === "string") return v.length < 600 && (v.includes(" ") || WORDS.has(v)) && SENTENCE.test(v) ? serverText(v) : v;
  if (Array.isArray(v)) return v.map(walk);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    // names are the user's own, except in the lists of the server (with a key) and in its measurements (with a unit)
    const listed = "key" in v || "unit" in v;
    for (const [k, x] of Object.entries(v)) out[k] = KEEP.has(k) || (k === "name" && !listed && x !== "My workspace") ? x : walk(x);
    return out;
  }
  return v;
}

const NAMES = new Set(["label", "description", "hint", "method", "analyses"]);

/** The list of editing or audio tools: names of one word too, which are left alone elsewhere. */
export function toolWords<T>(value: T): T {
  if (!rtl) return value;
  const go = (v: unknown, named: boolean): unknown => {
    if (typeof v === "string") return named ? OWN[v] ?? serverText(v.replace(/\s+/g, " ")) : v;
    if (Array.isArray(v)) return v.map((x) => go(x, named));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x, NAMES.has(k) || (named && k !== "colormaps"))]));
    return v;
  };
  return go(value, false) as T;
}

/** A kind of place from the list "Find a spot": "School", or "School called “X”". */
export function thingName(s: string): string {
  const called = rtl && /^(.+) called “(.*)”$/.exec(s);
  return called ? SERVER["{0} called “{1}”"].replace(/\{(\d)\}/g, (_, i) => (i === "0" ? thingName(called[1]) : isolate(called[2]))) : rtl ? OWN[s] ?? serverText(s) : s;
}

/** The name Trace gives a saved version or a result, such as "Crop → Rotate". A name typed by the user stays. */
export const autoName = (s: string): string =>
  !rtl ? s : s.split(/( · | → )/).map((p, i) => (i % 2 ? p : OWN[p] ?? serverText(p))).join("");
