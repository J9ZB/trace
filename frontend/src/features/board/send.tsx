import { useState } from "react";
import { Loader2, Network } from "lucide-react";
import { errorMessage } from "@/lib/format";
import { useCurrentCase } from "@/lib/queries";
import { toast } from "@/lib/stores";
import type { CardType } from "./model";
import { useBoard } from "./store";
import { tr } from "@/lib/i18n";

export function SendToBoard({ type, refId, data, className = "btn btn-sm", disabled }: { type: CardType; refId: number; data?: Record<string, unknown>; className?: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const { data: kase } = useCurrentCase();
  const run = async () => {
    if (!kase) return;
    setBusy(true);
    try {
      await useBoard.getState().send(kase.path, type, refId, data ?? {});
      toast.success(tr("Added to the board"));
    } catch (e) {
      toast.error(tr("Could not add to the board"), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className={className} onClick={() => void run()} disabled={busy || disabled} title={tr("Put this on the board")} data-testid="send-to-board">
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Network className="h-3.5 w-3.5" />}{tr(" Send to board")}
    </button>
  );
}
