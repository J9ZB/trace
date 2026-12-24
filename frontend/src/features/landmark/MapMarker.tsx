import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Marker, type Map as MlMap, type PositionAnchor } from "maplibre-gl";
import type { LonLat } from "@/lib/geo";

interface Props {
  map: MlMap;
  at: LonLat;
  anchor?: PositionAnchor;
  offset?: [number, number];
  /** drawn over markers with a lower number */
  z?: number;
  /** clicks go through to the map */
  inert?: boolean;
  draggable?: boolean;
  /** false: it was not saved, so the marker goes back */
  onMoved?: (p: LonLat) => Promise<boolean>;
  children: ReactNode;
}

/** React content that stays on its place on the map. */
export function MapMarker({ map, at, anchor = "center", offset, z = 0, inert, draggable = false, onMoved, children }: Props) {
  const [el] = useState(() => document.createElement("div"));
  const marker = useRef<Marker | null>(null);
  const [lon, lat] = at;
  const moved = useRef(onMoved);
  moved.current = onMoved;
  const saved = useRef(at);
  saved.current = at;
  const [ox, oy] = offset ?? [0, 0];

  useEffect(() => {
    const m = new Marker({ element: el, anchor, offset: [ox, oy] }).setLngLat([lon, lat]).addTo(map);
    el.removeAttribute("aria-label"); // the content names itself
    m.on("dragend", () => {
      const p = m.getLngLat().wrap();
      void moved.current?.([p.lng, p.lat]).then((ok) => !ok && marker.current?.setLngLat(saved.current));
    });
    marker.current = m;
    return () => {
      m.remove();
      marker.current = null;
    };
    // the position is followed below without building the marker again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, el, anchor, ox, oy]);
  useEffect(() => void marker.current?.setLngLat([lon, lat]), [lon, lat]);
  useEffect(() => void marker.current?.setDraggable(draggable), [draggable, map, anchor, ox, oy]);
  useEffect(() => {
    el.style.zIndex = String(z);
    el.style.pointerEvents = inert ? "none" : "";
  }, [el, z, inert]);

  // a click on a marker is not a click on the map under it
  return createPortal(<div onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>{children}</div>, el);
}
