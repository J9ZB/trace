import { Building2, Camera, Car, Eye, Flag, House, MapPin, Star, Trees, TriangleAlert, type LucideIcon } from "lucide-react";
import type { LonLat } from "@/lib/geo";
import { tr } from "@/lib/i18n";

export type Tool = "pan" | "pin" | "distance" | "area" | "link";
export type ShapeKind = "distance" | "area" | "link";
export type Sel = { type: "pin" | "shape"; id: number };

export interface MapInfo {
  id: number;
  name: string;
  created_at: string;
  pins: number;
  shapes: number;
}

export interface Pin {
  id: number;
  lat: number;
  lon: number;
  label: string;
  note: string;
  colour: string;
  icon: string;
  evidence_id: number | null;
  evidence_name: string | null;
  frame: number | null;
  crop: number[] | null;
  how: string;
  created_at: string;
}

export interface Measure {
  segments: { m: number; bearing_deg: number | null }[];
  total_m: number;
  area_m2?: number;
  warning?: string;
  method: string;
  /** when the time it took is known */
  speed?: { seconds: number; m_s: number; km_h: number; mph: number; knots: number };
}

export interface Shape {
  id: number;
  kind: ShapeKind;
  label: string;
  colour: string;
  pin_a: number | null;
  pin_b: number | null;
  points: LonLat[];
  duration_s: number | null;
  measure: Measure;
}

export interface Project {
  id: number;
  name: string;
  pins: Pin[];
  shapes: Shape[];
}

/** A place that is shown but not saved yet. */
export interface Found {
  lat: number;
  lon: number;
  kind: string;
  how: string;
  name: string;
  heading?: number | null;
  size_m?: number | null;
  /** picture to put on the pin */
  evidence?: { id: number; frame: number | null };
}

export interface Exported {
  name: string;
  sha256: string;
  size: number;
  url: string;
}

export interface Layers {
  places: boolean;
  roads: boolean;
  names: boolean;
  lengths: boolean;
  photos: boolean;
  files: boolean;
  viewpoints: boolean;
}

export const ICONS: Record<string, { icon: LucideIcon; label: string }> = {
  pin: { icon: MapPin, label: tr("Place") },
  camera: { icon: Camera, label: tr("Camera position") },
  eye: { icon: Eye, label: tr("Seen in the picture") },
  flag: { icon: Flag, label: tr("Flag") },
  home: { icon: House, label: tr("Home") },
  building: { icon: Building2, label: tr("Building") },
  car: { icon: Car, label: tr("Vehicle") },
  tree: { icon: Trees, label: tr("Trees") },
  star: { icon: Star, label: tr("Star") },
  alert: { icon: TriangleAlert, label: tr("Warning") },
};

export const COLOURS = ["#2dd4bf", "#ffa047", "#f2d94e", "#ff7585", "#93a5ff", "#5fd68b", "#f28ad0", "#f4f4f4"];

export const KIND_NAME: Record<ShapeKind, string> = { distance: tr("Distance"), area: tr("Area"), link: tr("Link") };

export const pinTitle = (p: Pin) => p.label || p.evidence_name || tr("Pin {0}", p.id);
export const photoUrl = (p: Pin, size: number) => `/api/landmark/pins/${p.id}/photo?size=${size}&v=${p.evidence_id}-${p.frame ?? ""}-${(p.crop ?? []).join("_")}`;

export function shapeTitle(s: Shape, pins: Pin[]): string {
  if (s.label) return s.label;
  if (s.kind !== "link") return `${KIND_NAME[s.kind]} ${s.id}`;
  const name = (id: number | null) => {
    const p = pins.find((x) => x.id === id);
    return p ? pinTitle(p) : "?";
  };
  return tr("{0} to {1}", name(s.pin_a), name(s.pin_b));
}
