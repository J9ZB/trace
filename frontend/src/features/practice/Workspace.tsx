import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ExternalLink, FileText, Loader2, Pencil, Plus, Satellite, ScanSearch, Sun, Upload, X } from "lucide-react";
import { Modal } from "@/components/Modal";
import { Thumb } from "@/components/evidence";
import { ErrorState, Field, Loading } from "@/components/ui";
import { filesFromInput } from "@/features/collect/collectFiles";
import { DeleteButton } from "@/features/landmark/Panel";
import { PhotoDialog } from "@/features/landmark/dialogs";
import { api, get, post, project } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage, formatBytes, shortHash } from "@/lib/format";
import { openTaken, takeIn, useTaker, type Taken } from "@/lib/intake";
import { useDisplayZone } from "@/lib/queries";
import { toast, useUi } from "@/lib/stores";
import { Answer, type Send } from "./Answer";
import { ClueForm, CropView } from "./ClueForm";
import { Ideas } from "./Ideas";
import { answerMaps } from "./mapPicture";
import { spentText } from "./model";
import { KINDS, LEVELS, type Clue, type ClueValues, type Exercise, type Kind, type Task } from "./types";
import { tr, tx } from "@/lib/i18n";

const STEP = 15;

/** Seconds this exercise was really in front of you: the window is visible and in use. */
function useClock(ex: Exercise | undefined, running: boolean): { spent: number; store: () => Promise<void> } {
  const [extra, setExtra] = useState(0);
  const id = ex?.id;
  const base = useRef(0);
  const store = useRef(async () => {});
  if (ex && ex.spent_s > base.current) base.current = ex.spent_s;
  useEffect(() => {
    if (!id || !running) return;
    const tag = project.tag;
    let open = 0;
    const flush = async () => {
      const seconds = open;
      if (!seconds || project.tag !== tag) return;
      open = 0;
      // keepalive: the last seconds also arrive when the window is closed
      const r = await api<{ spent_s: number }>(`/api/practice/${id}/time`, { method: "POST", json: { seconds }, keepalive: true }).catch(() => null);
      if (r) base.current = Math.max(base.current, r.spent_s);
      else open += seconds;
      setExtra(open);
    };
    const leave = () => void flush();
    store.current = flush;
    window.addEventListener("pagehide", leave);
    const t = window.setInterval(() => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      open++;
      setExtra(open);
      if (open >= STEP && open % STEP === 0) void flush();
    }, 1000);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("pagehide", leave);
      store.current = async () => {};
      void flush();
    };
  }, [id, running]);
  return { spent: base.current + extra, store: () => store.current() };
}

const QUICK: [string, Kind][] = [[tr("Where was this taken?"), "coordinates"], [tr("When was this taken?"), "datetime"], [tr("How far is it?"), "distance"], [tr("How fast was it?"), "speed"], [tr("How high is it?"), "height"], [tr("What or who is this?"), "name"]];

function NewTask({ onAdd, onCancel }: { onAdd: (question: string, kind: Kind) => Promise<unknown>; onCancel?: () => void }) {
  const [question, setQuestion] = useState("");
  const [kind, setKind] = useState<Kind>("coordinates");
  const [busy, setBusy] = useState(false);
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!question.trim() || busy) return; setBusy(true); void onAdd(question.trim(), kind).finally(() => setBusy(false)); }}>
      <Field label={tr("What does the exercise ask?")}><input dir="auto" autoFocus className="input !text-[15px]" maxLength={2000} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={tr("Write the question in your own words")} /></Field>
      <div className="flex flex-wrap gap-1.5">{QUICK.map(([q, k]) => <button key={k} type="button" className="btn btn-sm" onClick={() => { setQuestion(q); setKind(k); }}>{q}</button>)}</div>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={tr("The answer is a")}><select className="input !w-48" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <button className="btn btn-primary" disabled={busy || !question.trim()}>{tr("Add question")}</button>
        {onCancel && <button type="button" className="btn btn-ghost" onClick={onCancel}>{tr("Cancel")}</button>}
      </div>
    </form>
  );
}

