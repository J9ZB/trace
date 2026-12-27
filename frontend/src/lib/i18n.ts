/** Interface language. English text is the key, so the source stays readable: tr("Found {0} files", n). */
import { Fragment, createElement, type ReactNode } from "react";

import { AR, AR_PLURALS, type ArabicForms } from "./ar";

export type Language = "en" | "ar";
const KEY = "trace.language";

function stored(): Language {
  try {
    return localStorage.getItem(KEY) === "ar" ? "ar" : "en";
  } catch {
    return "en";
  }
}

/** Read once at start. Changing it reloads the page, so texts made while a file loads are right too. */
export const language: Language = stored();
export const rtl = language === "ar";

export function setLanguage(next: Language) {
  if (next === language) return;
  localStorage.setItem(KEY, next);
  // without storage the page would load in the old language again and again
  if (stored() === next) location.reload();
}

/**
 * The server keeps the choice, for the reports and because this storage belongs to one address, which can change
 * between two starts. A page that has no choice yet waits for it, so nothing is shown in the wrong language first.
 */
export async function syncLanguage(): Promise<void> {
  const known = (() => { try { return localStorage.getItem(KEY) !== null; } catch { return true; } })();
  const asked = fetch("/api/system/settings", { signal: AbortSignal.timeout(5000) })
    .then(async (r) => {
      const next = r.ok ? ((await r.json()) as { values: { language?: Language } }).values.language : undefined;
      if (next !== "en" && next !== "ar") return;
      if (!known) localStorage.setItem(KEY, next);
      setLanguage(next);
    })
    .catch(() => undefined);
  if (known) return;
  await asked;
  if (stored() !== language) await new Promise(() => undefined); // the page is loading again
}

export function applyLanguage() {
  document.documentElement.lang = language;
  document.documentElement.dir = rtl ? "rtl" : "ltr";
}

/** The text for a key. Spaces around the key belong to the layout and are kept. */
export function lookup(key: string, lang: Language = language): string {
  if (lang === "en") return key;
  const core = key.trim();
  const found = AR[core] && degrees(AR[core]);
  if (found === undefined) return key;
  return key === core ? found : key.slice(0, key.indexOf(core)) + found + key.slice(key.indexOf(core) + core.length);
}

const LATIN_ONLY = /^(?=.*[^A-Za-z0-9])(?=.*[A-Za-z0-9])[^\u0590-\u08ff\u2066-\u2069]+$/s;
/** Keeps the degree sign on the right side of its number: after an Arabic word it would jump to the other side. */
export const degrees = (text: string): string =>
  text.includes("°") ? text.replace(/[-+±]?(?:\{\d+\}|\d[\d.,]*)°/g, "\u2066$&\u2069") : text;

/** In an Arabic sentence, "640×480", "-5" and "photo (1).jpg" would be shown turned around; these marks keep them whole. */
export function isolate(text: string): string {
  return rtl && LATIN_ONLY.test(text) ? `\u2066${text}\u2069` : text;
}

export function fill(text: string, args: readonly unknown[]): string {
  return args.length ? text.replace(/\{(\d+)\}/g, (_, i: string) => isolate(String(args[Number(i)] ?? ""))) : text;
}

export function tr(key: string, ...args: unknown[]): string {
  return fill(lookup(key), args);
}

const between = (a: ReactNode) => (typeof a === "string" ? isolate(a) : a);

/** Like tr(), for sentences that hold elements such as <b> or a button. */
export function tx(key: string, ...args: ReactNode[]): ReactNode {
  const parts = lookup(key).split(/\{(\d+)\}/g);
  return createElement(Fragment, null, ...parts.map((p, i) => (i % 2 ? createElement(Fragment, { key: i }, between(args[Number(p)])) : p)));
}

const rules = new Intl.PluralRules("ar");

function arabicForm(f: ArabicForms, n: number): string {
  const [, , few, many, other] = f;
  const form = rules.select(n);
  return form === "few" ? few : form === "many" ? many : other;
}

/** "3 files" in the interface language. Arabic has its own forms for 1, 2, 3 to 10 and 11 and up. */
export function count(n: number, one: string, many: string, lang: Language = language): string {
  const shown = n.toLocaleString("en-US");
  const f = lang === "ar" ? AR_PLURALS[one] : undefined;
  if (!f) return `${shown} ${n === 1 ? one : many}`;
  return n === 1 ? f[0] : n === 2 ? f[1] : `${shown} ${arabicForm(f, n)}`;
}

/** Only the word, for a number that is shown on its own. */
export function countNoun(n: number, one: string, many: string, lang: Language = language): string {
  const f = lang === "ar" ? AR_PLURALS[one] : undefined;
  if (!f) return n === 1 ? one : many;
  return n === 2 ? f[2] : arabicForm(f, n);
}

/** For "3 files" that comes ready from the server. Null when the word is not known. */
export function countWords(n: number, word: string, lang: Language = language): string | null {
  const one = [word, word.replace(/s$/, ""), word.replace(/es$/, ""), word.replace(/ies$/, "y")].find((w) => AR_PLURALS[w]);
  return one ? count(n, one, word, lang) : null;
}
