import { DIGIT_NAV } from "@/app/nav";
import { useUi } from "@/lib/stores";
import { Modal } from "./Modal";
import { tr } from "@/lib/i18n";

const GROUPS: { title: string; keys: [string[], string][] }[] = [
  { title: tr("Anywhere"), keys: [[[tr("Ctrl"), "K"], tr("Find a command, screen or project")], [[tr("Ctrl"), "V"], tr("Add a copied picture or file")], [["?"], tr("Show this list")], [[tr("Esc")], tr("Close what is open")]] },
  { title: tr("Viewer"), keys: [[["+"], tr("Zoom in")], [["-"], tr("Zoom out")], [["0"], tr("Fit to window")], [["←"], tr("Previous video frame (Shift: 10)")], [["→"], tr("Next video frame (Shift: 10)")], [[tr("Space")], tr("Play or pause video")]] },
  { title: tr("Board"), keys: [[[tr("Ctrl"), "Z"], tr("Undo")], [[tr("Ctrl"), "Y"], tr("Redo")], [[tr("Ctrl"), "A"], tr("Select all cards")], [[tr("Ctrl"), "C"], tr("Copy")], [[tr("Ctrl"), "V"], tr("Paste")], [[tr("Ctrl"), "D"], tr("Duplicate")], [[tr("Ctrl"), "G"], tr("Group cards")], [["Delete"], tr("Remove selected")]] },
  { title: tr("Timeline (click it first)"), keys: [[["←"], tr("Move earlier")], [["→"], tr("Move later")], [["+"], tr("Zoom in")], [["-"], tr("Zoom out")]] },
  { title: tr("Landmark"), keys: [[["V"], tr("Move the map")], [["P"], tr("Add a pin")], [["M"], tr("Measure a distance")], [["A"], tr("Measure an area")], [["L"], tr("Link two pins")], [["Enter"], tr("Finish the line or area")], [["Backspace"], tr("Remove the last point")], [[tr("Esc")], tr("Stop drawing or close")]] },
  { title: tr("Audio Lab"), keys: [[[tr("Space")], tr("Play or pause")], [["0"], tr("Show the whole recording")], [["+"], tr("Zoom in")], [["-"], tr("Zoom out")], [["G"], tr("Grid on or off")], [["V"], tr("Select")], [["M"], tr("Measure")], [["L"], tr("Line")], [["F"], tr("Free line")], [["B"], tr("Box")], [["N"], tr("Note")], [["E"], tr("Eraser")], [[tr("Ctrl"), "Z"], tr("Undo")], [[tr("Ctrl"), "Y"], tr("Redo")]] },
];

export function ShortcutsDialog() {
  const open = useUi((s) => s.shortcutsOpen);
  const setOpen = useUi((s) => s.setShortcutsOpen);
  if (!open) return null;
  const screens = { title: tr("Screens"), keys: DIGIT_NAV.map((n, i): [string[], string] => [[String(i + 1)], n.label]) };
  return (
    <Modal title={tr("Keyboard shortcuts")} width={940} onClose={() => setOpen(false)}>
      <div className="gap-8 sm:columns-2 lg:columns-3" data-testid="shortcuts">
        {[screens, ...GROUPS].map((g) => (
          <section key={g.title} className="mb-6 break-inside-avoid">
            <h3 className="mb-1.5 text-[13px] font-semibold">{g.title}</h3>
            <dl>
              {g.keys.map(([keys, what]) => (
                <div key={what} className="flex items-center gap-3 py-1 text-[13px]">
                  <dt className="flex w-[84px] shrink-0 gap-1">
                    {keys.map((k) => <kbd key={k} className="kbd">{k}</kbd>)}
                  </dt>
                  <dd className="text-muted">{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
