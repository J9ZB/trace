import { useRef, useState, type PointerEvent } from "react";
import { Loading } from "./ui";
import { tr } from "@/lib/i18n";

export type Crop = [number, number, number, number];

/** A picture on which a part can be marked by dragging. The part is given as fractions of the picture. */
export function CropBox({ src, crop, onChange, className = "max-h-[44vh]" }: { src: string; crop: Crop | null; onChange: (c: Crop | null) => void; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<[number, number] | null>(null);
  const [drag, setDrag] = useState<Crop | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const at = (e: PointerEvent): [number, number] => {
    const r = box.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  const shown = drag ?? crop;
  const end = () => {
    start.current = null;
    // a click without a drag changes nothing
    if (drag && drag[2] >= 0.01 && drag[3] >= 0.01) onChange(drag);
    setDrag(null);
  };
  return (
    <div className="flex justify-center rounded-md bg-well p-2">
      {state === "loading" && <Loading label={tr("Loading the picture")} />}
      {state === "failed" && <p className="p-6 text-sm text-danger" role="alert">{tr("This picture cannot be shown. The file may be damaged or in a format Trace cannot read.")}</p>}
      <div dir="ltr"
        ref={box}
        data-testid="crop-box"
        className={`relative touch-none overflow-hidden select-none ${state === "ready" ? "cursor-crosshair" : "hidden"}`}
        onPointerDown={(e) => {
          if (e.button) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = at(e);
        }}
        onPointerMove={(e) => {
          if (!start.current) return;
          const [x, y] = at(e);
          const [a, b] = start.current;
          setDrag([Math.min(a, x), Math.min(b, y), Math.abs(x - a), Math.abs(y - b)]);
        }}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <img src={src} alt={tr("The picture. Drag over it to mark a part.")} draggable={false} className={`block w-auto max-w-full ${className}`} onLoad={() => setState("ready")} onError={() => setState("failed")} />
        {shown && <div className="pointer-events-none absolute border-2 border-fg" style={{ left: `${shown[0] * 100}%`, top: `${shown[1] * 100}%`, width: `${shown[2] * 100}%`, height: `${shown[3] * 100}%`, boxShadow: "0 0 0 9999px rgb(0 0 0 / 0.6)" }} />}
      </div>
    </div>
  );
}
