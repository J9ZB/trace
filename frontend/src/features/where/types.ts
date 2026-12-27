import type { Kind } from "./clues";

export interface FoundClue {
  kind: Kind;
  label: string;
  fits: string[];
  count: number;
  from: { kind: "item" | "post" | "note"; id: number; name: string; words: string }[];
}

export interface Spot { thing: string; lat: number; lon: number; name: string; osm: string }
export interface Group extends Spot { near: (Spot & { distance_m: number })[] }
export interface NearResult { groups: Group[]; found: number; asked: string[]; area_km2: number; cut: boolean; data_from: string }

export interface Hour { hour: string; temp: number | null; rain: number | null; cloud: number | null; wind: number | null; wind_from: number | null }
export interface DayWeather { lat: number; lon: number; date: string; zone: string; city: string; hours: Hour[]; summary: string[]; method: string }
export interface FoundDays { zone: string; looked_at: number; asked: number; days: { date: string; fit: number; rain: number; temp: number | null; cloud: number | null; wind: number | null; wind_from: number | null }[] }
export interface Satellite { key: string; name: string; first: string; when: string }

export interface FileMark { kind: string; sure: boolean; title: string; words: string; seen: string }
export interface FileMarks { marks: FileMark[]; tail: { what: string; normal: boolean; size: number; ext: string } | null; preview: boolean; note: string }
