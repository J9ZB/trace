import { useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";

interface Geo {
  x: number;
  y: number;
  w: number;
  h: number;
}

function first(): Geo {
  const w = Math.min(1500, Math.round(window.innerWidth * 0.9));
  const h = Math.min(980, Math.round(window.innerHeight * 0.88));
  return { x: Math.round((window.innerWidth - w) / 2), y: Math.round((window.innerHeight - h) / 2), w, h };
}

/** React also hands on events from a dialog that was opened by a button in the title bar. Those are not for the window. */
const inside = (e: MouseEvent) => e.currentTarget.contains(e.target as Node);

/** A floating window: moved by its title bar, resized from the corner, maximised with a double click. */
export function useWindowGeometry() {
  const [geo, setGeo] = useState<Geo>(first);
  const [maxed, setMaxed] = useState(false);
  const drag = useRef<{ kind: "move" | "resize"; sx: number; sy: number; g: Geo } | null>(null);

  const down = (kind: "move" | "resize") => (e: PointerEvent) => {
    if (maxed || e.button !== 0 || !inside(e)) return;
    if (kind === "move" && (e.target as HTMLElement).closest("button,select,input,a")) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { kind, sx: e.clientX, sy: e.clientY, g: geo };
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (d.kind === "move") setGeo({ ...d.g, x: Math.min(window.innerWidth - 120, Math.max(-d.g.w + 160, d.g.x + dx)), y: Math.min(window.innerHeight - 40, Math.max(0, d.g.y + dy)) });
    else setGeo({ ...d.g, w: Math.max(640, d.g.w + dx), h: Math.max(420, d.g.h + dy) });
  };
  const onPointerUp = () => void (drag.current = null);
  const toggleMax = () => setMaxed((m) => !m);
  const onDoubleClick = (e: MouseEvent) => { if (inside(e)) toggleMax(); };
  const style: CSSProperties = maxed ? { left: 0, top: 0, width: "100vw", height: "100vh" } : { left: geo.x, top: geo.y, width: geo.w, height: geo.h };

  return {
    maxed,
    toggleMax,
    frame: { style, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
    titleBar: { onPointerDown: down("move"), onDoubleClick },
    corner: { onPointerDown: down("resize") },
  };
}
