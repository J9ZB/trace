import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { CornerDownLeft, Search } from "lucide-react";
import { digitFor, NAV } from "@/app/nav";
import { useUi, toast } from "@/lib/stores";
import { settleBoard } from "@/features/board/store";
import { useCurrentCase } from "@/lib/queries";
import { get, post, type CaseInfo, type CaseList, type Job, type LibraryItem } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { kindName } from "@/components/evidence";
import { openTaken } from "@/lib/intake";
import { caseChanged } from "@/lib/caseSwitch";
import { toWorkspace } from "@/lib/workspace";
import { tr } from "@/lib/i18n";

interface Cmd {
  id: string;
  label: string;
  hint: string;
  key?: string;
  run: () => void | Promise<void>;
}

interface TextHit { key: string; kind: string; title: string; snippet: { text: string }[]; evidence_id?: number | null; frame_index?: number | null; post_id?: number }

export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen);
  const setOpen = useUi((s) => s.setPaletteOpen);
  const setShortcutsOpen = useUi((s) => s.setShortcutsOpen);
  const { data: cases } = useQuery({ queryKey: ["cases"], queryFn: () => get<CaseList>("/api/cases"), enabled: open });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: current } = useCurrentCase();
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);

  const commands = useMemo<Cmd[]>(() => {
    const nav: Cmd[] = NAV.map((n) => ({ id: `go${n.path}`, label: tr("Go to {0}", n.label), hint: n.description, key: digitFor(n.path) ?? undefined, run: () => navigate(n.path) }));
    const actions: Cmd[] = [
      { id: "new-case", label: tr("New project…"), hint: tr("Keep the files of one topic together"), run: () => navigate("/cases?new=1") },
    ];
    if (current) {
      actions.push(
        { id: "import", label: tr("Import files…"), hint: tr("From this PC"), run: () => navigate("/collect") },
        { id: "pinned", label: tr("Pinned"), hint: tr("Show or hide pinned items"), run: () => useUi.getState().setPinned(!useUi.getState().pinned) },
        { id: "report", label: tr("Make a report…"), hint: tr("PDF and Markdown"), run: () => useUi.getState().setReport(true) },
        {
          id: "verify",
          label: tr("Check the activity log"),
          hint: tr("Make sure no entry was changed"),
          run: () => navigate("/log?verify=1"),
        },
        {
          id: "export",
          label: tr("Export project (.tracecase)"),
          hint: tr("One file with everything in the project"),
          run: async () => {
            try {
              await post<Job>("/api/cases/current/export");
              toast.info(tr("Export started"), tr("Progress is shown in the bar below."));
            } catch (e) {
              toast.error(tr("Export failed"), errorMessage(e));
            }
          },
        },
      );
      if (!current.is_workspace) actions.push({ id: "workspace", label: tr("Back to my workspace"), hint: tr("Leaves {0}", current.name), run: () => toWorkspace(qc) });
    }
    actions.push({ id: "tour", label: tr("Start the tour"), hint: tr("Shows what every screen is for"), run: () => useUi.getState().setTour(true) });
    actions.push({ id: "keys", label: tr("Keyboard shortcuts"), hint: tr("List of all shortcuts"), key: "?", run: () => setShortcutsOpen(true) });
    const others: Cmd[] = [...(cases?.recent ?? []), ...(cases?.in_root ?? [])]
      .filter((c) => !c.error && c.path !== cases?.current)
      .map((c) => ({
        id: `case${c.path}`,
        label: tr("Open {0}", c.is_workspace ? tr("my workspace") : tr("project {0}", c.name)),
        hint: c.path,
        run: async () => {
          if (!(await settleBoard())) return;
          try {
            const opened = await post<CaseInfo>("/api/cases/open", { path: c.path });
            await caseChanged(qc);
            toast.success(tr("Project opened"), opened.name);
            navigate("/cases");
          } catch (e) {
            toast.error(tr("The project could not be opened"), errorMessage(e));
          }
        },
      }));
    return [...nav, ...actions, ...others];
  }, [current, cases, navigate, qc, setShortcutsOpen]);

  // A match in the name comes before a match in the explanation.
  const want = q.trim().toLowerCase();
  const inName = commands.filter((c) => c.label.toLowerCase().includes(want));
  const screens = [...inName, ...commands.filter((c) => !inName.includes(c) && c.hint.toLowerCase().includes(want))];

  // Files and words come after the screens, so that the marked line does not move when they arrive.
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setAsked(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);
  const search = open && !!current && asked.length > 1 && want.length > 1;
  const files = useQuery({ queryKey: ["evidence", "palette", asked], queryFn: () => get<{ items: LibraryItem[] }>(`/api/evidence?limit=6&q=${encodeURIComponent(asked)}`), enabled: search, placeholderData: keepPreviousData });
  const words = useQuery({ queryKey: ["text-search", "palette", asked], queryFn: () => get<{ results: TextHit[] }>(`/api/texts/search?limit=6&q=${encodeURIComponent(asked)}`), enabled: search, placeholderData: keepPreviousData, retry: false });
  const hits: Cmd[] = !search ? [] : [
    ...(files.data?.items ?? []).map((i): Cmd => ({ id: `file${i.id}`, label: i.original_name, hint: kindName(i.kind), run: () => openTaken({ id: i.id, name: i.original_name, kind: i.kind, known: true }, navigate) })),
    ...(words.data?.results ?? []).map((r): Cmd => ({
      id: `text${r.key}`, label: r.title, hint: r.snippet.map((s) => s.text).join(""),
      run: () => {
        const ui = useUi.getState();
        if (r.kind === "ocr" && r.evidence_id) ui.openViewer({ id: r.evidence_id, frame: r.frame_index ?? null, overlay: "ocr" });
        else if (r.post_id) ui.setOpenPost(r.post_id);
        else if (r.evidence_id) ui.setOpenEvidence(r.evidence_id);
        else navigate(`/texts?q=${encodeURIComponent(asked)}`);
      },
    })),
  ];
  const filtered = [...screens, ...hits];

  const choose = (c: Cmd | undefined) => {
    if (!c) return;
    setOpen(false);
    setQ("");
    void c.run();
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => { setOpen(o); setQ(""); setIdx(0); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="fixed top-[14%] left-1/2 z-50 w-[min(640px,92vw)] -translate-x-1/2 overflow-hidden rounded-lg border border-line-strong bg-panel-2 shadow-2xl" aria-describedby={undefined}>
          <Dialog.Title className="sr-only">{tr("Search")}</Dialog.Title>
          <div className="flex items-center gap-3 border-b border-line px-4">
            <Search className="h-5 w-5 text-faint" />
            <input
              autoFocus
              value={q}
              onChange={(e) => { setQ(e.target.value); setIdx(0); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(i + 1, filtered.length - 1)); }
                if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
                // Without preventDefault the same key press also clicks the first button of the window the command opens.
                if (e.key === "Enter") { e.preventDefault(); choose(filtered[idx]); }
              }}
              placeholder={tr("Search files, text, screens and actions…")}
              className="h-14 flex-1 bg-transparent text-[17px] outline-none placeholder:text-faint"
            />
          </div>
          <ul className="max-h-96 overflow-y-auto p-1.5">
            {filtered.length === 0 && !(search && (files.isFetching || words.isFetching)) && <li className="px-3 py-6 text-center text-sm text-faint">{tr("Nothing found")}</li>}
            {filtered.map((c, i) => (
              <li key={c.id} className={i === screens.length ? "mt-1.5 border-t border-line pt-1.5" : ""} ref={i === idx ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}>
                <button
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => choose(c)}
                  className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-start ${i === idx ? "bg-raised" : ""}`}
                >
                  <span className="max-w-[60%] shrink-0 truncate text-[14px]" dir="auto">{c.label}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-faint">{c.hint}</span>
                  {c.key && <kbd className="kbd" aria-hidden>{c.key}</kbd>}
                  {i === idx && <CornerDownLeft className="h-3.5 w-3.5 text-faint" />}
                </button>
              </li>
            ))}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
