const files = import.meta.glob<string>("./pages/*.md", { query: "?raw", import: "default", eager: true });

/** All help pages in reading order. The file name is the name of the page. */
const GROUPS: { title: string; pages: [string, string][] }[] = [
  { title: "First steps", pages: [["start", "Start here"], ["home", "Home and projects"], ["collect", "Import"], ["pinned", "Pinned and reports"], ["privacy", "What stays on your PC"]] },
  { title: "Files", pages: [["library", "Library"], ["viewer", "Viewer"], ["compare", "Compare two pictures"], ["models", "3D models"], ["analysis", "Metadata"], ["texts", "Text search"], ["objects", "Objects"], ["audio", "Audio"]] },
  { title: "Location and time", pages: [["landmark", "Map"], ["terrain", "Terrain"], ["sun", "Sun and shadow"], ["where", "Find location"], ["timeline", "Timeline"]] },
  { title: "Work", pages: [["board", "Board"], ["browser", "Browser"], ["practice", "Practice"], ["session", "Project"], ["log", "Activity log"], ["settings", "Settings"]] },
];

export interface HelpEntry { id: string; title: string; text: string }

export const HELP = GROUPS.map((g) => ({ title: g.title, pages: g.pages.map(([id, title]): HelpEntry => ({ id, title, text: files[`./pages/${id}.md`] ?? "" })) }));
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
