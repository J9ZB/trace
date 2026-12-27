import { tr } from "@/lib/i18n";

export type Kind = "coordinates" | "datetime" | "distance" | "speed" | "height" | "name";
export type Level = "low" | "medium" | "high";
export type Verdict = "right" | "partly" | "wrong";

/** An answer as it is stored. Which fields it has depends on the kind; `text` is always there. */
export interface Value {
  text: string;
  lat?: number;
  lon?: number;
  date?: string | null;
  time?: string | null;
  value?: number;
  unit?: string;
}

export interface Miss {
  error: number;
  unit: "m" | "min" | "%" | "verdict";
  text: string;
  verdict?: Verdict;
}

export type Crop4 = [number, number, number, number];

export interface ClueValues {
  saw: string;
  means: string;
  checked: string;
  source: string;
  confidence: Level;
  evidence_id: number | null;
  frame: number | null;
  crop: Crop4 | null;
}

export interface Clue extends ClueValues {
  id: number;
  evidence_name: string | null;
  /** changed after the answer was locked */
  late: boolean;
}

export type Side = "for" | "against";
export interface Idea {
  id: number;
  text: string;
  status: "open" | "likely" | "rejected";
  reason: string;
  points: { side: Side; text: string }[];
  late: boolean;
}

export interface Task {
  id: number;
  question: string;
  kind: Kind;
  answer: Value | null;
  solution: Value | null;
  result: Miss | null;
  sure: "" | Level;
  lesson: string;
  locked_at: string | null;
  locked_spent_s: number | null;
  solution_at: string | null;
  hints: { text: string; at: string }[];
  clues: Clue[];
  ideas: Idea[];
}

export interface Exercise {
  id: number;
  title: string;
  url: string;
  author: string;
  difficulty: number;
  note: string;
  spent_s: number;
  created_at: string;
  tasks: Task[];
  media: { id: number; name: string; kind: string; sha256: string; has_thumb: boolean }[];
}

export interface Row extends Omit<Exercise, "tasks" | "media"> {
  picture: number | null;
  tasks: number;
  locked: number;
  checked: number;
  kinds: Kind[];
}

export interface Checked extends Miss {
  task: number;
  exercise: number;
  title: string;
  question: string;
  kind: Kind;
  sure: "" | Level;
  at: string;
  hints: number;
  spent_s: number | null;
}

export interface Overview {
  exercises: Row[];
  checked: Checked[];
}

export const KINDS: Record<Kind, string> = { coordinates: tr("Place"), datetime: tr("Date or time"), distance: tr("Distance"), speed: tr("Speed"), height: tr("Height"), name: tr("Name or object") };
export const UNITS: Partial<Record<Kind, string[]>> = { distance: ["m", "km", "mi", "ft", "nmi"], height: ["m", "ft"], speed: ["km/h", "m/s", "mph", "kn"] };
export const LEVELS: Record<Level, string> = { low: tr("Not sure"), medium: tr("Fairly sure"), high: tr("Very sure") };
export const VERDICTS: Record<Verdict, string> = { right: tr("Right"), partly: tr("Partly right"), wrong: tr("Wrong") };
export const LIST_URL = "https://gralhix.com/list-of-osint-exercises/";
