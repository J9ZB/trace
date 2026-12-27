export interface QualityChoice {
  id: "quick" | "detailed";
  triangles: number;
  /** expected time, with colours and for the bare shape */
  seconds: number;
  seconds_shape: number;
  /** the time comes from models made on this PC before */
  measured: boolean;
  measured_shape: boolean;
  /** other programs hold too much of the graphics card */
  busy: string;
}

export interface MakerStatus {
  ready: boolean;
  problem: string;
  /** an NVIDIA card was found */
  card: boolean;
  maker: string;
  note: string;
  qualities: QualityChoice[];
  triangles: number[];
  /** the download that runs now */
  setup_job: string | null;
  /** bytes that are still missing */
  download: number;
}

export interface ModelInfo {
  id: number;
  name: string;
  size: number;
  sha256: string;
  mime: string;
  has_thumb: boolean;
  /** null for a file that came from outside; models made before 2027 have no quality */
  made: { from_id: number; from_name: string; from_kind: string; frame: number | null; crop: number[] | null; maker: string; quality?: "quick" | "detailed"; colours: boolean; photo_match?: number } | null;
  source_exists: boolean;
}

export interface MadeModel {
  id: number;
  name: string;
  source_id: number;
  seconds: number;
  colours: boolean;
  /** how well the outline of the model fits the photo; 0 when the photo could not be put on it */
  photo_match: number;
}
