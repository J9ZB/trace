import {
  AudioWaveform,
  CircleHelp,
  Earth,
  Clock,
  FileText,
  FolderInput,
  Globe,
  House,
  Images,
  type LucideIcon,
  Lightbulb,
  MapPin,
  Mountain,
  Network,
  ScanSearch,
  ScrollText,
  Settings,
  Sun,
  UserRound,
  ChartColumn,
} from "lucide-react";

/** Phase that is currently built. Bump at the end of every phase. */
export const BUILT_PHASE = 11;

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  /** phase in which the screen becomes usable */
  phase: number;
  needsCase: boolean;
  description: string;
}

export const NAV: NavItem[] = [
  { path: "/cases", label: "Home", icon: House, phase: 0, needsCase: false, description: "Start here: files, links, places and projects" },
  { path: "/collect", label: "Collect", icon: FolderInput, phase: 0, needsCase: true, description: "Import files, platform exports, page captures and manual posts" },
  { path: "/library", label: "Library", icon: Images, phase: 1, needsCase: true, description: "Everything you put in, with filters" },
  { path: "/analysis", label: "Analysis", icon: ChartColumn, phase: 1, needsCase: true, description: "Metadata dashboard, duplicates, GPS" },
  { path: "/texts", label: "Texts", icon: FileText, phase: 5, needsCase: true, description: "OCR and post text search" },
  { path: "/objects", label: "Objects", icon: ScanSearch, phase: 5, needsCase: true, description: "Object detection browser" },
  { path: "/board", label: "Board", icon: Network, phase: 6, needsCase: true, description: "People, posts, photos and maps on one wall" },
  { path: "/timeline", label: "Timeline", icon: Clock, phase: 3, needsCase: true, description: "Capture, post and external-event timeline" },
  { path: "/audio", label: "Audio Lab", icon: AudioWaveform, phase: 7, needsCase: true, description: "Spectrogram and ENF analysis" },
  { path: "/terrain", label: "Terrain", icon: Mountain, phase: 8, needsCase: true, description: "Horizon, 3D ground and skyline comparison" },
  { path: "/landmark", label: "Landmark", icon: MapPin, phase: 9, needsCase: true, description: "Satellite map with pins, photos and measurements" },
  { path: "/browser", label: "Browser", icon: Globe, phase: 9, needsCase: true, description: "Browse, highlight and record web pages" },
  { path: "/sun", label: "Sun", icon: Sun, phase: 9, needsCase: true, description: "Time, date and place from sun and shadow" },
  { path: "/where", label: "Where", icon: Earth, phase: 11, needsCase: true, description: "Countries from clues, things that stand together, and the sky of a day" },
  { path: "/practice", label: "Practice", icon: Lightbulb, phase: 9, needsCase: true, description: "Work through OSINT exercises and check yourself" },
  { path: "/session", label: "Session", icon: UserRound, phase: 0, needsCase: true, description: "Your details, the accounts you look at, and work sessions" },
  { path: "/settings", label: "Settings", icon: Settings, phase: 0, needsCase: false, description: "Your defaults, helper programs and folders" },
  { path: "/help", label: "Help", icon: CircleHelp, phase: 10, needsCase: false, description: "What every screen does and how to use it" },
  { path: "/log", label: "Log", icon: ScrollText, phase: 0, needsCase: true, description: "Audit log, chain verification, export" },
];

/** Number keys 1 to 9 open the first nine screens that are built, in menu order. */
export const DIGIT_NAV: NavItem[] = NAV.filter((n) => n.phase <= BUILT_PHASE).slice(0, 9);

export function digitFor(path: string): string | null {
  const i = DIGIT_NAV.findIndex((n) => n.path === path);
  return i < 0 ? null : String(i + 1);
}

/** In production builds, screens from future phases are hidden entirely. */
export function visibleNav(): NavItem[] {
  return import.meta.env.DEV ? NAV : NAV.filter((n) => n.phase <= BUILT_PHASE);
}
