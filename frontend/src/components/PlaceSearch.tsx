import { useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Field } from "./ui";
import { post, project } from "@/lib/api";
import { formatDecimal } from "@/lib/geo";
import { errorMessage } from "@/lib/format";
import { tr } from "@/lib/i18n";

interface Props {
  label: string;
  lat: number | null;
  lon: number | null;
  testid: string;
  /** shown under the box while there is no place */
  hint?: string;
  onFound: (lat: number, lon: number) => void;
}

/** A place by name, coordinates or map link. Only a name is sent out, to OpenStreetMap. */
export function PlaceSearch({ label, lat, lon, testid, hint = tr("Or click the map."), onFound }: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const run = async () => {
    if (!text.trim() || busy) return;
    const from = project.tag;
    setBusy(true);
    setFailed("");
    try {
      const [p] = await post<{ lat: number; lon: number }[]>("/api/landmark/search", { text: text.trim(), near: null });
      if (from !== project.tag) return; // another project was opened meanwhile
      onFound(p.lat, p.lon);
      setText("");
    } catch (e) {
      setFailed(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <Field label={label}>
        <span className="relative block">
          <Search className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
          <input className="input !ps-8 !pe-14" aria-label={label} value={text} onChange={(e) => { setText(e.target.value); setFailed(""); }} placeholder={lat === null ? tr("Name, coordinates or map link") : tr("Another place")} />
          {text.trim() && <button className="btn btn-sm btn-primary absolute end-1 top-1/2 -translate-y-1/2" disabled={busy}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : tr("Go")}</button>}
        </span>
      </Field>
      {failed ? <p className="mt-1.5 text-xs text-danger" role="alert">{failed}</p> : (
        <p className="mt-1.5 text-[13px] tabular-nums" data-testid={testid}>{lat === null || lon === null ? <span className="text-muted">{hint}</span> : formatDecimal(lat, lon)}</p>
      )}
    </form>
  );
}