function ClueCard({ clue, onEdit, onDelete }: { clue: Clue; onEdit: () => void; onDelete: () => void }) {
  const link = /^https?:\/\/\S+$/i.test(clue.source);
  const line = (label: string, text: string) => text && <p className="text-[13.5px] break-words whitespace-pre-wrap" dir="auto"><span className="text-muted">{label}: </span>{text}</p>;
  return (
    <li className="flex gap-4 border-t border-line py-4" data-testid="clue">
      {clue.evidence_id !== null && (
        <button className="w-32 shrink-0 self-start" title={tr("Open {0}", clue.evidence_name ?? tr("the picture"))} onClick={() => useUi.getState().openViewer({ id: clue.evidence_id!, ...(clue.frame !== null ? { frame: clue.frame } : {}) })}><CropView id={clue.evidence_id} frame={clue.frame} crop={clue.crop} className="max-h-40 w-full" /></button>
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-[16px] font-medium break-words whitespace-pre-wrap" dir="auto">{clue.saw}</p>
        {line(tr("Means"), clue.means)}
        {line(tr("Checked"), clue.checked)}
        {clue.source && (link ? <p className="truncate text-[13.5px]"><span className="text-muted">{tr("Source: ")}</span><a className="underline underline-offset-2 hover:text-accent" href={clue.source} target="_blank" rel="noreferrer noopener">{clue.source}</a></p> : line(tr("Source"), clue.source))}
        <p className="text-xs text-muted">{LEVELS[clue.confidence]}{clue.late && tr(". Changed after the answer was locked")}</p>
        <div className="flex gap-1.5 pt-1.5"><button className="btn btn-sm" onClick={onEdit}><Pencil className="h-3.5 w-3.5" />{tr(" Edit")}</button><DeleteButton what={tr("clue")} onDelete={onDelete} /></div>
      </div>
    </li>
  );
}

function Clues({ task, send }: { task: Task; send: Send }) {
  const [form, setForm] = useState<"new" | number | null>(null);
  const save = (path: string, method: "POST" | "PATCH") => async (v: ClueValues) => {
    const ok = !!(await send(method, path, v));
    if (ok) setForm(null);
    return ok;
  };
  return (
    <section>
      <div className="flex items-center justify-between gap-3"><h2 className="title text-[26px]">{tr("Clues")}</h2>{form !== "new" && <button className="btn" onClick={() => setForm("new")}><Plus className="h-4 w-4" />{tr(" Add clue")}</button>}</div>
      {form === "new" && <div className="mt-3 rounded-md border border-line-strong bg-panel p-4"><ClueForm onSave={save(`/api/practice/tasks/${task.id}/clues`, "POST")} onCancel={() => setForm(null)} /></div>}
      {!task.clues.length && form !== "new" && <p className="mt-2 max-w-xl text-[14px] text-muted">{tr("Write down everything you notice, even small things: signs, plants, road markings, the side cars drive on, shadows.")}</p>}
      <ul className="mt-3">
        {task.clues.map((c) => form === c.id ? <li key={c.id} className="border-t border-line py-4"><ClueForm start={c} onSave={save(`/api/practice/clues/${c.id}`, "PATCH")} onCancel={() => setForm(null)} /></li>
          : <ClueCard key={c.id} clue={c} onEdit={() => setForm(c.id)} onDelete={() => void send("DELETE", `/api/practice/clues/${c.id}`)} />)}
      </ul>
    </section>
  );
}

function Media({ ex, send, onTaken }: { ex: Exercise; send: Send; onTaken: (items: Taken[]) => void }) {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [pick, setPick] = useState(false);
  const open = (m: Exercise["media"][number]) => void openTaken({ id: m.id, name: m.name, kind: m.kind as Taken["kind"], known: true }, navigate);
  return (
    <section>
      <h2 className="title mb-3 text-[26px]">{tr("Files")}</h2>
      <ul className="space-y-4">
        {ex.media.map((m) => {
          const visual = m.kind === "image" || m.kind === "video";
          const frame = m.kind === "video" ? 0 : null;
          const tool = (label: string, Icon: typeof Sun, run: () => void) => <button className="btn btn-sm !px-2" aria-label={`${label}: ${m.name}`} title={label} onClick={run}><Icon className="h-3.5 w-3.5" /></button>;
          return (
            <li key={m.id} data-testid="exercise-file">
              <button className="block w-full overflow-hidden rounded-md border border-line hover:border-line-strong" onClick={() => open(m)} title={tr("Open {0}", m.name)}><Thumb id={m.id} kind={m.kind} hasThumb={visual && m.has_thumb} className="h-36 w-full" /></button>
              <p className="mt-1.5 truncate text-[13px]" title={m.name} dir="auto">{m.name}</p>
              <div className="mt-1.5 flex gap-1">
                {visual && <>{tool(tr("Search the web for it"), ScanSearch, () => useUi.getState().setReverse({ id: m.id, frame }))}{tool(tr("Put it on the map"), Satellite, () => navigate(`/landmark?${new URLSearchParams({ evidence: String(m.id), label: m.name, ...(frame !== null ? { frame: "0" } : {}) })}`))}{tool(tr("Read its shadows"), Sun, () => navigate(`/sun?evidence=${m.id}${frame !== null ? "&frame=0" : ""}`))}</>}
                <span className="ms-auto">{tool(tr("Remove from this exercise"), X, () => void send("DELETE", `/api/practice/${ex.id}/media/${m.id}`))}</span>
              </div>
            </li>
          );
        })}
      </ul>
      <input ref={input} type="file" multiple hidden data-testid="exercise-input" onChange={(e) => { const files = filesFromInput(e.target.files); e.target.value = ""; void takeIn(files, onTaken); }} />
      <div className={`flex flex-wrap gap-2 ${ex.media.length ? "mt-4" : ""}`}>
        <button className="btn btn-sm" onClick={() => input.current?.click()}><Upload className="h-3.5 w-3.5" />{tr(" Add files")}</button>
        <button className="btn btn-sm" onClick={() => setPick(true)}>{tr("Choose from Trace")}</button>
      </div>
      {!ex.media.length && <p className="mt-2 text-[13px] text-muted">{tr("Save the picture or video from the exercise page, then drop it anywhere here. You can also copy a picture and press Ctrl+V.")}</p>}
      {pick && <PhotoDialog whole start={null} onClose={() => setPick(false)} onUse={(c) => { setPick(false); onTaken([{ id: c.evidence_id, name: "", kind: null, known: true }]); }} />}
    </section>
  );
}

function Notes({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  const now = useRef({ v, value, onSave });
  now.current = { v, value, onSave };
  const tag = useRef(project.tag); // after a change of project the same number is another exercise
  const save = () => project.tag === tag.current && now.current.v !== now.current.value && now.current.onSave(now.current.v);
  // leaving the page while still in the box must not lose it
  useEffect(() => () => void save(), []);
  return <section><h2 className="title mb-2 text-[26px]">{tr("Notes")}</h2><textarea dir="auto" className="input min-h-36" maxLength={20_000} value={v} onChange={(e) => setV(e.target.value)} onBlur={save} placeholder={tr("Anything else")} aria-label={tr("Notes")} /></section>;
}

function EditExercise({ ex, send, onClose, onDeleted }: { ex: Exercise; send: Send; onClose: () => void; onDeleted: () => void }) {
  const [v, setV] = useState({ title: ex.title, url: ex.url, author: ex.author, difficulty: ex.difficulty });
  const remove = async () => {
    try {
      await api(`/api/practice/${ex.id}`, { method: "DELETE" });
      onDeleted();
    } catch (e) {
      toast.error(tr("Could not delete"), errorMessage(e));
    }
  };
  return (
    <Modal title={tr("Exercise")} onClose={onClose} width={560}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void send("PATCH", `/api/practice/${ex.id}`, v).then((ok) => ok && onClose()); }}>
        <Field label={tr("Title")}><input dir="auto" className="input" maxLength={200} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
        <Field label={tr("Page")}><input className="input" maxLength={2000} value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("Made by")}><input dir="auto" className="input" maxLength={200} value={v.author} onChange={(e) => setV({ ...v, author: e.target.value })} /></Field>
          <Field label={tr("Difficulty")}><select className="input" value={v.difficulty} onChange={(e) => setV({ ...v, difficulty: Number(e.target.value) })}><option value={0}>{tr("Not set")}</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{tx("{0} of 5", n)}</option>)}</select></Field>
        </div>
        <div className="flex items-center gap-2 pt-2"><DeleteButton what={tr("exercise with its clues and answers")} onDelete={() => void remove()} /><button className="btn btn-primary ms-auto" disabled={!v.title.trim()}>{tr("Save")}</button></div>
        <p className="text-xs text-muted">{tr("Deleting an exercise keeps its files in Trace.")}</p>
      </form>
    </Modal>
  );
}

