import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Pin, PinOff } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { toast } from "@/lib/stores";
import { addPin, refreshPins, usePins, type PinKind } from "./pins";
import { tr } from "@/lib/i18n";

/** Puts a thing in the pinned list, or takes it out again. */
export function PinButton({ kind, id, frame = null, disabled, small }: { kind: PinKind; id: number; frame?: number | null; disabled?: boolean; /** only the symbol */ small?: boolean }) {
  const qc = useQueryClient();
  const { data } = usePins();
  const [busy, setBusy] = useState(false);
  const pin = data?.pins.find((p) => p.kind === kind && p.ref_id === id && p.frame === frame);
  const run = async () => {
    setBusy(true);
    try {
      if (pin) await api(`/api/pins/${pin.id}`, { method: "DELETE" });
      else await addPin(kind, id, frame);
      await refreshPins(qc);
    } catch (e) {
      toast.error(pin ? tr("Could not unpin") : tr("Could not pin"), errorMessage(e));
    }
    setBusy(false);
  };
  const Icon = pin ? PinOff : Pin;
  const label = pin ? tr("Unpin") : tr("Pin");
  return (
    <button className={`btn btn-sm ${small ? "btn-ghost" : ""} ${pin ? "text-accent" : ""}`} onClick={() => void run()} disabled={busy || disabled || !data} aria-pressed={!!pin} aria-label={small ? label : undefined}
      title={pin ? tr("Remove from the pinned list") : frame === null ? tr("Add to the pinned list. Pinned items can go into a report") : tr("Pin this frame of the video")} data-testid="pin">
      <Icon className="h-3.5 w-3.5" /> {!small && label}
    </button>
  );
}
