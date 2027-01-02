import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Box, GalleryHorizontal, Images, Loader2, QrCode, Satellite, ScanSearch, Sun } from "lucide-react";
import { get, type EvidenceDetail } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { OWN_WINDOW } from "@/lib/ownWindow";
import { toast, useUi } from "@/lib/stores";
import { tr } from "@/lib/i18n";

interface Props {
  id: number;
  /** frame of a video; null for a picture */
  frame: number | null;
  disabled?: boolean;
}

/** Takes the file to the map: to its own coordinates if it has some, otherwise it is placed by hand. */
export function LandmarkButton({ id, frame, disabled }: Props) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const { evidence: ev, metadata: md } = await get<EvidenceDetail>(`/api/evidence/${id}/detail`);
      const q = new URLSearchParams({ evidence: String(id), label: ev.original_name });
      if (frame !== null) q.set("frame", String(frame));
      if (md?.gps_lat != null && md.gps_lon != null) {
        q.set("lat", String(md.gps_lat));
        q.set("lon", String(md.gps_lon));
        q.set("how", `Location stored in ${ev.original_name}${md.gps_source ? ` (${md.gps_source})` : ""}`);
      }
      const ui = useUi.getState();
      ui.closeViewer();
      ui.setOpenEvidence(null);
      navigate(`/landmark?${OWN_WINDOW ? "window=1&" : ""}${q}`);
    } catch (e) {
      toast.error(tr("Could not open the map"), errorMessage(e));
    }
    setBusy(false);
  };
  return (
    <button className="btn btn-sm" onClick={() => void run()} disabled={busy || disabled} title={tr("Put this on the map")}>
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Satellite className="h-3.5 w-3.5" />}{tr(" Map")}
    </button>
  );
}

/** To the Sun page with this picture, where its shadows are marked. */
export function SunButton({ id, frame, disabled }: Props) {
  const navigate = useNavigate();
  const go = () => {
    const ui = useUi.getState();
    ui.closeViewer();
    ui.setOpenEvidence(null);
    navigate(`/sun?evidence=${id}${frame !== null ? `&frame=${frame}` : ""}`);
  };
  return (
    <button className="btn btn-sm" onClick={go} disabled={disabled} title={tr("Read the time, the date or the place from its shadows")}>
      <Sun className="h-3.5 w-3.5" />{tr(" Sun and shadow")}
    </button>
  );
}

export function ReverseButton({ id, frame, disabled }: Props) {
  const setReverse = useUi((s) => s.setReverse);
  return (
    <button className="btn btn-sm" onClick={() => setReverse({ id, frame })} disabled={disabled} title={tr("Search the web for this picture")}>
      <ScanSearch className="h-3.5 w-3.5" />{tr(" Reverse search")}
    </button>
  );
}

export function CodesButton({ id, frame, disabled }: Props) {
  const navigate = useNavigate();
  const go = () => {
    const ui = useUi.getState();
    ui.closeViewer();
    ui.setOpenEvidence(null);
    navigate(`/lookup?${new URLSearchParams({ tab: "tools", tool: "codes", evidence: String(id), ...(frame !== null ? { frame: String(frame) } : {}) })}`);
  };
  return (
    <button className="btn btn-sm" onClick={go} disabled={disabled} title={tr("Read a QR code or barcode in this picture")}>
      <QrCode className="h-3.5 w-3.5" />{tr(" Read code")}
    </button>
  );
}

export function CompareButton({ id, frame, disabled }: Props) {
  const setCompare = useUi((s) => s.setCompare);
  return (
    <button className="btn btn-sm" onClick={() => setCompare({ a: { id, frame }, b: null })} disabled={disabled} title={tr("Compare with another picture")}>
      <Images className="h-3.5 w-3.5" />{tr(" Compare")}
    </button>
  );
}

export function Make3dButton({ id, frame, disabled }: Props) {
  const setMaker = useUi((s) => s.setMaker);
  return (
    <button className="btn btn-sm" onClick={() => setMaker({ id, frame })} disabled={disabled} title={tr("Make a 3D model of something in this picture")}>
      <Box className="h-3.5 w-3.5" />{tr(" Make 3D")}
    </button>
  );
}

/** Several pictures, or the frames of a turning camera, joined into one. */
export function WideButton({ id, disabled }: Omit<Props, "frame">) {
  const setWide = useUi((s) => s.setWide);
  return (
    <button className="btn btn-sm" onClick={() => setWide(id)} disabled={disabled} title={tr("Join overlapping pictures, or the frames of a turning camera")}>
      <GalleryHorizontal className="h-3.5 w-3.5" />{tr(" Wide picture")}
    </button>
  );
}
