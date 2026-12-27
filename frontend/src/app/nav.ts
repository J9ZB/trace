import { AudioWaveform, ChartColumn, CircleHelp, Clock, Earth, FileText, FolderInput, FolderOpen, Globe, House, Images, type LucideIcon, Lightbulb, MapPin, Mountain, Network, ScanSearch, ScrollText, Settings, Sun } from "lucide-react";

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  description: string;
}

export interface NavGroup {
  /** heading above the items; the first group has none */
  title: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  { title: "", items: [{ path: "/cases", label: "Home", icon: House, description: "Add files, open links, find places" }] },
  {
    title: "Files",
    items: [
      { path: "/collect", label: "Import", icon: FolderInput, description: "Add files, a social media export, a web page or a post" },
      { path: "/library", label: "Library", icon: Images, description: "All your files, posts and saved pages" },
    ],
  },
  {
    title: "Inspect",
    items: [
      { path: "/analysis", label: "Metadata", icon: ChartColumn, description: "Camera, date, location and duplicates of all your files" },
      { path: "/texts", label: "Text search", icon: FileText, description: "Search the text in pictures, videos, posts and pages" },
      { path: "/objects", label: "Objects", icon: ScanSearch, description: "Cars, people and other things found in your pictures" },
      { path: "/audio", label: "Audio", icon: AudioWaveform, description: "Spectrogram, filters and mains hum" },
    ],
  },
  {
    title: "Location",
    items: [
      { path: "/landmark", label: "Map", icon: MapPin, description: "Satellite map with pins, photos and measurements" },
      { path: "/where", label: "Find location", icon: Earth, description: "Find the country, nearby places and past weather" },
      { path: "/terrain", label: "Terrain", icon: Mountain, description: "Hills and skylines in 3D, compared with your photo" },
      { path: "/sun", label: "Sun and shadow", icon: Sun, description: "Find the time, date or place from a shadow" },
    ],
  },
  {
    title: "Work",
    items: [
      { path: "/board", label: "Board", icon: Network, description: "Connect people, posts, photos and maps" },
      { path: "/timeline", label: "Timeline", icon: Clock, description: "Photos, posts and events in order of time" },
      { path: "/browser", label: "Browser", icon: Globe, description: "Browse the web, highlight text and save pages" },
      { path: "/practice", label: "Practice", icon: Lightbulb, description: "Solve OSINT exercises and check your answers" },
    ],
  },
  {
    title: "Trace",
    items: [
      { path: "/session", label: "Project", icon: FolderOpen, description: "Project details, accounts and work sessions" },
      { path: "/log", label: "Activity log", icon: ScrollText, description: "Everything that was done in this project" },
      { path: "/settings", label: "Settings", icon: Settings, description: "Language, defaults, folders and helper programs" },
      { path: "/help", label: "Help", icon: CircleHelp, description: "How to use every screen" },
    ],
  },
];

export const NAV: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/** Number keys 1 to 9 open the first nine screens, in menu order. */
export const DIGIT_NAV: NavItem[] = NAV.slice(0, 9);

export function digitFor(path: string): string | null {
  const i = DIGIT_NAV.findIndex((n) => n.path === path);
  return i < 0 ? null : String(i + 1);
}
