import { language, tr, type Language } from "@/lib/i18n";

const files = import.meta.glob<string>("./pages/*.md", { query: "?raw", import: "default", eager: true });

/** All help pages in reading order. The file name is the name of the page. */
const GROUPS: { title: string; pages: [string, string][] }[] = [
  { title: tr("First steps"), pages: [["start", tr("Start here")], ["home", tr("Home and projects")], ["collect", tr("Import")], ["pinned", tr("Pinned and reports")], ["privacy", tr("What stays on your PC")]] },
  { title: tr("Files"), pages: [["library", tr("Library")], ["viewer", tr("Viewer")], ["compare", tr("Compare two pictures")], ["models", tr("3D models")], ["analysis", tr("Metadata")], ["texts", tr("Text search")], ["objects", tr("Objects")], ["audio", tr("Audio")]] },
  { title: tr("Location and time"), pages: [["landmark", tr("Map")], ["terrain", tr("Terrain")], ["sun", tr("Sun and shadow")], ["where", tr("Find location")], ["timeline", tr("Timeline")]] },
  { title: tr("Work"), pages: [["lookup", tr("Look up")], ["board", tr("Board")], ["browser", tr("Browser")], ["practice", tr("Practice")], ["session", tr("Project")], ["log", tr("Activity log")], ["settings", tr("Settings")]] },
];

/** The text of a page. */
export const pageText = (id: string, lang: Language) => files[`./pages/${id}${lang === "ar" ? ".ar" : ""}.md`] ?? "";

export interface HelpEntry { id: string; title: string; text: string }

export const HELP = GROUPS.map((g) => ({ title: g.title, pages: g.pages.map(([id, title]): HelpEntry => ({ id, title, text: pageText(id, language) })) }));
export const ALL_PAGES = HELP.flatMap((g) => g.pages);
export const FILES = Object.keys(files).map((f) => f.slice("./pages/".length, -".md".length));

/** The help page of a screen. */
export function pageFor(path: string): string {
  const id = path.split("/")[1];
  return id === "cases" ? "home" : ALL_PAGES.some((p) => p.id === id) ? id : "start";
}

export function searchHelp(q: string): HelpEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (p: HelpEntry, w: string) => p.title.toLowerCase().includes(w) || p.text.toLowerCase().includes(w);
  const inTitle = (p: HelpEntry) => words.filter((w) => p.title.toLowerCase().includes(w)).length;
  return ALL_PAGES.filter((p) => words.every((w) => hit(p, w))).sort((a, b) => inTitle(b) - inTitle(a));
}
