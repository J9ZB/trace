import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { tr } from "@/lib/i18n";

export interface Option { value: string; label: string; /** also found by these words: a code, a sign */ also?: string }

const plain = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
/** Matches at the start of a word come first. */
export function search(options: Option[], text: string): Option[] {
  const q = plain(text);
  if (!q) return options;
  const rank = (o: Option) => {
    const l = plain(o.label);
    const also = plain(o.also ?? "").split(" ");
    return l.startsWith(q) || also.includes(q) ? 0 : l.split(/[\s(-]+/).some((w) => w.startsWith(q)) ? 1 : l.includes(q) ? 2 : 3;
  };
  return options.map((o) => [rank(o), o] as const).filter(([r]) => r < 3).sort((a, b) => a[0] - b[0]).map(([, o]) => o);
}

interface Props {
  name: string;
  placeholder: string;
  options: Option[];
  chosen: string[];
  onToggle: (value: string) => void;
  /** offers to take everything the search found, as "one of these" */
  onSome?: (values: string[]) => void;
}

/** A search box that holds what was chosen and lets several be ticked. */
export function MultiPick({ name, placeholder, options, chosen, onToggle, onSome }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => search(options, text), [options, text]);
  const some = onSome && text.trim() && shown.length > 1 && shown.length <= 30 ? shown : null;
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [open]);
  // a list that opens below the edge of the panel would look like nothing happened
  useEffect(() => {
    if (open) list.current?.scrollIntoView({ block: "nearest" });
  }, [open, shown.length]);
  useEffect(() => {
    if (open) document.getElementById(`${id}-${at}`)?.scrollIntoView({ block: "nearest" });
  }, [at, id, open]);
  const take = (o: Option | undefined) => {
    if (!o) return;
    onToggle(o.value);
    setText("");
    input.current?.focus();
  };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      setAt((i) => Math.max(0, Math.min(shown.length - 1, i + (e.key === "ArrowDown" ? (open ? 1 : 0) : -1))));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open) take(shown[at]);
      else setOpen(true);
    } else if (e.key === "Escape" && open) {
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "Backspace" && !text && chosen.length) onToggle(chosen[chosen.length - 1]);
  };
  return (
    <div className="relative" ref={root} onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node) && setOpen(false)}>
      <div className="flex min-h-8 flex-wrap items-center gap-1 rounded-md border border-line-strong bg-bg py-1 ps-1.5 pe-7 focus-within:border-accent/70 focus-within:ring-2 focus-within:ring-accent/20" onClick={() => input.current?.focus()}>
        {chosen.map((v) => {
          const label = options.find((o) => o.value === v)?.label ?? v;
          return (
            <span key={v} className="flex max-w-full items-center gap-1 rounded bg-raised ps-2 text-[13px]">
              <span className="truncate" dir="auto">{label}</span>
              <button type="button" className="rounded p-1 text-muted hover:text-fg" aria-label={tr("Remove {0}", label)} onClick={(e) => { e.stopPropagation(); onToggle(v); }}><X className="h-3 w-3" /></button>
            </span>
          );
        })}
        <input ref={input} role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-activedescendant={open && shown.length ? `${id}-${at}` : undefined} aria-autocomplete="list" aria-label={name}
          className="h-6 min-w-24 flex-1 bg-transparent px-1 text-[13px] text-fg outline-none placeholder:text-faint" value={text} placeholder={chosen.length ? tr("Add another") : placeholder}
          onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onChange={(e) => { setText(e.target.value); setAt(0); setOpen(true); }} onKeyDown={key} />
        <ChevronDown className="pointer-events-none absolute end-2 top-2 h-4 w-4 text-faint" />
      </div>
      {open && (
        <div ref={list} className="absolute inset-x-0 top-full z-30 mt-1 scroll-mb-3 overflow-hidden rounded-md border border-line-strong bg-panel shadow-xl">
          {some && <button type="button" className="block w-full border-b border-line px-3 py-2 text-start text-[13px] text-accent hover:bg-raised" onClick={() => { onSome!(some.map((o) => o.value)); setText(""); setOpen(false); }}>{tr("It is one of these {0}", some.length)}</button>}
          <ul id={`${id}-list`} role="listbox" aria-multiselectable aria-label={name} className="max-h-64 overflow-y-auto py-1">
            {shown.map((o, i) => {
              const on = chosen.includes(o.value);
              return (
                <li key={o.value} id={`${id}-${i}`} role="option" aria-selected={on} className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[13px] ${i === at ? "bg-raised" : ""}`} onPointerMove={() => setAt(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => take(o)}>
                  <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? "border-blood bg-blood text-white" : "border-line-strong"}`}>{on && <Check className="h-3 w-3" />}</span>
                  <span className="min-w-0 flex-1 truncate" dir="auto">{o.label}</span>
                </li>
              );
            })}
            {!shown.length && <li className="px-3 py-2 text-[13px] text-muted">{tr("Nothing found")}</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
