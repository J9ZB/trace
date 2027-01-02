import { tr } from "@/lib/i18n";

export interface Fact {
  label: string;
  text?: string;
  say?: string;
  url?: string;
  /** this can be looked up next */
  look?: string;
  target?: string;
  lat?: number;
  lon?: number;
  country?: string;
  picture?: string;
  warn?: boolean;
}

export interface SourceInfo {
  id: string;
  service: string;
  host: string;
  about: string;
  /** what goes out to this service */
  sends: string;
  on: boolean;
  /** the website itself is opened, so its owner can see it */
  touches: boolean;
  licence: string;
}

export interface Guess {
  kind: string;
  target: string;
  problem: string;
  facts: Fact[];
  sources: SourceInfo[];
  variants: string[];
}

export type AnswerStatus = "waiting" | "asking" | "found" | "nothing" | "failed" | "skipped";

export interface Answer {
  id: string;
  service: string;
  host: string;
  status: AnswerStatus;
  url: string;
  problem?: string;
  time?: string;
  sha256?: string;
  facts?: Fact[];
  files?: { file: string; url: string; sha256: string; size: number; cut: boolean }[];
}

export interface Page { name: string; category: string; url: string }

export interface UsernameAnswer {
  status: AnswerStatus;
  done: number;
  asked: number;
  found: Page[];
  unsure: Page[];
  no?: number;
  blocked?: number;
  left_out?: number;
  problem?: string;
}

export interface LookUp {
  id: number;
  kind: string;
  target: string;
  status: "running" | "done" | "stopped";
  created_at: string;
  job: string | null;
  problem: string;
  local: Fact[];
  sources: Answer[];
  username?: UsernameAnswer;
}

export interface LookUpRow {
  id: number;
  kind: string;
  target: string;
  status: LookUp["status"];
  created_at: string;
  answers: number;
  asked: number;
  pages: number;
}

export const KIND_NAME: Record<string, string> = {
  email: tr("Email address"),
  username: tr("Username"),
  domain: tr("Website"),
  link: tr("Link"),
  ip: tr("IP address"),
  phone: tr("Phone number"),
  name: tr("Person or company"),
  aircraft: tr("Aircraft"),
  ship: tr("Ship"),
  vin: tr("Car number (VIN)"),
  iban: tr("Bank account (IBAN)"),
  vat: tr("EU VAT number"),
  wallet: tr("Crypto wallet"),
  hash: tr("File hash"),
  place: tr("Position"),
  mac: tr("MAC address"),
  cve: tr("Security hole (CVE)"),
};

/** What can be found out about each kind, with something to type. */
export const KIND_HINT: [kind: string, says: string, example: string][] = [
  ["email", tr("Data leaks, Gravatar, GitHub, keys and mail servers"), "name@example.com"],
  ["username", tr("Which of 550 websites have a page with this name"), "@name"],
  ["domain", tr("Owner, age, subdomains, leaks, contact pages and old copies"), "example.com"],
  ["phone", tr("Country, network, kind of line and time there"), "+973 1700 0000"],
  ["ip", tr("Location, provider, open ports and known security holes"), "8.8.8.8"],
  ["name", tr("Company registers, Wikidata and researchers"), "Maersk"],
  ["link", tr("Exact time of a post, tracking parts and old copies"), "https://x.com/…/status/…"],
  ["aircraft", tr("Owner, type and position right now"), "A9C-FG"],
  ["ship", tr("Flag, name, build year and position in the Baltic"), "IMO 9074729"],
  ["vin", tr("Maker, model, year and factory"), "1HGCM82633A004352"],
  ["wallet", tr("Balance and payments of Bitcoin, Ethereum and others"), "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"],
  ["place", tr("Photos others took there, in every form of coordinates"), "48.8584, 2.2945"],
  ["hash", tr("Whether a file is known, and as what"), "d41d8cd98f00b204e9800998ecf8427e"],
  ["iban", tr("Bank, country and whether the number is right"), "GB82 WEST 1234 5698 7654 32"],
  ["vat", tr("Company name and address"), "IE6388047V"],
  ["mac", tr("Maker of the device"), "00:1A:11:33:44:55"],
  ["cve", tr("What the hole is and how bad"), "CVE-2021-44228"],
];

