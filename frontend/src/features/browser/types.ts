export interface BrowserTab {
  id: number;
  url: string;
  title: string;
  loading: boolean;
  error: string | null;
  zoom: number;
  recording: boolean;
  http_status: number | null;
}

export interface BrowserState {
  open: boolean;
  active: number | null;
  visible: boolean;
  tabs: BrowserTab[];
}

export interface Highlight {
  id: number;
  url: string;
  title: string;
  text: string;
  before: string;
  after: string;
  note: string;
  sha256: string;
  created_at: string;
  capture_id: number | null;
}

export interface Engine {
  id: string;
  name: string;
  url: string;
  tip: string;
}

/** Adds https:// when it was left out. */
export const fullUrl = (text: string) => {
  const t = text.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
};

/** The address that opens the page at the saved words (Chrome and Edge scroll to them). */
export function urlAtText(h: Highlight): string {
  const words = h.text.trim().split(/\s+/);
  const enc = (s: string) => encodeURIComponent(s).replace(/-/g, "%2D");
  const part = words.length > 12 ? `${enc(words.slice(0, 5).join(" "))},${enc(words.slice(-5).join(" "))}` : enc(words.join(" "));
  return `${h.url.split("#")[0]}#:~:text=${part}`;
}
