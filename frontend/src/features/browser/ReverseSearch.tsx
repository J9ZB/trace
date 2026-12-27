import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, Download, ExternalLink, Loader2 } from "lucide-react";
import { CropBox, type Crop } from "@/components/CropBox";
import { Modal } from "@/components/Modal";
import { ErrorState } from "@/components/ui";
import type { Exported } from "@/features/landmark/types";
import { get, post } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage, formatBytes } from "@/lib/format";
import { toast, useUi } from "@/lib/stores";
import type { Engine } from "./types";
import { tr } from "@/lib/i18n";

/** Search the web for a picture. Trace prepares a clean copy and opens the search pages; the search itself is done by hand. */
export function ReverseSearch() {
  const target = useUi((s) => s.reverse);
  const close = useUi((s) => s.setReverse);
  if (!target) return null;
  return <Dialog key={`${target.id}-${target.frame}`} id={target.id} frame={target.frame} part={target.crop ?? null} onClose={() => close(null)} />;
}

type Prepared = Exported & { path: string };

const SKIPPED = "trace.reverseSkipped";
function skipped(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SKIPPED) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function Dialog({ id, frame, part, onClose }: { id: number; frame: number | null; part: Crop | null; onClose: () => void }) {
  const engines = useQuery({ queryKey: ["reverse-engines"], queryFn: () => get<Engine[]>("/api/browser/reverse/engines"), staleTime: Infinity });
  const [crop, setCrop] = useState<Crop | null>(part);
  const [off, setOffState] = useState(skipped);
  const setOff = (ids: string[]) => {
    setOffState(ids);
    try {
      localStorage.setItem(SKIPPED, JSON.stringify(ids));
    } catch {
      /* then it is asked again next time */
    }
  };
  const [ready, setReady] = useState<Prepared | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState("");
  const chosen = (engines.data ?? []).filter((e) => !off.includes(e.id));

  const prepare = () => post<Prepared>("/api/browser/reverse/prepare", { evidence_id: id, frame, crop, engines: chosen.map((e) => e.id) });
  /** The clipboard only accepts a picture right after a click, so the picture is handed over as a promise. */
  const copy = async (file: Promise<Prepared>) => {
    const png = file.then((r) => fetch(caseUrl(r.url))).then((r) => {
      if (!r.ok) throw new Error(tr("The copy could not be read"));
      return r.blob();
    });
    png.catch(() => undefined);
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const start = async (inside: boolean) => {
    setBusy(inside ? "inside" : "copy");
    const file = prepare();
    try {
      await Promise.all([copy(file), file.then(setReady)]);
      if (inside) await post("/api/browser/open", { urls: chosen.map((e) => e.url), tab: null });
    } catch (e) {
      toast.error(tr("The search could not be prepared"), errorMessage(e));
    }
    setBusy("");
  };

  return (
    <Modal title={tr("Reverse image search")} onClose={onClose} width={720} top>
      {!ready ? (
        <>
          <p className="mb-3 text-[13px] text-muted">{tr("Drag over the picture to search for only that part. One building or sign often gives better results than the whole picture.")}</p>
          <CropBox src={caseUrl(`/api/browser/reverse/picture/${id}${frame !== null ? `?frame=${frame}` : ""}`)} crop={crop} onChange={setCrop} className="max-h-[38vh]" />
          <div className="mt-2 h-8">{crop && <button className="btn btn-sm" onClick={() => setCrop(null)}>{tr("Whole picture")}</button>}</div>
          {engines.error && <ErrorState error={engines.error} onRetry={() => void engines.refetch()} />}
          <fieldset className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            <legend className="label">{tr("Search on")}</legend>
            {engines.data?.map((e) => <label key={e.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!off.includes(e.id)} onChange={(x) => setOff(x.target.checked ? off.filter((i) => i !== e.id) : [...off, e.id])} /> {e.name}</label>)}
          </fieldset>
          <p className="mt-4 text-[13px] leading-relaxed text-muted">{tr("Trace copies the picture and opens the websites. Paste the picture there with Ctrl+V. Nothing is sent before you paste it, and the copy has no camera or location data.")}</p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button className="btn" disabled={!chosen.length || !!busy} onClick={() => void start(false)}>{busy === "copy" && <Loader2 className="h-4 w-4 animate-spin" />}{tr(" Copy, use my browser")}</button>
            <button className="btn btn-primary" disabled={!chosen.length || !!busy} onClick={() => void start(true)}>{busy === "inside" && <Loader2 className="h-4 w-4 animate-spin" />}{tr(" Copy and open in Trace's browser")}</button>
          </div>
        </>
      ) : (
        <>
          <div className="flex gap-4">
            <img src={caseUrl(ready.url)} alt={tr("The copied picture")} className="max-h-44 max-w-[45%] rounded bg-well object-contain" />
            <div className="min-w-0 flex-1 space-y-2 text-[13px]">
              <p className="text-base font-semibold" role="status">{copied ? tr("The picture is copied.") : tr("The picture is ready.")}</p>
              <p className="text-muted">{copied ? tr("On each page, click where it says and press Ctrl+V.") : tr("This browser did not allow copying it. Save the copy and drop the file on the search page.")}</p>
              <p className="text-xs break-all text-faint">{ready.path} ({formatBytes(ready.size)})</p>
              <div className="flex flex-wrap gap-2">
                <button className="btn btn-sm" onClick={() => void copy(Promise.resolve(ready))}><Copy className="h-3.5 w-3.5" />{tr(" Copy again")}</button>
                <a className="btn btn-sm" href={caseUrl(ready.url)} download={ready.name}><Download className="h-3.5 w-3.5" />{tr(" Save a copy")}</a>
              </div>
            </div>
          </div>
          <ul className="mt-5 divide-y divide-line border-y border-line">
            {chosen.map((e) => (
              <li key={e.id} className="flex items-center gap-4 py-2.5">
                <span className="w-40 text-sm font-semibold">{e.name}</span><span className="min-w-0 flex-1 text-[13px] text-muted">{e.tip}</span>
                <a className="btn btn-sm" href={e.url} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" />{tr(" Open in my browser")}</a>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-[13px] text-muted">{tr("Found something? Press Save page in Trace's browser to keep it.")}</p>
          <div className="mt-5 flex justify-end gap-2"><button className="btn" onClick={() => setReady(null)}>{tr("Search another part")}</button><button className="btn btn-primary" onClick={onClose}>{tr("Done")}</button></div>
        </>
      )}
    </Modal>
  );
}
