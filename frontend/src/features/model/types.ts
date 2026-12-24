export interface MakerStatus {
  ready: boolean;
  problem: string;
  /** other programs hold the graphics card */
  busy: string;
  maker: string;
  note: string;
}

export interface ModelInfo {
  id: number;
  name: string;
  size: number;
  sha256: string;
  mime: string;
  has_thumb: boolean;
  /** null for a file that came from outside */
  made: { from_id: number; from_name: string; from_kind: string; frame: number | null; crop: number[] | null; maker: string; detail: string; colours: boolean } | null;
  source_exists: boolean;
}

export interface MadeModel {
  id: number;
  name: string;
  source_id: number;
  note: string;
  seconds: number | null;
  colours: boolean;
}
