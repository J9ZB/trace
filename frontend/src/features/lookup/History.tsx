import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { ErrorState, Loading } from "@/components/ui";
import { api, get } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { useDisplayZone } from "@/lib/queries";
import { toast } from "@/lib/stores";
import { formatTime } from "@/lib/time";
import { KIND_NAME, type LookUpRow } from "./types";

export const howMany = (r: LookUpRow) =>
  r.status === "running" ? tr("Running") : [r.status === "stopped" ? tr("Stopped") : "", r.kind === "username" ? tr("{0} pages found", r.pages) : "", r.asked ? tr("{0} of {1} sources found something", r.answers, r.asked) : ""].filter(Boolean).join(", ");

export function History() {
  const { data, error, refetch } = useQuery({ queryKey: ["lookups"], queryFn: () => get<LookUpRow[]>("/api/lookup") });
  const qc = useQueryClient();
  const zone = useDisplayZone();
  const [sure, setSure] = useState(0);
  const remove = async (id: number) => {
    try {
      await api(`/api/lookup/${id}`, { method: "DELETE" });
    } catch (e) {
      toast.error(tr("Could not delete"), errorMessage(e));
    }
    setSure(0);
    void qc.invalidateQueries({ queryKey: ["lookups"] });
  };
  return (
    <div className="px-8 pt-9 pb-12">
      <h1 className="title text-[clamp(44px,5vw,72px)] !leading-[0.9]">{tr("History")}</h1>
      <p className="mt-3 mb-6 max-w-2xl text-[14px] text-muted">{tr("Everything you looked up in this project. The answers stay as they were on that day.")}</p>
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : !data ? <Loading /> : !data.length ? <p className="text-[15px] text-muted">{tr("Nothing looked up yet.")}</p> : (
        <ul className="max-w-5xl">
          {data.map((r) => (
            <li key={r.id} className="flex items-center gap-4 border-t border-line py-2.5" data-testid="past">
              <Link to={`/lookup?id=${r.id}`} className="group min-w-0 flex-1">
                <bdi className="block truncate text-[16px] font-medium group-hover:text-accent">{r.target}</bdi>
                <span className="text-[13px] text-muted">{KIND_NAME[r.kind]}. {howMany(r)}</span>
              </Link>
              <span className="text-[13px] text-muted tabular-nums">{formatTime(r.created_at, zone)}</span>
              {sure === r.id
                ? <button className="btn btn-sm btn-danger" onClick={() => void remove(r.id)}>{tr("Delete for good")}</button>
                : <button className="btn btn-sm btn-ghost" disabled={r.status === "running"} aria-label={tr("Delete {0}", r.target)} title={tr("Delete")} onClick={() => setSure(r.id)}><Trash2 className="h-3.5 w-3.5" /></button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
