import { useState } from "react";
import { Lightbulb } from "lucide-react";
import { SendClue } from "./SendClue";
import type { ClueValues } from "./types";
import { tr } from "@/lib/i18n";

/** Takes what a screen shows into a question of an exercise. */
export function ClueButton({ start, disabled, small, top }: { start: Partial<ClueValues>; disabled?: boolean; /** only the symbol */ small?: boolean; /** above the floating viewer */ top?: boolean }) {
  // what is on the screen when the button is pressed; a video may run on behind the form
  const [open, setOpen] = useState<Partial<ClueValues> | null>(null);
  const label = tr("Use as a clue in an exercise");
  return (
    <>
      <button className={`btn btn-sm ${small ? "btn-ghost" : ""}`} disabled={disabled} onClick={() => setOpen(start)} title={label} aria-label={label} data-testid="clue-button">
        <Lightbulb className="h-3.5 w-3.5" />{!small && tr(" Use as a clue")}
      </button>
      {open && <SendClue start={open} onClose={() => setOpen(null)} top={top} />}
    </>
  );
}
