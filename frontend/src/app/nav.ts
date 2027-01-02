import { AudioWaveform, ChartColumn, CircleHelp, Clock, Earth, FileText, FolderInput, FolderOpen, Globe, House, Images, type LucideIcon, Lightbulb, MapPin, Mountain, Network, ScanSearch, ScrollText, Search, Settings, Sun } from "lucide-react";
import { tr } from "@/lib/i18n";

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
  { title: "", items: [{ path: "/cases", label: tr("Home"), icon: House, description: tr("Add files, open links, find places") }] },
  {
    title: tr("Files"),
    items: [
      { path: "/collect", label: tr("Import"), icon: FolderInput, description: tr("Add files, a social media export, a web page or a post") },
      { path: "/library", label: tr("Library"), icon: Images, description: tr("All your files, posts and saved pages") },
    ],
  },
  {
    title: tr("Inspect"),
    items: [
      { path: "/analysis", label: tr("Metadata"), icon: ChartColumn, description: tr("Camera, date, location and duplicates of all your files") },
      { path: "/texts", label: tr("Text search"), icon: FileText, description: tr("Search the text in pictures, videos, posts and pages") },
      { path: "/objects", label: tr("Objects"), icon: ScanSearch, description: tr("Cars, people and other things found in your pictures") },
      { path: "/audio", label: tr("Audio"), icon: AudioWaveform, description: tr("Spectrogram, filters and mains hum") },
    ],
  },
  {
    title: tr("Location"),
    items: [
      { path: "/landmark", label: tr("Map"), icon: MapPin, description: tr("Satellite map with pins, photos and measurements") },
      { path: "/where", label: tr("Find location"), icon: Earth, description: tr("Find the country, nearby places and past weather") },
      { path: "/terrain", label: tr("Terrain"), icon: Mountain, description: tr("Hills and skylines in 3D, compared with your photo") },
      { path: "/sun", label: tr("Sun and shadow"), icon: Sun, description: tr("Find the time, date or place from a shadow") },
    ],
  },
  {
    title: tr("Work"),
    items: [
      { path: "/lookup", label: tr("Look up"), icon: Search, description: tr("Email, username, website, phone, plane, ship and more") },
      { path: "/board", label: tr("Board"), icon: Network, description: tr("Connect people, posts, photos and maps") },
      { path: "/timeline", label: tr("Timeline"), icon: Clock, description: tr("Photos, posts and events in order of time") },
      { path: "/browser", label: tr("Browser"), icon: Globe, description: tr("Browse the web, highlight text and save pages") },
      { path: "/practice", label: tr("Practice"), icon: Lightbulb, description: tr("Solve OSINT exercises and check your answers") },
    ],
  },
  {
    title: tr("Trace"),
    items: [
      { path: "/session", label: tr("Project"), icon: FolderOpen, description: tr("Project details, accounts and work sessions") },
      { path: "/log", label: tr("Activity log"), icon: ScrollText, description: tr("Everything that was done in this project") },
      { path: "/settings", label: tr("Settings"), icon: Settings, description: tr("Language, defaults, folders and helper programs") },
      { path: "/help", label: tr("Help"), icon: CircleHelp, description: tr("How to use every screen") },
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
