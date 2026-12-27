import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, PackageOpen } from "lucide-react";
import { ErrorState } from "@/components/ui";
import { get, post, project } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage, formatBytes } from "@/lib/format";
import { toast, useUi } from "@/lib/stores";
import type { FileMarks as Marks } from "./types";
import { tr, tx } from "@/lib/i18n";
import { serverText } from "@/lib/serverText";

/** What a file tells about where it came from: programs, AI labels, a different preview, data behind its end. */
export function FileMarks({ id }: { id: number }) {
  const qc = useQueryClient();
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ["file-marks", id], queryFn: () => get<Marks>(`/api/where/marks/${id}`), retry: false });
  const [busy, setBusy] = useState(false);
  const takeOut = async () => {
    const from = project.tag;
    setBusy(true);
    try {
      const r = await post<{ id: number; name: string; new: boolean }>(`/api/where/marks/${id}/take-out`);
      if (from !== project.tag) return; // another project was opened meanwhile
      toast.success(r.new ? tr("Saved to the Library") : tr("It is already in the Library"), r.name);
      const ui = useUi.getState();
      if (ui.openEvidence === id) ui.setOpenEvidence(r.id); // not when something else is open by now
      void qc.invalidateQueries();
    } catch (e) {
      if (from === project.tag) toast.error(tr("Could not extract it"), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section data-testid="file-marks">
      <h3 className="mb-2 text-[15px] font-semibold">{tr("Signs in the file")}</h3>
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading || !data ? <p className="text-[13px] text-muted">{tr("Reading the file")}</p> : (
        <>
          {!data.marks.length && <p className="text-[13px]">{tr("No label of an AI, an editing program or an app.")}</p>}
          <ul>
            {data.marks.map((m, i) => (
              <li key={i} className="border-b border-line py-2.5">
                <p className="text-[14px] font-medium">{m.title}{!m.sure && <span className="font-normal text-warn">{tr(" (maybe)")}</span>}</p>
                <p className="mt-0.5 max-w-[75ch] text-[13px] leading-relaxed text-muted">{m.words}</p>
                {m.seen && <p className="mono mt-1 text-xs break-all text-faint" dir="auto">{m.seen}</p>}
                {m.kind === "preview" && data.preview && (
                  <div className="mt-2 flex gap-3">
                    {[[tr("Preview inside the file"), caseUrl(`/api/where/marks/${id}/preview`)], [tr("The picture itself"), caseUrl(`/api/evidence/${id}/thumb`)]].map(([l, src]) => <figure key={l}><img src={src} alt={l} className="h-32 rounded-md bg-well object-contain" /><figcaption className="mt-1 text-xs text-muted">{l}</figcaption></figure>)}
                  </div>
                )}
                {m.kind === "tail" && data.tail && <button className="btn btn-sm mt-2" disabled={busy} onClick={() => void takeOut()}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PackageOpen className="h-3.5 w-3.5" />}{tx(" Extract ({0})", formatBytes(data.tail.size))}</button>}
              </li>
            ))}
          </ul>
          <p className="mt-2 max-w-[80ch] text-xs leading-relaxed text-muted">{serverText(data.note)}</p>
        </>
      )}
    </section>
  );
}
