import { DIGIT_NAV } from "@/app/nav";
import { useUi } from "@/lib/stores";
import { Modal } from "./Modal";

const GROUPS: { title: string; keys: [string[], string][] }[] = [
  { title: "Anywhere", keys: [[["Ctrl", "K"], "Find a command, screen or project"], [["Ctrl", "V"], "Add a copied picture or file"], [["?"], "Show this list"], [["Esc"], "Close what is open"]] },
  { title: "Viewer", keys: [[["+"], "Zoom in"], [["-"], "Zoom out"], [["0"], "Fit to window"], [["←"], "Previous video frame (Shift: 10)"], [["→"], "Next video frame (Shift: 10)"], [["Space"], "Play or pause video"]] },
  { title: "Board", keys: [[["Ctrl", "Z"], "Undo"], [["Ctrl", "Y"], "Redo"], [["Ctrl", "A"], "Select all cards"], [["Ctrl", "C"], "Copy"], [["Ctrl", "V"], "Paste"], [["Ctrl", "D"], "Duplicate"], [["Ctrl", "G"], "Group cards"], [["Delete"], "Remove selected"]] },
  { title: "Timeline (click it first)", keys: [[["←"], "Move earlier"], [["→"], "Move later"], [["+"], "Zoom in"], [["-"], "Zoom out"]] },
  { title: "Landmark", keys: [[["V"], "Move the map"], [["P"], "Add a pin"], [["M"], "Measure a distance"], [["A"], "Measure an area"], [["L"], "Link two pins"], [["Enter"], "Finish the line or area"], [["Backspace"], "Remove the last point"], [["Esc"], "Stop drawing or close"]] },
  { title: "Audio Lab", keys: [[["Space"], "Play or pause"], [["0"], "Show the whole recording"], [["+"], "Zoom in"], [["-"], "Zoom out"], [["G"], "Grid on or off"], [["V"], "Select"], [["M"], "Measure"], [["L"], "Line"], [["F"], "Free line"], [["B"], "Box"], [["N"], "Note"], [["E"], "Eraser"], [["Ctrl", "Z"], "Undo"], [["Ctrl", "Y"], "Redo"]] },
];

export function ShortcutsDialog() {
  const open = useUi((s) => s.shortcutsOpen);
  const setOpen = useUi((s) => s.setShortcutsOpen);
  if (!open) return null;
  const screens = { title: "Screens", keys: DIGIT_NAV.map((n, i): [string[], string] => [[String(i + 1)], n.label]) };
  return (
    <Modal title="Keyboard shortcuts" width={940} onClose={() => setOpen(false)}>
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
