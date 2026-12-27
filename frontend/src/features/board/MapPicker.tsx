import { useEffect, useRef, useState } from "react";
import { MAP_WORDS } from "@/components/baseMap";
import { useQuery } from "@tanstack/react-query";
import { Map as MlMap, Marker, NavigationControl, type RasterTileSource } from "maplibre-gl";
import { Loader2 } from "lucide-react";
import { STYLE, TILES } from "@/components/GpsMap";
import { Modal } from "@/components/Modal";
import { get, post, type LibraryItem } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { tr } from "@/lib/i18n";

export interface PickedPoint {
  ref_id: number | null;
  data: { lat: number; lon: number; zoom: number; label: string; snapshot: string; tiles: boolean };
}

/** Pick a point, then save a picture of the map around it. The card shows that picture, so it works offline later. */
export default function MapPicker({ onClose, onPick }: { onClose: () => void; onPick: (p: PickedPoint) => void }) {
  // state, not a ref: the dialog puts its content on the page one render later
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const map = useRef<MlMap | null>(null);
  const pin = useRef<Marker | null>(null);
  const failed = useRef(false);
  const gone = useRef(false); // cancelled: a save that is still waiting must not add a card
  useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [label, setLabel] = useState("");
  const [ref, setRef] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const { data: gps } = useQuery({ queryKey: ["board-gps"], queryFn: () => get<{ items: LibraryItem[] }>("/api/evidence?has_gps=true&limit=500") });

  useEffect(() => {
    if (!el) return;
    const m = new MlMap({ locale: MAP_WORDS, container: el, style: STYLE, center: [45, 25], zoom: 2, attributionControl: { compact: false }, canvasContextAttributes: { preserveDrawingBuffer: true }, fadeDuration: 0 });
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    m.on("click", (e) => {
      setRef(null);
      setLat(e.lngLat.lat.toFixed(6));
      setLon(e.lngLat.wrap().lng.toFixed(6));
    });
    m.on("error", () => {
      failed.current = true;
      setOffline(true);
    });
    map.current = m;
    return () => m.remove();
  }, [el]);

  const la = lat.trim() === "" ? NaN : Number(lat);
  const lo = lon.trim() === "" ? NaN : Number(lon);
  const ok = Math.abs(la) <= 85 && Math.abs(lo) <= 180;
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!ok) {
      pin.current?.remove();
      pin.current = null;
      return;
    }
    pin.current ??= new Marker({ color: "#f43f5e" }).setLngLat([lo, la]).addTo(m);
    pin.current.setLngLat([lo, la]);
  }, [la, lo, ok, el]);

  const fly = (la2: number, lo2: number) => map.current?.jumpTo({ center: [lo2, la2], zoom: Math.max(map.current.getZoom(), 14) });

  const save = async () => {
    const m = map.current;
    if (!m || !ok) return;
    setBusy(true);
    setError("");
    try {
      m.jumpTo({ center: [lo, la] });
      // the map never asks again for a tile that failed, so ask for all of them once more before judging
      if (failed.current) {
        failed.current = false;
        m.getSource<RasterTileSource>("osm")?.setTiles([...TILES]);
      }
      m.triggerRepaint();
      // wait until every tile is drawn, but never longer than 8 seconds
      const timedOut = await new Promise<boolean>((res) => {
        const t = setTimeout(() => res(true), 8000);
        m.once("idle", () => { clearTimeout(t); res(false); });
      });
      if (gone.current) return;
      const src = m.getCanvas();
      const c = document.createElement("canvas");
      c.width = 720;
      c.height = 540;
      const g = c.getContext("2d")!;
      const k = Math.min(src.width / c.width, src.height / c.height);
      const [w, h] = [c.width * k, c.height * k];
      g.drawImage(src, (src.width - w) / 2, (src.height - h) / 2, w, h, 0, 0, c.width, c.height);
      const [x, y] = [c.width / 2, c.height / 2];
      g.beginPath();
      g.moveTo(x, y);
      g.bezierCurveTo(x - 6, y - 18, x - 20, y - 26, x - 20, y - 42);
      g.arc(x, y - 42, 20, Math.PI, 0);
      g.bezierCurveTo(x + 20, y - 26, x + 6, y - 18, x, y);
      g.fillStyle = "#f43f5e";
      g.fill();
      g.beginPath();
      g.arc(x, y - 42, 8, 0, 7);
      g.fillStyle = "#fff";
      g.fill();
      const credit = tr("© OpenStreetMap contributors");
      g.font = "16px 'Segoe UI', Arial, sans-serif";
      const cw = g.measureText(credit).width + 14;
      g.fillStyle = "rgba(20,20,20,.8)";
      g.fillRect(c.width - cw, c.height - 25, cw, 25);
      g.fillStyle = "#e6e9ee";
      g.fillText(credit, c.width - cw + 7, c.height - 8);
      const { name } = await post<{ name: string }>("/api/board/assets", { png_base64: c.toDataURL("image/png") });
      if (gone.current) return;
      onPick({ ref_id: ref, data: { lat: la, lon: lo, zoom: Math.round(m.getZoom() * 100) / 100, label: label.trim(), snapshot: name, tiles: !failed.current && !timedOut } });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={tr("Add a map point")} onClose={onClose} width={760}>
      <div className="space-y-3">
        <div className="flex gap-2">
          <label className="flex-1"><span className="label">{tr("Latitude")}</span><input className="input mono" value={lat} onChange={(e) => { setLat(e.target.value); setRef(null); }} onBlur={() => ok && fly(la, lo)} placeholder="25.197197" data-testid="map-lat" /></label>
          <label className="flex-1"><span className="label">{tr("Longitude")}</span><input className="input mono" value={lon} onChange={(e) => { setLon(e.target.value); setRef(null); }} onBlur={() => ok && fly(la, lo)} placeholder="55.274376" data-testid="map-lon" /></label>
          {!!gps?.items.length && (
            <label className="flex-1"><span className="label">{tr("Or from an item with GPS")}</span>
              <select className="input" value={ref ?? ""} onChange={(e) => {
                const it = gps.items.find((i) => i.id === Number(e.target.value));
                if (it?.gps_lat == null || it.gps_lon == null) return;
                setLat(it.gps_lat.toFixed(6));
                setLon(it.gps_lon.toFixed(6));
                setRef(it.id);
                if (!label) setLabel(it.original_name);
                fly(it.gps_lat, it.gps_lon);
              }}>
                <option value="">{tr("Choose…")}</option>
                {gps.items.map((i) => <option key={i.id} value={i.id}>{i.original_name}</option>)}
              </select>
            </label>
          )}
        </div>
        <div ref={setEl} className="h-80 w-full overflow-hidden rounded-md border border-line" data-testid="map-picker" />
        <p className="text-xs text-muted">{tr("Click the map to place the pin. The map pictures come from OpenStreetMap over the internet.")}</p>
        {offline && <p className="text-xs text-warn">{tr("Some map pictures could not be loaded. The point is still saved with its exact coordinates.")}</p>}
        <label className="block"><span className="label">{tr("Label (optional)")}</span><input className="input" value={label} maxLength={300} onChange={(e) => setLabel(e.target.value)} data-testid="map-label" /></label>
        {(lat || lon) && !ok && <p className="text-xs text-danger">{tr("Latitude must be between -85 and 85, longitude between -180 and 180.")}</p>}
        {error && <p className="text-xs text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={onClose}>{tr("Cancel")}</button>
          <button className="btn btn-primary" disabled={!ok || busy || !el} onClick={() => void save()} data-testid="dialog-add">{busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr(" Add to board")}</button>
        </div>
      </div>
    </Modal>
  );
}
