import { useState } from "react";
import { Minus, Plus, X } from "lucide-react";
import { DeleteButton } from "@/features/landmark/Panel";
import type { Send } from "./Answer";
import type { Idea, Side, Task } from "./types";
import { tr, tx } from "@/lib/i18n";

const STATUS: Record<Idea["status"], string> = { open: tr("Open"), likely: tr("Likely"), rejected: tr("Ruled out") };

function IdeaCard({ idea, send }: { idea: Idea; send: Send }) {
  const [add, setAdd] = useState<Record<Side, string>>({ for: "", against: "" });
  const [ruling, setRuling] = useState(false);
  const [reason, setReason] = useState(idea.reason);
  const path = `/api/practice/ideas/${idea.id}`;
  const side = (s: Side, title: string, Icon: typeof Plus, tone: string) => (
    <div className="min-w-0 flex-1">
      <h4 className="mb-1 flex items-center gap-1.5 text-[13px] font-semibold"><Icon className={`h-3.5 w-3.5 ${tone}`} aria-hidden /> {title}</h4>
      <ul className="space-y-1 text-[13.5px]">
        {idea.points.map((p, i) => p.side === s && (
          <li key={i} className="group flex items-start gap-1"><span className="min-w-0 flex-1 break-words" dir="auto">{p.text}</span>
            <button className="rounded p-0.5 text-faint opacity-0 group-hover:opacity-100 hover:text-fg focus-visible:opacity-100" aria-label={tr("Remove: {0}", p.text)} onClick={() => void send("PATCH", path, { points: idea.points.filter((_, k) => k !== i) })}><X className="h-3.5 w-3.5" /></button>
          </li>
        ))}
      </ul>
      <form className="mt-1.5" onSubmit={(e) => { e.preventDefault(); const text = add[s].trim(); if (text) void send("PATCH", path, { points: [...idea.points, { side: s, text }] }).then((ok) => ok && setAdd((a) => ({ ...a, [s]: "" }))); }}>
        <input dir="auto" className="input !py-1.5 text-[13px]" maxLength={2000} value={add[s]} onChange={(e) => setAdd({ ...add, [s]: e.target.value })} placeholder={tr("Add and press Enter")} aria-label={tr("{0}: add a point to {1}", title, idea.text)} />
      </form>
    </div>
  );
  return (
    <li className="border-t border-line py-4" data-testid="idea">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <p className={`min-w-40 flex-1 text-[16px] font-medium break-words ${idea.status === "rejected" ? "text-muted line-through" : ""}`} dir="auto">{idea.text}</p>
        <select className="input !w-32" aria-label={tr("State of {0}", idea.text)} value={ruling ? "rejected" : idea.status} onChange={(e) => {
          const status = e.target.value as Idea["status"];
          if (status === "rejected") return setRuling(true);
          setRuling(false);
          void send("PATCH", path, { status });
        }}>{Object.entries(STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </div>
      {ruling ? (
        <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) void send("PATCH", path, { status: "rejected", reason: reason.trim() }).then((ok) => ok && setRuling(false)); }}>
          <input dir="auto" autoFocus className="input min-w-0 flex-1" maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tr("Why can it not be this?")} aria-label={tr("Why can it not be this?")} />
          <button className="btn" disabled={!reason.trim()}>{tr("Rule it out")}</button>
        </form>
      ) : idea.status === "rejected" && <p className="mb-3 text-[13.5px]" dir="auto">{tx("Ruled out: {0}", idea.reason)}</p>}
      <div className="flex flex-wrap gap-6">{side("for", tr("For"), Plus, "text-ok")}{side("against", tr("Against"), Minus, "text-danger")}</div>
      <div className="mt-3 flex items-center gap-3 text-xs text-muted"><DeleteButton what={tr("idea")} onDelete={() => void send("DELETE", path)} />{idea.late && tr("Changed after the answer was locked")}</div>
    </li>
  );
}

/** What it could be, with what speaks for and against each. */
export function Ideas({ task, send }: { task: Task; send: Send }) {
  const [text, setText] = useState("");
  return (
    <section>
      <h2 className="title text-[26px]">{tr("What could it be?")}</h2>
      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void send("POST", `/api/practice/tasks/${task.id}/ideas`, { text: text.trim() }).then((ok) => ok && setText("")); }}>
        <input dir="auto" className="input min-w-0 flex-1" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder={tr("An idea, for example: the old harbour of Izmir")} aria-label={tr("New idea")} />
        <button className="btn" disabled={!text.trim()}><Plus className="h-4 w-4" />{tr(" Add idea")}</button>
      </form>
      {task.ideas.length > 0 && <ul className="mt-4">{task.ideas.map((i) => <IdeaCard key={i.id} idea={i} send={send} />)}</ul>}
    </section>
  );
}
