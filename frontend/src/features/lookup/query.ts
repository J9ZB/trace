/** Turns answers to simple questions into the signs search engines understand. */

export interface Query {
  words: string;
  exact: string;
  any: string;
  not: string;
  site: string;
  type: string;
  title: string;
  address: string;
  after: string;
  before: string;
}

export const EMPTY: Query = { words: "", exact: "", any: "", not: "", site: "", type: "", title: "", address: "", after: "", before: "" };

/** Words apart, with what stands in quotes kept together. */
const parts = (s: string) => s.match(/"[^"]*"|[^\s,;،]+/g)?.filter((x) => x !== '""') ?? [];
const quoted = (s: string) => (/\s/.test(s) && !s.startsWith('"') ? `"${s}"` : s);
const clean = (s: string) => s.replaceAll('"', "").trim();
const host = (s: string) => s.replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "");
const either = (list: string[]) => (list.length > 1 ? `(${list.join(" OR ")})` : list[0]);

/** DuckDuckGo and Bing have no search by date; the dates are left out there. */
export function build(q: Query, dates = true): string {
  const sites = parts(q.site).map((x) => (x.startsWith("-") ? `-site:${host(x.slice(1))}` : `site:${host(x)}`));
  const only = sites.filter((x) => !x.startsWith("-"));
  return [
    q.words.trim(),
    clean(q.exact) && `"${clean(q.exact)}"`,
    parts(q.any).length && either(parts(q.any)),
    ...parts(q.not).map((x) => `-${x.replace(/^-/, "")}`),
    only.length && either(only),
    ...sites.filter((x) => x.startsWith("-")),
    q.type && either(q.type.split(",").map((x) => `filetype:${x}`)),
    clean(q.title) && `intitle:${quoted(clean(q.title))}`,
    clean(q.address) && `inurl:${quoted(clean(q.address))}`,
    dates && q.after && `after:${q.after}`,
    dates && q.before && `before:${q.before}`,
  ].filter(Boolean).join(" ");
}

export const ENGINES: [name: string, url: string, dates: boolean][] = [
  ["Google", "https://www.google.com/search?q=", true],
  ["Bing", "https://www.bing.com/search?q=", false],
  ["DuckDuckGo", "https://duckduckgo.com/?q=", false],
  ["Yandex", "https://yandex.com/search/?text=", false],
];
