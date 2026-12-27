import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Modal } from "@/components/Modal";
import { ErrorState, Field, Loading } from "@/components/ui";
import { get, post } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { toast } from "@/lib/stores";
import { ClueForm } from "./ClueForm";
import type { ClueValues, Exercise, Overview } from "./types";
import { tr } from "@/lib/i18n";

/** Puts what another page found into a question of an exercise. */
export function SendClue({ start, onClose, top }: { start: Partial<ClueValues>; onClose: () => void; /** above the floating viewer */ top?: boolean }) {
  const qc = useQueryClient();
  const all = useQuery({ queryKey: ["practice"], queryFn: () => get<Overview>("/api/practice") });
  const usable = all.data?.exercises.filter((e) => e.tasks > 0) ?? [];
  const [eid, setEid] = useState<number | null>(null);
  const [tid, setTid] = useState<number | null>(null);
  const id = eid ?? usable[0]?.id ?? null;
  const ex = useQuery({ queryKey: ["exercise", id], queryFn: () => get<Exercise>(`/api/practice/${id}`), enabled: id !== null });
  const task = ex.data?.tasks.find((t) => t.id === tid) ?? ex.data?.tasks[0];
  const save = async (v: ClueValues) => {
    if (!task) return false;
    try {
      qc.setQueryData(["exercise", id], await post<Exercise>(`/api/practice/tasks/${task.id}/clues`, v));
      toast.success(tr("Clue added"), ex.data?.title);
      onClose();
      return true;
    } catch (e) {
      toast.error(tr("Could not add the clue"), errorMessage(e));
      return false;
    }
  };
  return (
    <Modal title={tr("Use as a clue")} onClose={onClose} width={760} top={top}>
      {all.isLoading ? <Loading /> : all.error ? <ErrorState error={all.error} onRetry={() => void all.refetch()} /> : !usable.length ? (
        <div className="space-y-4 py-4"><p className="text-[15px] text-muted">{tr("There is no exercise with a question yet. Add one first. What you entered here is kept.")}</p><Link className="btn btn-primary" to="/practice" onClick={onClose}>{tr("Open Practice")}</Link></div>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={tr("Exercise")}><select className="input" value={id ?? ""} onChange={(e) => { setEid(Number(e.target.value)); setTid(null); }}>{usable.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}</select></Field>
            <Field label={tr("Question")}><select className="input" value={task?.id ?? ""} disabled={!ex.data} onChange={(e) => setTid(Number(e.target.value))}>{ex.data?.tasks.map((t) => <option key={t.id} value={t.id}>{t.question}</option>)}</select></Field>
          </div>
          <ClueForm start={start} onSave={save} onCancel={onClose} saveLabel={tr("Add clue")} />
        </div>
      )}
    </Modal>
  );
}
