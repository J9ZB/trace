import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Thumb } from "@/components/evidence";
import { ErrorState, Loading } from "@/components/ui";
import { get, post } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { toast } from "@/lib/stores";
import { howFar, missText, newExercise, skills, spentText, type Skill } from "./model";
import { KINDS, LIST_URL, type Exercise, type Overview, type Row } from "./types";
import { Workspace } from "./Workspace";
import { tr, tx } from "@/lib/i18n";
import { serverText } from "@/lib/serverText";

export function PracticePage() {
  const [params] = useSearchParams();
  const id = Number(params.get("id"));
  return id ? <Workspace key={id} id={id} /> : <Exercises />;
}

function New() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const what = newExercise(text);
  const add = async () => {
    if (!what || busy) return;
    setBusy(true);
    try {
      const ex = await post<Exercise>("/api/practice", { ...what, author: "", difficulty: 0 });
      qc.setQueryData(["exercise", ex.id], ex);
      void qc.invalidateQueries({ queryKey: ["practice"] });
      navigate(`/practice?id=${ex.id}`);
    } catch (e) {
      toast.error(tr("Could not add the exercise"), errorMessage(e));
      setBusy(false);
    }
  };
  const browse = async () => {
    try {
      qc.setQueryData(["browser"], await post("/api/browser/open", { urls: [LIST_URL], tab: null }));
      navigate("/browser");
    } catch (e) {
      toast.error(tr("The page could not be opened"), errorMessage(e));
    }
  };
  return (
    <section className="border-b border-line px-8 pt-9 pb-8">
      <h1 className="title text-[clamp(56px,7vw,104px)] !leading-[0.86]">{tr("Practice")}</h1>
      <form className="mt-7 flex max-w-2xl gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input dir="auto" autoFocus className="input min-w-0 flex-1 !h-10 !text-[16px]" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder={tr("Exercise number, link or a title of your own")} aria-label={tr("Exercise number, link or a title of your own")} />
        <button className="btn btn-primary btn-lg" disabled={!what || busy}>{tr("Start")}</button>
      </form>
      <p className="mt-3 max-w-2xl text-[13.5px] text-muted">{tr("A number opens one of the OSINT exercises by Sofia Santos on gralhix.com. Open the page and save the picture yourself; Trace does not download it. ")}<button className="inline-flex items-center gap-1 text-fg underline underline-offset-2 hover:text-accent" onClick={() => void browse()}>{tr("See her list ")}<ExternalLink className="h-3 w-3" /></button></p>
    </section>
  );
}

const status = (e: Row) => (!e.tasks ? tr("No question yet") : e.checked === e.tasks ? tr("Checked") : e.locked === e.tasks ? tr("Locked, solution not entered yet") : e.checked || e.locked ? tr("{0} of {1} answers locked", e.locked, e.tasks) : e.tasks === 1 ? tr("Open") : tr("{0} questions open", e.tasks));

function Exercises() {
  const { data, error, refetch } = useQuery({ queryKey: ["practice"], queryFn: () => get<Overview>("/api/practice") });
  return (
    <div className="h-full overflow-y-auto" data-testid="practice">
      <New />
      {error ? <div className="p-8"><ErrorState error={error} onRetry={() => void refetch()} /></div> : !data ? <Loading /> : (
        <div className="grid gap-x-12 gap-y-10 px-8 py-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,560px)]">
          <section>
            <h2 className="title mb-3 text-[32px]">{tr("Your exercises")}</h2>
            {!data.exercises.length ? <p className="max-w-lg text-[15px] text-muted">{tr("None yet. Each exercise has a place for the picture, your clues, your ideas and your answer. Lock your answer before you read the solution, then compare them.")}</p> : (
              <ul>
                {data.exercises.map((e) => (
                  <li key={e.id} className="border-t border-line first:border-t-0">
                    <Link to={`/practice?id=${e.id}`} className="group flex items-center gap-4 py-3" data-testid="exercise-row">
                      {e.picture !== null ? <Thumb id={e.picture} kind="image" hasThumb className="h-16 w-24 shrink-0 rounded" /> : <span className="h-16 w-24 shrink-0 rounded bg-well" />}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[17px] font-medium group-hover:text-accent" dir="auto">{e.title}</span>
                        <span className="block truncate text-[13px] text-muted">{e.author && tr("By {0}. ", e.author)}{e.kinds.map((k) => KINDS[k]).join(", ")}</span>
                      </span>
                      <span className="shrink-0 text-end text-[13px] text-muted tabular-nums"><span className={`block ${e.tasks && e.checked === e.tasks ? "text-ok" : ""}`}>{status(e)}</span>{spentText(e.spent_s)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {data.checked.length > 0 && <Progress list={skills(data.checked)} />}
        </div>
      )}
    </div>
  );
}

/** Every check as a dot in the order made: the lower, the closer. */
function Dots({ s }: { s: Skill }) {
  const shown = s.all.slice(-24);
  const [w, h] = [Math.max(60, shown.length * 14 + 10), 40];
  return (
    <svg direction="ltr" width={w} height={h} role="img" aria-label={tr("{0} checks, oldest first; lower is closer", shown.length)} className="block">
      <line x1={0} y1={h - 5} x2={w} y2={h - 5} stroke="var(--color-line-strong)" />
      {shown.map((c, i) => (
        <g key={c.task}><title>{`${c.title}: ${c.unit === "verdict" ? missText("verdict", c.error) : serverText(c.text)}`}</title>
          <rect x={i * 14 + 1} y={0} width={14} height={h} fill="transparent" />
          <circle cx={i * 14 + 8} cy={h - 5 - howFar(c) * (h - 13)} r={4} fill="var(--color-accent)" stroke="var(--color-bg)" strokeWidth={1.5} />
        </g>
      ))}
    </svg>
  );
}

function Progress({ list }: { list: Skill[] }) {
  return (
    <section data-testid="progress">
      <h2 className="title mb-3 text-[32px]">{tr("Your results")}</h2>
      <table className="w-full text-start text-[13.5px] tabular-nums">
        <thead><tr className="text-[13px] text-muted"><th className="py-2 pe-4 font-medium">{tr("Question")}</th><th className="pe-4 font-medium">{tr("Checked")}</th><th className="pe-4 font-medium">{tr("Median error")}</th><th className="font-medium">{tr("All answers")}</th></tr></thead>
        <tbody>{list.map((s) => <tr key={s.kind} className="border-t border-line align-middle"><td className="py-2.5 pe-4 font-medium">{KINDS[s.kind]}</td><td className="pe-4">{s.all.length}</td><td className="pe-4">{s.typical}<span className="block text-xs text-muted">{tx("Last: {0}", serverText(s.last))}</span></td><td><Dots s={s} /></td></tr>)}</tbody>
      </table>
      <p className="mt-3 max-w-lg text-xs text-muted">{tr("Counts answers you locked before you entered the solution. Half of them were closer than the median error. Lower dots are better.")}</p>
    </section>
  );
}
