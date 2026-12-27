import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Field } from "@/components/ui";
import { post, project } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { COUNTRIES, WORDS } from "./clues";
import { percent } from "./odds";

interface Read { languages: { code: string; share: number }[]; short: boolean; method: string }
/** Only languages a country really writes can be a clue. */
const USED = new Set(COUNTRIES.flatMap((c) => Object.keys(c.share ?? {})));

/** Words from a sign, in any language: Trace says which language it is. */
export function ReadWords({ has, onUse, onSeveral }: { has: (code: string) => boolean; onUse: (code: string) => void; onSeveral: (codes: string[]) => void }) {
  const [text, setText] = useState("");
  const read = useMutation({ mutationFn: async (t: string) => { const at = project.tag; const r = await post<Read>("/api/where/language", { text: t }); return at === project.tag ? r : null; } });
  const found = read.data?.languages.filter((l) => USED.has(l.code)) ?? [];
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) read.mutate(text); }} data-testid="read-words">
      <Field label={tr("Don't know the language?")}>
        <span className="flex gap-1.5">
          <input className="input flex-1" dir="auto" aria-label={tr("Words from a sign")} maxLength={3000} value={text} placeholder={tr("Type or paste words from a sign")} onChange={(e) => { setText(e.target.value); read.reset(); }} />
          <button className="btn" disabled={!text.trim() || read.isPending}>{read.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr("Find out")}</button>
        </span>
      </Field>
      {read.error && <p className="mt-1.5 text-xs text-danger" role="alert">{errorMessage(read.error)}</p>}
      {read.data && (
        <div className="mt-2 text-[13px]">
          {!found.length ? <p className="text-muted">{tr("No language fits these words well. Try more of the text.")}</p> : (
            <ul className="space-y-1">
              {found.slice(0, 4).map((l) => (
                <li key={l.code} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{WORDS.speech[l.code] ?? l.code}</span>
                  <span className="mono text-xs text-muted">{percent(l.share)}</span>
                  <button type="button" className="btn btn-sm" disabled={has(l.code)} aria-label={tr("Use {0}", WORDS.speech[l.code] ?? l.code)} onClick={() => onUse(l.code)}>{has(l.code) ? tr("Added") : tr("Use")}</button>
                </li>
              ))}
            </ul>
          )}
          {found.length > 1 && found[0].share < 0.8 && <button type="button" className="btn btn-sm mt-2" onClick={() => onSeveral(found.slice(0, 4).map((l) => l.code))}>{tr("Use as: one of these {0}", Math.min(4, found.length))}</button>}
          {read.data.short && <p className="mt-1.5 text-xs text-muted">{tr("Few words, so this can be wrong. More text helps.")}</p>}
        </div>
      )}
    </form>
  );
}
