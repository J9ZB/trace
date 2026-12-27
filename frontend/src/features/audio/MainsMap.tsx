import { useEffect, useMemo, useState } from "react";
import { ErrorState, Loading } from "@/components/ui";
import { Modal } from "@/components/Modal";
import { WorldMap, loadWorld, type Shape } from "@/components/WorldMap";
import { fits, mainsOf, mainsText } from "./mains";
import { tr } from "@/lib/i18n";

const FILL = { 50: "#b8a59f", 60: "#d7192a", both: "url(#mains-both)" };

/** The countries a mains hum can come from. `hz` dims the ones that do not fit. */
export function MainsMap({ hz: start, onClose }: { hz: 50 | 60 | null; onClose: () => void }) {
  const [shapes, setShapes] = useState<Shape[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [hz, setHz] = useState(start);
  const [over, setOver] = useState<Shape | null>(null);
  const [picked, setPicked] = useState<Shape | null>(null);
  useEffect(() => {
    loadWorld().then(setShapes, setError);
  }, []);
  const names = useMemo(() => (shapes ?? []).filter((s) => mainsOf(s.id) !== null).sort((a, b) => a.name.localeCompare(b.name)), [shapes]);
  const goTo = (key: string) => setPicked(names.find((n) => n.key === key) ?? null);
  const shown = over ?? picked;
  const choice = (v: 50 | 60 | null, label: string) => (
    <button className={`btn btn-sm ${hz === v ? "border-accent text-accent" : ""}`} aria-pressed={hz === v} onClick={() => setHz(v)}>{label}</button>
  );
  return (
    <Modal title={tr("Mains hum by country: 50 or 60 Hz")} onClose={onClose} width={1080}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {choice(null, tr("All"))}
        {choice(50, tr("Only 50 Hz"))}
        {choice(60, tr("Only 60 Hz"))}
        <select className="input ms-auto w-56" aria-label={tr("Go to a country")} value={picked?.key ?? ""} onChange={(e) => goTo(e.target.value)}>
          <option value="">{tr("Go to a country")}</option>
          {names.map((n) => <option key={n.key} value={n.key}>{n.name}</option>)}
        </select>
      </div>
      {error ? <ErrorState error={error} /> : !shapes ? <Loading label={tr("Drawing the map")} /> : (
        <div className="relative overflow-hidden rounded-md border border-line bg-well">
          <WorldMap shapes={shapes} marked={shown?.key ?? null} goTo={picked} onOver={setOver} label={tr("World map of mains frequency")} testid="mains-map"
            look={(s) => { const m = mainsOf(s.id); return { fill: m === null ? "#2c2122" : FILL[m], opacity: m !== null && !fits(s.id, hz) ? 0.18 : 1 }; }}
            defs={(k) => (
              <pattern id="mains-both" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform={`scale(${1 / k}) rotate(45)`}>
                <rect width="6" height="6" fill={FILL[50]} />
                <rect width="3" height="6" fill={FILL[60]} />
              </pattern>
            )} />
        </div>
      )}
      <div className="mt-3 flex min-h-6 flex-wrap items-center gap-x-5 gap-y-1 text-[13px]">
        <Key fill={FILL[50]} label={tr("50 Hz")} />
        <Key fill={FILL[60]} label={tr("60 Hz")} />
        <Key fill={`repeating-linear-gradient(135deg, ${FILL[60]} 0 3px, ${FILL[50]} 3px 6px)`} label={tr("Both, or sources disagree")} />
        <span className="ms-auto" aria-live="polite" data-testid="mains-place">{shown ? <><b>{shown.name}</b>: {mainsText(shown.id)}</> : <span className="text-muted">{tr("Point at a country")}</span>}</span>
      </div>
      <p className="mt-3 max-w-[80ch] text-xs leading-relaxed text-muted">
        {tr("An indicator, not a place: the hum tells which kind of grid was near the recorder, and generators, ships or an earlier recording can add another one. In the Caribbean Netherlands, Bonaire has 50 Hz, Saba and Sint Eustatius 60 Hz. From Wikipedia and worldstandards.eu, checked in December 2026. Borders: Natural Earth.")}
      </p>
    </Modal>
  );
}

function Key({ fill, label }: { fill: string; label: string }) {
  return <span className="flex items-center gap-2"><span className="h-3.5 w-3.5 rounded-sm" style={{ background: fill }} />{label}</span>;
}