interface Made { name: string; sha256: string; size: number; url: string }

function WriteUp({ ex, onClose }: { ex: Exercise; onClose: () => void }) {
  const [state, setState] = useState<"" | "maps" | "file">("");
  const [made, setMade] = useState<{ files: Made[]; poor: number } | null>(null);
  const [failed, setFailed] = useState("");
  const open = ex.tasks.filter((t) => !t.locked_at).length;
  const run = async () => {
    setFailed("");
    setState("maps");
    try {
      const { maps, poor } = await answerMaps(ex.tasks);
      setState("file");
      setMade({ files: await post<Made[]>(`/api/practice/${ex.id}/writeup`, { maps }), poor });
    } catch (e) {
      setFailed(errorMessage(e));
    }
    setState("");
  };
  const main = made?.files.filter((f) => /\.(pdf|md)$/.test(f.name)) ?? [];
  return (
    <Modal title={tr("Write-up")} onClose={onClose} width={620}>
      <p className="text-[14px] text-muted">{tr("Your questions, clues, pictures, ideas and answers, as a PDF and a Markdown file.")}</p>
      {open > 0 && <p className="mt-3 text-[13.5px] text-warn">{tx("{0} They are marked as open in the write-up.", open === ex.tasks.length ? tr("No answer is locked yet.") : tr("{0} of {1} answers are not locked yet.", open, ex.tasks.length))}</p>}
      {failed && <p className="mt-3 text-[13.5px] text-danger" role="alert">{failed}</p>}
      {made && (
        <div className="mt-4 space-y-2" data-testid="writeup-files">
          {main.map((f) => (
            <a key={f.name} className="flex items-center gap-3 rounded-md border border-line px-3 py-2.5 hover:border-line-strong" href={caseUrl(f.url)} download={f.name}>
              <FileText className="h-5 w-5 shrink-0 text-accent" aria-hidden />
              <span className="min-w-0 flex-1"><span className="block truncate text-[13.5px]">{f.name}</span><span className="mono block text-xs text-muted">{tx("{0}, SHA-256 {1}", formatBytes(f.size), shortHash(f.sha256))}</span></span>
            </a>
          ))}
          <p className="text-xs text-muted">{tx("Saved in the exports folder{0}.{1}", made.files.length > main.length && tr(", together with {0} pictures for the text file", made.files.length - main.length), made.poor > 0 && tr(" Some map pictures are incomplete, because the map could not be loaded in time."))}</p>
        </div>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button className={`btn ${made ? "" : "btn-primary"}`} disabled={!!state} onClick={() => void run()}>{state && <Loader2 className="h-4 w-4 animate-spin" />} {state === "maps" ? tr("Drawing the maps") : state === "file" ? tr("Writing") : made ? tr("Make it again") : tr("Make the write-up")}</button>
      </div>
    </Modal>
  );
}

export function Workspace({ id }: { id: number }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const zone = useDisplayZone();
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<"edit" | "writeup" | null>(null);
  const [adding, setAdding] = useState(false);
  const [question, setQuestion] = useState<string | null>(null);
  const { data: ex, error, refetch } = useQuery({ queryKey: ["exercise", id], queryFn: () => get<Exercise>(`/api/practice/${id}`), retry: false });
  const task = ex?.tasks.find((t) => t.id === Number(params.get("task"))) ?? ex?.tasks[0];
  const { spent, store } = useClock(ex, !!ex && (!ex.tasks.length || ex.tasks.some((t) => !t.locked_at)));

  const send: Send = async (method, path, body) => {
    try {
      const next = await api<Exercise>(path, { method, ...(body !== undefined ? { json: body } : {}) });
      qc.setQueryData(["exercise", id], next);
      void qc.invalidateQueries({ queryKey: ["practice"] });
      return next;
    } catch (e) {
      toast.error(tr("Not saved"), errorMessage(e));
      return null;
    }
  };
  const pickTask = (tid: number) => {
    setQuestion(null);
    setAdding(false);
    setParams({ id: String(id), task: String(tid) }, { replace: true });
  };
  const onTaken = (items: Taken[]) => void send("POST", `/api/practice/${id}/media`, { evidence_ids: items.map((i) => i.id) });

  // files dropped or pasted now belong to this exercise
  const take = useRef(onTaken);
  take.current = onTaken;
  const there = !!ex;
  useEffect(() => {
    if (!there) return;
    const fn = (items: Taken[]) => take.current(items);
    useTaker.setState({ fn, where: tr("puts it into this exercise") });
    return () => useTaker.setState((s) => (s.fn === fn ? { fn: null, where: "" } : s));
  }, [there, id]);

  const list = () => navigate("/practice");
  if (error) return <div className="p-8"><button className="btn mb-6" onClick={list}><ArrowLeft className="h-4 w-4" />{tr(" All exercises")}</button><ErrorState error={error} onRetry={() => void refetch()} /></div>;
  if (!ex) return <Loading />;
  const addTask = async (q: string, kind: Kind) => {
    const next = await send("POST", `/api/practice/${id}/tasks`, { question: q, kind });
    if (next) pickTask(next.tasks[next.tasks.length - 1].id);
  };
  const openPage = async () => {
    try {
      qc.setQueryData(["browser"], await post("/api/browser/open", { urls: [ex.url], tab: null }));
      navigate("/browser");
    } catch (e) {
      toast.error(tr("The page could not be opened"), errorMessage(e));
    }
  };
  return (
    <div className="flex h-full flex-col" data-testid="exercise">
      <header className="flex flex-wrap items-end gap-x-6 gap-y-3 border-b border-line px-6 py-5">
        <div className="min-w-72 flex-1">
          <button className="mb-2 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-fg" onClick={list}><ArrowLeft className="h-3.5 w-3.5" />{tr(" All exercises")}</button>
          <h1 className="title text-[44px] !leading-none break-words" dir="auto">{ex.title}</h1>
          <p className="mt-2 text-[13px] text-muted tabular-nums">{ex.author && <>{tx("By {0}. ", ex.author)}</>}{ex.difficulty > 0 && <>{tx("Difficulty {0} of 5. ", ex.difficulty)}</>}<span data-testid="spent">{tx("{0} spent", spentText(spent))}</span></p>
        </div>
        <div className="flex flex-wrap gap-2">
          {ex.url && <button className="btn" onClick={() => void openPage()}><ExternalLink className="h-4 w-4" />{tr(" Open its page")}</button>}
          <button className="btn" disabled={!ex.tasks.length} onClick={() => setDialog("writeup")}><FileText className="h-4 w-4" />{tr(" Write-up")}</button>
          <button className="btn" onClick={() => setDialog("edit")}><Pencil className="h-4 w-4" />{tr(" Edit")}</button>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[230px_minmax(0,1fr)_350px]">
        <aside className="space-y-8 overflow-y-auto border-e border-line p-5"><Media ex={ex} send={send} onTaken={onTaken} /><Notes key={ex.id} value={ex.note} onSave={(note) => void send("PATCH", `/api/practice/${id}`, { note })} /></aside>
        <div className="overflow-y-auto px-7 py-5">
          {!task || adding ? (
            <div className="max-w-2xl">{!task && <h2 className="title mb-4 text-[32px]">{tr("What is the question?")}</h2>}<NewTask onAdd={addTask} onCancel={task ? () => setAdding(false) : undefined} /></div>
          ) : (
            <div className="max-w-3xl space-y-8">
              <div>
                <div className="mb-4 flex flex-wrap gap-1.5" role="tablist" aria-label={tr("Questions")}>
                  {ex.tasks.map((t, i) => <button key={t.id} role="tab" aria-selected={t.id === task.id} title={t.question} className={`btn btn-sm max-w-64 ${t.id === task.id ? "border-accent text-accent" : ""}`} onClick={() => pickTask(t.id)}><span className="truncate">{i + 1}. {KINDS[t.kind]}{t.result ? tr(", checked") : t.locked_at ? tr(", locked") : ""}</span></button>)}
                  <button className="btn btn-sm btn-ghost" onClick={() => setAdding(true)}><Plus className="h-3.5 w-3.5" />{tr(" Another question")}</button>
                </div>
                {question !== null ? (
                  <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (question.trim()) void send("PATCH", `/api/practice/tasks/${task.id}`, { question: question.trim() }).then((ok) => ok && setQuestion(null)); }}>
                    <input dir="auto" autoFocus className="input min-w-64 flex-1" maxLength={2000} aria-label={tr("Question")} value={question} onChange={(e) => setQuestion(e.target.value)} />
                    <button className="btn btn-primary" disabled={!question.trim()}>{tr("Save")}</button><button type="button" className="btn btn-ghost" onClick={() => setQuestion(null)}>{tr("Cancel")}</button>
                    <DeleteButton what={tr("question with its clues")} onDelete={() => void send("DELETE", `/api/practice/tasks/${task.id}`).then((ok) => ok && setQuestion(null))} />
                  </form>
                ) : <div className="flex items-start gap-3"><p className="min-w-0 flex-1 text-[21px] leading-snug font-medium break-words" dir="auto" data-testid="question">{task.question}</p><button className="btn btn-sm btn-ghost" aria-label={tr("Change the question")} title={tr("Change the question")} onClick={() => setQuestion(task.question)}><Pencil className="h-3.5 w-3.5" /></button></div>}
              </div>
              <Clues key={`c${task.id}`} task={task} send={send} />
              <Ideas key={`i${task.id}`} task={task} send={send} />
            </div>
          )}
        </div>
        <aside className="overflow-y-auto border-s border-line bg-panel p-5">{task && !adding ? <Answer key={`${task.id}-${task.locked_at ?? ""}`} task={task} zone={zone} send={send} storeTime={store} /> : <p className="text-[14px] text-muted">{tr("Your answer goes here, once there is a question.")}</p>}</aside>
      </div>
      {dialog === "edit" && <EditExercise ex={ex} send={send} onClose={() => setDialog(null)} onDeleted={() => { void qc.invalidateQueries({ queryKey: ["practice"] }); qc.removeQueries({ queryKey: ["exercise", id] }); list(); }} />}
      {dialog === "writeup" && <WriteUp ex={ex} onClose={() => setDialog(null)} />}
    </div>
  );
}
