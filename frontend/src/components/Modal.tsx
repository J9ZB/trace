import { createContext, useContext, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { tr } from "@/lib/i18n";

/** A dialog opened from a dialog above the viewer has to be above it as well. */
const Above = createContext(false);

export function Modal({ title, onClose, children, width = 560, top: asked = false }: { title: string; onClose: () => void; children: ReactNode; width?: number; /** above the floating viewer */ top?: boolean }) {
  const inside = useContext(Above);
  const top = asked || inside;
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={`fixed inset-0 bg-black/60 ${top ? "z-[70]" : "z-40"}`} />
        <Dialog.Content style={{ width: `min(${width}px, 92vw)` }} className={`fixed top-1/2 left-1/2 max-h-[90vh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-line-strong bg-panel p-5 shadow-2xl ${top ? "z-[71]" : "z-50"}`} aria-describedby={undefined}>
          <div className="mb-4 flex items-center">
            <Dialog.Title className="flex-1 title text-[26px]">{title}</Dialog.Title>
            <Dialog.Close className="text-faint hover:text-fg" aria-label={tr("Close")}><X className="h-4 w-4" /></Dialog.Close>
          </div>
          <Above.Provider value={top}>{children}</Above.Provider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
