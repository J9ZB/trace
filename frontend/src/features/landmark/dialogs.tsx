import { useDeferredValue, useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CropBox, type Crop } from "@/components/CropBox";
import type { Base } from "@/components/baseMap";
import { Thumb } from "@/components/evidence";
import { Modal } from "@/components/Modal";
import { EmptyState, ErrorState, Loading, ProgressBar } from "@/components/ui";
import { get, type LibraryItem } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage, plural } from "@/lib/format";
import { pinsOnBoard, sendPins } from "./board";
import type { Pin } from "./types";
import { tr, tx } from "@/lib/i18n";

export interface PhotoChoice {
  evidence_id: number;
  frame: number | null;
  crop: Crop | null;
}

/** Choose a picture from the case and, if wanted, only a part of it. */
export function PhotoDialog({ start, title = tr("Photo on the pin"), whole = false, onClose, onUse }: { start: PhotoChoice | null; title?: string; /** the file itself is wanted, not a part of it */ whole?: boolean; onClose: () => void; onUse: (c: PhotoChoice) => void }) {
  const [sel, setSel] = useState<(PhotoChoice & { kind?: string }) | null>(start);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("image");
  const [limit, setLimit] = useState(60);
  const dq = useDeferredValue(q.trim());
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["landmark-library", dq, kind, limit],
    queryFn: () => get<{ total: number; items: LibraryItem[] }>(`/api/evidence?limit=${limit}&desc=true&kind=${kind}${dq ? `&q=${encodeURIComponent(dq)}` : ""}`),
    placeholderData: keepPreviousData,
    enabled: !sel,
  });
  if (sel)
    return (
      <Modal title={title} onClose={onClose} width={760}>
        <p className="mb-3 text-[13px] text-muted">{tr("Drag over the picture to show only that part. The file itself is not changed.")}</p>
        <CropBox key={`${sel.evidence_id}-${sel.frame}`} src={caseUrl(`/api/browser/reverse/picture/${sel.evidence_id}${sel.frame !== null ? `?frame=${sel.frame}` : ""}`)} crop={sel.crop} onChange={(crop) => setSel({ ...sel, crop })} />
        <div className="mt-4 flex flex-wrap gap-2">
          <button className="btn" onClick={() => setSel(null)}>{tr("Choose another picture")}</button>
          {sel.crop && <button className="btn" onClick={() => setSel({ ...sel, crop: null })}>{tr("Whole picture")}</button>}
          <button className="btn btn-primary ms-auto" onClick={() => onUse({ evidence_id: sel.evidence_id, frame: sel.frame, crop: sel.crop })}>{sel.crop ? tr("Use this part") : tr("Use this picture")}</button>
        </div>
      </Modal>
    );
  return (
    <Modal title={tr("Choose a photo")} onClose={onClose} width={760}>
      <div className="mb-3 flex gap-2">
        <input className="input flex-1" autoFocus value={q} onChange={(e) => { setQ(e.target.value); setLimit(60); }} placeholder={tr("Search by file name")} aria-label={tr("Search by file name")} />
        <select className="input w-36" value={kind} onChange={(e) => { setKind(e.target.value); setLimit(60); }} aria-label={tr("Kind")}><option value="image">{tr("Images")}</option><option value="video">{tr("Videos")}</option></select>
      </div>
      <div className="h-[46vh] overflow-y-auto">
        {isLoading ? <Loading /> : error ? <ErrorState error={error} onRetry={() => void refetch()} /> : !data?.items.length ? (
          <EmptyState title={dq ? tr("Nothing matches") : tr("Nothing to choose from")} body={tr("Drop a file on any screen to add it.")} />
        ) : (
          <>
            <div className="grid grid-cols-4 gap-2">
              {data.items.map((i) => (
                <button key={i.id} className="overflow-hidden rounded-md border border-line text-start hover:border-line-strong" title={i.original_name} onClick={() => { const c = { evidence_id: i.id, frame: i.kind === "video" ? 0 : null, crop: null }; if (whole) onUse(c); else setSel(c); }} data-testid="pick-photo">
                  <Thumb id={i.id} kind={i.kind} hasThumb={i.has_thumb} className="h-24 w-full" fit="contain" />
                  <div className="truncate px-2 py-1.5 text-xs">{i.original_name}</div>
                </button>
              ))}
            </div>
            {data.total > data.items.length && limit < 1000 && <button className="btn btn-sm mx-auto mt-3 flex" onClick={() => setLimit((l) => Math.min(1000, l + 120))}>{tx("Show more ({0} of {1})", data.items.length, data.total)}</button>}
          </>
        )}
      </div>
      {kind === "video" && !whole && <p className="mt-3 text-xs text-muted">{tr("A video is shown with its first frame. For another frame, open the video in the viewer, stop at the frame and press Map there.")}</p>}
    </Modal>
  );
}

/** All pins to the board. Each card gets its own map picture, so this takes a moment. */
export function BoardDialog({ pins, mapId, base, places, zoom, casePath, onClose }: { pins: Pin[]; mapId: number; base: Base; places: boolean; zoom: number; casePath: string; onClose: () => void }) {
  const [state, setState] = useState<{ done: number; all: number } | null>(null);
  const [result, setResult] = useState("");
  const [failed, setFailed] = useState("");
  const [there, setThere] = useState<Set<number> | null>(null);
  const stop = useRef(new AbortController());
  useEffect(() => {
    let live = true;
    pinsOnBoard().then((s) => live && setThere(s), (e) => live && setFailed(errorMessage(e)));
    return () => {
      live = false;
      stop.current.abort();
    };
  }, []);
  const fresh = pins.filter((p) => !there?.has(p.id));
  const run = async () => {
    stop.current = new AbortController();
    setFailed("");
    setState({ done: 0, all: fresh.length });
    try {
      const { added, poor } = await sendPins({ pins: fresh, mapId, base, places, zoom, casePath, signal: stop.current.signal, onStep: (done) => setState({ done, all: fresh.length }) });
      setResult(tr("{0} added to the board.{1}", plural(added, "pin"), poor ? tr(" {0} without a complete map picture, because the map could not be loaded in time.", plural(poor, "card")) : ""));
    } catch (e) {
      setFailed(errorMessage(e));
      pinsOnBoard().then(setThere, () => undefined);
    }
    setState(null);
  };
  return (
    <Modal title={tr("Send the pins to the board")} onClose={onClose} width={480}>
      {result ? <p className="text-sm">{result}</p> : state ? (
        <><p className="mb-2 text-sm">{tx("{0} of {1} added", state.done, state.all)}</p><ProgressBar value={state.done / state.all} /></>
      ) : (
        <p className="text-sm text-muted">
          {there === null && !failed ? tr("Checking the board") : fresh.length ? tr("{0} will become map cards, each with a small picture of the map around it.{1}", plural(fresh.length, "pin"), fresh.length < pins.length ? tr(" {0} already there stay as they are.", plural(pins.length - fresh.length, "pin")) : "") : tr("All pins of this map are on the board already.")}
        </p>
      )}
      {failed && <p className="mt-3 text-sm text-danger" role="alert">{failed}</p>}
      <div className="mt-5 flex justify-end gap-2">
        {state ? <button className="btn" onClick={() => stop.current.abort()}>{tr("Stop")}</button> : <button className="btn" onClick={onClose}>{result || (there && !fresh.length) ? tr("Close") : tr("Cancel")}</button>}
        {!result && !state && fresh.length > 0 && there && <button className="btn btn-primary" onClick={() => void run()}>{tr("Send to board")}</button>}
      </div>
    </Modal>
  );
}
